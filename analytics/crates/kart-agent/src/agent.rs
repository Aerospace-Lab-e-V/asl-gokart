//! Wiring: one [`run`] per configuration. A configuration change ends the run with
//! [`Exit::Restart`] and `main` starts a new one in the same session.

use std::{
    future::IntoFuture,
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use anyhow::{Context as _, Result, bail};
use serde_json::json;
use tokio::{
    net::TcpListener,
    sync::{mpsc, watch},
};
use tracing::info;

use crate::{
    api::{self, ApiState, Control},
    clock,
    config::{Loaded, Sources},
    driver, gps,
    identity::{Enrollment, Identity},
    log::{LogWriter, SessionInfo},
    nfc,
    pipeline::Pipeline,
    sero,
    session::Session,
    status::Shared,
    stream::Tap,
    systemd,
};

pub const VERSION: &str = match option_env!("KART_AGENT_VERSION") {
    Some(v) => v,
    None => concat!(env!("CARGO_PKG_VERSION"), "-dev"),
};

/// Everything that outlives a single run.
pub struct Context {
    pub state_dir: PathBuf,
    /// Survives agent restarts but not reboots (tmpfs).
    pub runtime_dir: PathBuf,
    pub sources: Sources,
    pub shared: Arc<Shared>,
    pub session: Arc<Mutex<Session>>,
    pub started: Instant,
    pub allow_remote_api: bool,
    /// Accept taps over the API (`POST /v1/driver/simulated-key`), without a key reader.
    pub simulated_keys: bool,
    pub enrollment: Arc<Enrollment>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Exit {
    Stop,
    Restart,
}

pub async fn run(ctx: &Context, loaded: Loaded) -> Result<Exit> {
    let mut cfg = loaded.effective.clone();
    // An enrolled kart is who its certificate says (ADR-0004), whatever kart_id is set.
    let identity = match Identity::load(ctx.enrollment.dir()) {
        Ok(id) => id,
        Err(e) => {
            tracing::warn!("ignoring the stored identity: {e:#}");
            None
        }
    };
    if let Some(id) = &identity {
        cfg.kart_id = id.device_id.clone();
    }
    let extra_ca = cfg.server_ca().unwrap_or_else(|e| {
        tracing::warn!("{e:#}");
        None
    });
    let mut enrolled = ctx.enrollment.subscribe();
    let listen: SocketAddr = cfg
        .api
        .listen
        .parse()
        .with_context(|| format!("api.listen {:?}", cfg.api.listen))?;
    if !listen.ip().is_loopback() && !ctx.allow_remote_api {
        bail!("api.listen must be a loopback address (or run with --api-allow-remote)");
    }

    ctx.shared.update(|s| {
        s.agent.version = VERSION.into();
        s.agent.restart_pending = false;
        let session = ctx.session.lock().expect("session lock");
        s.agent.runs = session.runs();
        s.session.id = session.id().into();
        s.session.boot_id = session.boot_id().into();
    });

    let (control_tx, mut control_rx) = mpsc::unbounded_channel();
    let tap = Arc::new(Tap::default());
    let (driver_tx, driver_rx) = mpsc::channel(16);
    // Stops the API: its graceful shutdown and every open stream.
    let (stop_api, mut api_stopped) = watch::channel(false);
    let api_state = Arc::new(ApiState {
        shared: ctx.shared.clone(),
        sources: ctx.sources.clone(),
        config: Mutex::new(loaded),
        control: control_tx,
        allow_remote: ctx.allow_remote_api,
        tap: tap.clone(),
        stop: api_stopped.clone(),
        enrollment: ctx.enrollment.clone(),
        driver: driver_tx.clone(),
        simulated_keys: ctx.simulated_keys,
    });
    let listener = TcpListener::bind(listen)
        .await
        .with_context(|| format!("binding the API to {listen}"))?;
    let api = tokio::spawn(
        axum::serve(listener, api::router(api_state))
            .with_graceful_shutdown(async move {
                let _ = api_stopped.wait_for(|&stopped| stopped).await;
            })
            .into_future(),
    );
    info!(%listen, kart_id = %cfg.kart_id, "API listening");

    // Log first: everything else reports into it.
    let (session_info, first_seq) = {
        let session = ctx.session.lock().expect("session lock");
        let info = SessionInfo {
            kart_id: cfg.kart_id.clone(),
            session_id: session.id().into(),
            boot_id: session.boot_id().into(),
            agent_version: VERSION.into(),
            run: session.runs(),
        };
        (info, session.next_seq())
    };
    let (writer, log) = LogWriter::spawn(
        &ctx.state_dir,
        session_info,
        first_seq,
        cfg.log.clone(),
        cfg.retention.clone(),
        ctx.shared.clone(),
    )
    .context("starting the log writer")?;
    log.event(
        "agent.started",
        json!({ "version": VERSION, "config": &cfg }),
    );

    // ECUs and GPS → samples → pipeline. The pipeline ends when both providers have
    // closed the channel, so on shutdown everything received is still written.
    let (stop_provider, provider_stop) = watch::channel(false);
    let (live_tx, live_rx) = watch::channel(cfg.live.enabled);
    let (samples_tx, samples_rx) = mpsc::channel(1024);
    let gps = tokio::spawn(
        gps::Provider::new(
            cfg.gps.clone(),
            ctx.shared.clone(),
            samples_tx.clone(),
            log.clone(),
        )
        .run(provider_stop.clone()),
    );
    let nfc = tokio::spawn(
        nfc::Provider::new(
            cfg.nfc.clone(),
            ctx.shared.clone(),
            tap.clone(),
            log.clone(),
            driver_tx.clone(),
        )
        .run(provider_stop.clone()),
    );
    let (uplink_tx, uplink_rx) = mpsc::channel(16);
    let (messages_tx, mut messages_rx) = mpsc::channel(16);
    let driver = tokio::spawn(
        driver::Provider {
            kart_id: cfg.kart_id.clone(),
            session_id: ctx.shared.snapshot().session.id,
            boot_id: ctx.shared.snapshot().session.boot_id,
            runtime_dir: ctx.runtime_dir.clone(),
            shared: ctx.shared.clone(),
            tap: tap.clone(),
            log: log.clone(),
            uplink: uplink_tx,
        }
        .run(driver_rx, provider_stop.clone()),
    );
    // Ends with the pipeline, which holds the only sender.
    tokio::spawn(async move {
        while let Some(m) = messages_rx.recv().await {
            if driver_tx.send(driver::Input::Message(m)).await.is_err() {
                break;
            }
        }
    });
    let provider = tokio::spawn(
        sero::Provider::new(
            cfg.sero.clone(),
            &cfg.vehicle,
            ctx.shared.clone(),
            samples_tx,
            log.clone(),
        )
        .run(provider_stop),
    );
    let pipeline = tokio::spawn(
        Pipeline {
            cfg: cfg.clone(),
            session: ctx.session.clone(),
            shared: ctx.shared.clone(),
            log: log.clone(),
            tap,
            identity,
            extra_ca,
            driver_messages: messages_tx,
        }
        .run(samples_rx, live_rx, uplink_rx),
    );

    systemd::ready();
    systemd::status(&format!("kart {}", cfg.kart_id));

    let shutdown = shutdown_signal();
    tokio::pin!(shutdown);
    let mut status_tick = tokio::time::interval(Duration::from_secs(1));
    let exit = loop {
        tokio::select! {
            _ = &mut shutdown => break Exit::Stop,
            Ok(()) = enrolled.changed() => {
                info!("new identity, restarting the pipeline");
                break Exit::Restart;
            }
            Some(control) = control_rx.recv() => match control {
                Control::Restart => break Exit::Restart,
                Control::Live(enabled) => {
                    let _ = live_tx.send(enabled);
                }
            },
            _ = status_tick.tick() => {
                ctx.shared.update(|s| {
                    s.agent.uptime_s = ctx.started.elapsed().as_secs();
                    s.clock = clock::status();
                });
            }
        }
    };

    info!(?exit, "stopping the pipeline");
    let _ = stop_provider.send(true);
    let _ = provider.await;
    let _ = gps.await;
    let _ = nfc.await;
    let _ = driver.await;
    let _ = pipeline.await;
    log.event("agent.stopped", json!({ "exit": format!("{exit:?}") }));
    drop(log);
    let _ = tokio::task::spawn_blocking(move || writer.stop()).await;

    let _ = stop_api.send(true);
    let _ = api.await;
    Ok(exit)
}

async fn shutdown_signal() {
    use tokio::signal::unix::{SignalKind, signal};
    let mut term = signal(SignalKind::terminate()).expect("installing SIGTERM handler");
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = term.recv() => {}
    }
}
