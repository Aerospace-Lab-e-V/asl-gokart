use anyhow::{Context, Result};
use chrono::{DateTime, Utc};
use sqlx::{PgConnection, PgPool};
use telemetry_schema::timing::v1::LapCrossing;
use telemetry_schema::v1::Status;
use uuid::Uuid;

use crate::live;

pub async fn migrate(pool: &PgPool) -> Result<()> {
    sqlx::migrate!("../../db/migrations")
        .run(pool)
        .await
        .context("running migrations")
}

/// Mirrors schema/signals.yaml into the `signals` table.
pub async fn sync_signals(pool: &PgPool) -> Result<()> {
    let mut tx = pool.begin().await?;
    for s in telemetry_schema::signals() {
        sqlx::query(
            "INSERT INTO signals (id, name, ecu, unit, rate_hz, min, max, description, deprecated)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (id) DO UPDATE SET
                name = EXCLUDED.name, ecu = EXCLUDED.ecu, unit = EXCLUDED.unit,
                rate_hz = EXCLUDED.rate_hz, min = EXCLUDED.min, max = EXCLUDED.max,
                description = EXCLUDED.description, deprecated = EXCLUDED.deprecated",
        )
        .bind(s.id as i32)
        .bind(&s.name)
        .bind(&s.ecu)
        .bind(&s.unit)
        .bind(s.rate_hz)
        .bind(s.min)
        .bind(s.max)
        .bind(&s.description)
        .bind(s.deprecated)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Inserts the samples of several batches and widens the given sessions' time ranges, in one
/// transaction: a single commit, however many batches were waiting. Re-delivered batches are
/// ignored, so this is safe for live and backfill data alike. Returns the number of new rows.
///
/// The commit does not wait for the disk (`synchronous_commit = off`): a crash of the database
/// can lose the last fraction of a second of samples, which are best-effort (QoS 0) anyway.
/// Waiting for the disk on every live batch is what made ingest fall behind on a slow disk.
pub async fn write_live(pool: &PgPool, rows: &live::Rows, spans: &[live::Span]) -> Result<u64> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET LOCAL synchronous_commit = off")
        .execute(&mut *tx)
        .await?;
    for span in spans {
        touch_session(&mut tx, span).await?;
    }
    let result = sqlx::query(
        "INSERT INTO samples (time, kart_id, session_id, seq, signal_id, value)
         SELECT * FROM UNNEST($1::timestamptz[], $2::text[], $3::uuid[], $4::int8[], $5::int4[], $6::float8[])
         ON CONFLICT DO NOTHING",
    )
    .bind(&rows.times)
    .bind(&rows.kart_ids)
    .bind(&rows.session_ids)
    .bind(&rows.seqs)
    .bind(&rows.signal_ids)
    .bind(&rows.values)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(result.rows_affected())
}

/// Creates the session on first sight and widens its time range.
async fn touch_session(conn: &mut PgConnection, span: &live::Span) -> Result<()> {
    sqlx::query(
        "INSERT INTO sessions (session_id, kart_id, started_at, last_seen_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (session_id) DO UPDATE SET
            started_at = LEAST(sessions.started_at, EXCLUDED.started_at),
            last_seen_at = GREATEST(sessions.last_seen_at, EXCLUDED.last_seen_at)",
    )
    .bind(span.session_id)
    .bind(&span.kart_id)
    .bind(span.first)
    .bind(span.last)
    .execute(conn)
    .await?;
    Ok(())
}

pub async fn update_status(
    pool: &PgPool,
    kart_id: &str,
    session_id: Uuid,
    status: &Status,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO sessions (session_id, kart_id, started_at, last_seen_at, online, agent_version, schema_version)
         VALUES ($1, $2, now(), now(), $3, $4, $5)
         ON CONFLICT (session_id) DO UPDATE SET
            online = EXCLUDED.online,
            agent_version = EXCLUDED.agent_version,
            schema_version = EXCLUDED.schema_version",
    )
    .bind(session_id)
    .bind(kart_id)
    .bind(status.online)
    .bind(&status.agent_version)
    .bind(&status.schema_version)
    .execute(pool)
    .await?;
    Ok(())
}

/// Stores one timing-device crossing. The device resends until the broker acknowledges, so a
/// crossing can arrive twice; the second copy is ignored. Returns whether it was new.
pub async fn insert_crossing(
    pool: &PgPool,
    kart_id: &str,
    crossing_id: Uuid,
    session_id: Option<Uuid>,
    time: DateTime<Utc>,
    c: &LapCrossing,
) -> Result<bool> {
    // Store the enum name without its VERDICT_ prefix (e.g. ACCEPTED) so SQL and Grafana read it as is.
    let verdict = c.verdict().as_str_name().trim_start_matches("VERDICT_");
    let result = sqlx::query(
        "INSERT INTO lap_crossings (crossing_id, device_id, kart_id, session_id, time, lap_number,
            lap_us, speed_kmh, verdict, distance_m, barrier_lat, barrier_lon, clock_synced)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (crossing_id) DO NOTHING",
    )
    .bind(crossing_id)
    .bind(&c.device_id)
    .bind(kart_id)
    .bind(session_id)
    .bind(time)
    .bind(c.lap_number as i32)
    .bind(c.lap_us.map(|us| us as i64))
    .bind(c.speed_kmh)
    .bind(verdict)
    .bind(c.distance_m)
    .bind(c.barrier_lat)
    .bind(c.barrier_lon)
    .bind(c.clock_synced)
    .execute(pool)
    .await?;
    Ok(result.rows_affected() == 1)
}
