//! Subscribes to kart telemetry on MQTT and writes it to TimescaleDB.

mod db;
mod live;

use std::collections::HashMap;
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use chrono::{DateTime, Utc};
use clap::Parser;
use prost::Message;
use rumqttc::{AsyncClient, Event, EventLoop, MqttOptions, Packet, Publish, QoS};
use sqlx::PgPool;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use telemetry_schema::timing::v1::LapCrossing;
use telemetry_schema::v1::Status;
use tokio::sync::mpsc;
use tracing::{debug, error, info, warn};
use uuid::Uuid;

#[derive(Parser)]
#[command(version, about)]
struct Args {
    /// Postgres/TimescaleDB connection string.
    #[arg(long, env = "DATABASE_URL")]
    database_url: String,

    /// MQTT broker URL.
    #[arg(long, env = "MQTT_URL", default_value = "mqtt://localhost:1883")]
    mqtt_url: String,

    #[arg(long, env = "MQTT_CLIENT_ID", default_value = "ingest")]
    client_id: String,
}

/// How often a session's `last_seen_at` is written while batches keep arriving.
const SESSION_TOUCH_INTERVAL: Duration = Duration::from_secs(1);

/// Live batches waiting for the database; a kart sends ~20 a second.
const LIVE_QUEUE: usize = 10_000;
/// The most live batches written at once. The writer takes all that are waiting: the slower
/// the database, the fewer and larger its writes, so it keeps up instead of the queue growing.
const MAX_LIVE_WRITE: usize = 200;
/// Status and lap crossings. They get their own queue and writer so they are never delayed or
/// dropped behind live samples.
const EVENT_QUEUE: usize = 1_000;

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();
    let args = Args::parse();

    let db_options = args
        .database_url
        .parse::<PgConnectOptions>()
        .context("parsing DATABASE_URL")?
        .application_name(&application_name(
            &std::env::var("APP_VERSION").unwrap_or_default(),
            &std::env::var("APP_COMMIT").unwrap_or_default(),
        ));
    let pool = PgPoolOptions::new()
        // Always one, also without karts: the portal sees by it that ingest runs.
        .min_connections(1)
        .max_connections(5)
        .acquire_timeout(Duration::from_secs(10))
        .connect_with(db_options)
        .await
        .context("connecting to database")?;
    db::migrate(&pool).await?;
    db::sync_signals(&pool).await?;
    info!(
        signals = telemetry_schema::signals().len(),
        "database ready"
    );

    let mut opts =
        MqttOptions::parse_url(format!("{}?client_id={}", args.mqtt_url, args.client_id))
            .context("parsing MQTT_URL")?;
    opts.set_keep_alive(Duration::from_secs(5));
    // Persistent session: the broker queues QoS 1 messages (lap crossings) while ingest is
    // away, e.g. during a deploy. A timing device's outbox only knows the broker accepted them.
    opts.set_clean_session(false);
    let (client, eventloop) = AsyncClient::new(opts, 100);

    // Decouple the MQTT event loop from DB latency; it must keep polling to stay connected.
    let (live_tx, live_rx) = mpsc::channel::<Publish>(LIVE_QUEUE);
    let (event_tx, event_rx) = mpsc::channel::<Publish>(EVENT_QUEUE);
    let live_writer = tokio::spawn(live_loop(pool.clone(), live_rx));
    let event_writer = tokio::spawn(event_loop(pool, event_rx));
    let queues = Queues {
        live: live_tx,
        event: event_tx,
    };

    tokio::select! {
        res = mqtt_loop(client, eventloop, queues) => res?,
        _ = shutdown_signal() => info!("shutting down"),
    }
    live_writer.abort();
    event_writer.abort();
    Ok(())
}

/// `kart-ingest/<version>/<commit>`, read by the portal's page for admins
/// (web/portal/src/lib/build.ts). Postgres cuts names off at 63 bytes, hence the short commit.
fn application_name(version: &str, commit: &str) -> String {
    let version = if version.is_empty() { "dev" } else { version };
    let commit: String = commit.chars().take(12).collect();
    format!("kart-ingest/{version}/{commit}")
}

struct Queues {
    live: mpsc::Sender<Publish>,
    event: mpsc::Sender<Publish>,
}

impl Queues {
    fn send(&self, p: Publish) {
        let (queue, name) = if is_live(&p.topic) {
            (&self.live, "live")
        } else {
            (&self.event, "event")
        };
        if queue.try_send(p).is_err() {
            warn!(queue = name, "write queue full, dropping message");
        }
    }
}

fn is_live(topic: &str) -> bool {
    topic.ends_with("/live")
}

async fn mqtt_loop(client: AsyncClient, mut eventloop: EventLoop, queues: Queues) -> Result<()> {
    loop {
        match eventloop.poll().await {
            Ok(Event::Incoming(Packet::ConnAck(_))) => {
                info!("connected to broker");
                // Re-subscribe on every (re)connect.
                client.subscribe("kart/+/live", QoS::AtMostOnce).await?;
                client.subscribe("kart/+/status", QoS::AtLeastOnce).await?;
                client.subscribe("kart/+/laps", QoS::AtLeastOnce).await?;
            }
            Ok(Event::Incoming(Packet::Publish(p))) => queues.send(p),
            Ok(_) => {}
            Err(e) => {
                error!("MQTT connection error: {e}; retrying in 1s");
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        }
    }
}

/// Writes the live batches: each round takes every batch waiting (up to `MAX_LIVE_WRITE`) and
/// writes them in one transaction.
async fn live_loop(pool: PgPool, mut rx: mpsc::Receiver<Publish>) {
    let mut waiting = Vec::with_capacity(MAX_LIVE_WRITE);
    let mut last_touch: HashMap<Uuid, Instant> = HashMap::new();
    while rx.recv_many(&mut waiting, MAX_LIVE_WRITE).await > 0 {
        let mut write = live::Write::default();
        for p in waiting.drain(..) {
            if let Err(e) = write.add_message(&p.topic, &p.payload) {
                error!(topic = %p.topic, "failed to handle message: {e:#}");
            }
        }
        if write.rows.is_empty() {
            continue;
        }

        let now = Instant::now();
        let spans: Vec<_> = write
            .spans
            .iter()
            .filter(|s| touch_due(&last_touch, s.session_id, now))
            .cloned()
            .collect();
        match db::write_live(&pool, &write.rows, &spans).await {
            Ok(inserted) => {
                for s in &spans {
                    last_touch.insert(s.session_id, now);
                }
                debug!(
                    batches = write.batches,
                    samples = write.rows.len(),
                    inserted,
                    "live write"
                );
            }
            Err(e) => error!(
                batches = write.batches,
                samples = write.rows.len(),
                "failed to write live samples: {e:#}"
            ),
        }
    }
}

/// Whether a session's time range is due to be written again.
fn touch_due(last_touch: &HashMap<Uuid, Instant>, session_id: Uuid, now: Instant) -> bool {
    last_touch
        .get(&session_id)
        .is_none_or(|t| now.duration_since(*t) >= SESSION_TOUCH_INTERVAL)
}

/// Writes status and lap crossings, one message at a time.
async fn event_loop(pool: PgPool, mut rx: mpsc::Receiver<Publish>) {
    while let Some(p) = rx.recv().await {
        if let Err(e) = handle_event(&pool, &p).await {
            error!(topic = %p.topic, "failed to handle message: {e:#}");
        }
    }
}

async fn handle_event(pool: &PgPool, p: &Publish) -> Result<()> {
    let topic = p.topic.as_str();
    let Some(kart_id) = telemetry_schema::kart_id_from_topic(topic) else {
        return Ok(());
    };

    if topic.ends_with("/status") {
        if p.payload.is_empty() {
            return Ok(()); // retained message cleared
        }
        let status = Status::decode(p.payload.as_ref()).context("decoding Status")?;
        let Ok(session_id) = Uuid::parse_str(&status.session_id) else {
            return Ok(());
        };
        db::update_status(pool, kart_id, session_id, &status).await?;
        info!(kart_id, %session_id, online = status.online, agent = %status.agent_version, "status");
    } else if topic.ends_with("/laps") {
        let crossing = LapCrossing::decode(p.payload.as_ref()).context("decoding LapCrossing")?;
        anyhow::ensure!(
            crossing.kart_id == kart_id,
            "crossing for kart {:?} published on {topic}",
            crossing.kart_id
        );
        let crossing_id = Uuid::parse_str(&crossing.crossing_id).context("invalid crossing_id")?;
        // Unknown when the device could not see the kart's status; the row still counts.
        let session_id = Uuid::parse_str(&crossing.kart_session_id).ok();
        let time = DateTime::<Utc>::from_timestamp_micros(crossing.t_us).context("invalid t_us")?;
        let new =
            db::insert_crossing(pool, kart_id, crossing_id, session_id, time, &crossing).await?;
        info!(
            kart_id,
            device = %crossing.device_id,
            verdict = crossing.verdict().as_str_name(),
            lap_us = crossing.lap_us,
            new,
            "lap crossing"
        );
    }
    Ok(())
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut term = signal(SignalKind::terminate()).expect("installing SIGTERM handler");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = term.recv() => {}
        }
    }
    #[cfg(not(unix))]
    let _ = tokio::signal::ctrl_c().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_live_topics_go_to_the_live_queue() {
        assert!(is_live("kart/kart-01/live"));
        assert!(!is_live("kart/kart-01/status"));
        assert!(!is_live("kart/kart-01/laps"));
    }

    #[test]
    fn the_portal_can_read_the_version_from_the_application_name() {
        let commit = "0123456789abcdef0123456789abcdef01234567";
        assert_eq!(
            application_name("0.6.0-rc.1", commit),
            "kart-ingest/0.6.0-rc.1/0123456789ab"
        );
        assert_eq!(application_name("", ""), "kart-ingest/dev/");
    }

    #[test]
    fn a_session_is_touched_on_first_sight_then_once_per_interval() {
        let id = Uuid::nil();
        let now = Instant::now();
        let mut last = HashMap::new();
        assert!(touch_due(&last, id, now));
        last.insert(id, now);
        assert!(!touch_due(&last, id, now + SESSION_TOUCH_INTERVAL / 2));
        assert!(touch_due(&last, id, now + SESSION_TOUCH_INTERVAL));
    }
}
