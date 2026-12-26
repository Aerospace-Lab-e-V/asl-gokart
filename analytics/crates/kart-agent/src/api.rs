//! Local HTTP API for the headunit (loopback only):
//!
//! - `GET /v1/health`: 200 while the agent's loops run, 503 otherwise
//! - `GET /v1/status`: [`crate::status::Status`]
//! - `GET /v1/config`: effective configuration and the API-owned overrides
//! - `PUT /v1/config`: JSON merge patch (RFC 7396) on the overrides; `null` removes one.
//!   `live.enabled` applies immediately, anything else restarts the agent's pipeline
//!   within the same session.
//! - `GET /v1/stream`: Server-Sent Events with the live samples, see [`crate::stream`].
//!   A restart ends it; the client reconnects.
//! - `GET /v1/enroll`: [`crate::status::EnrollmentStatus`] (also part of the status)
//! - `POST /v1/enroll` `{"requested_id": "kart-03"}` (optional; default the configured
//!   `kart_id`): requests a certificate and broker login, see [`crate::identity`]. Answers
//!   once the code to show is known.
//! - `DELETE /v1/enroll`: cancels a pending request.
//! - `DELETE /v1/driver`: signs the driver out; 409 while the kart moves. Answers with
//!   [`crate::status::DriverStatus`] (also part of the status). Signing in takes a key.
//! - `POST /v1/driver/approval` `{"action": "engineering_mode"}`: until someone taps a key, or
//!   for a minute, a tap approves this action instead of signing in. The outcome is `approval`
//!   in [`crate::status::DriverStatus`], which this and `DELETE` answer with.
//! - `DELETE /v1/driver/approval`: closes the prompt.
//! - `POST /v1/driver/simulated-key` `{"uid": "04789B0A927280"}`: a tap without a key reader.
//!   Only exists with `--simulated-keys` (development).
//!
//! There is no authentication: the API listens on loopback and rejects requests whose
//! `Host` is not loopback (DNS rebinding). It sends no CORS headers and only accepts
//! `application/json` bodies, so a web page can neither change the configuration nor
//! read the stream.

use std::sync::{Arc, Mutex};

use axum::{
    Json, Router,
    extract::{Request, State},
    http::{StatusCode, header},
    middleware::{self, Next},
    response::{
        IntoResponse, Response,
        sse::{KeepAlive, Sse},
    },
    routing::{delete, get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use telemetry_schema::commands::v1::Action;
use tokio::sync::{mpsc, oneshot, watch};
use tracing::info;

use crate::{
    config::{self, Loaded, Sources},
    driver::{self, SignOutError},
    identity::Enrollment,
    nfc::chip::Uid,
    status::Shared,
    stream::{self, KeyTap, Tap},
    systemd,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Control {
    /// Re-read the configuration and restart the pipeline.
    Restart,
    /// Switch the live uplink on or off.
    Live(bool),
}

pub struct ApiState {
    pub shared: Arc<Shared>,
    pub sources: Sources,
    pub config: Mutex<Loaded>,
    pub control: mpsc::UnboundedSender<Control>,
    /// Accept any `Host` (the agent runs in a container and is published on a port).
    pub allow_remote: bool,
    pub tap: Arc<Tap>,
    /// Set when the API shuts down; ends open streams.
    pub stop: watch::Receiver<bool>,
    pub enrollment: Arc<Enrollment>,
    pub driver: mpsc::Sender<driver::Input>,
    pub simulated_keys: bool,
}

#[derive(Serialize)]
struct ConfigReply<'a> {
    #[serde(flatten)]
    loaded: &'a Loaded,
    restart_required: bool,
}

pub fn router(state: Arc<ApiState>) -> Router {
    let mut router = Router::new();
    if state.simulated_keys {
        router = router.route("/v1/driver/simulated-key", post(simulated_key));
    }
    router
        .route("/v1/health", get(health))
        .route("/v1/status", get(status))
        .route("/v1/config", get(get_config).put(put_config))
        .route("/v1/stream", get(live_stream))
        .route(
            "/v1/enroll",
            get(get_enroll).post(start_enroll).delete(cancel_enroll),
        )
        .route("/v1/driver", delete(sign_out))
        .route(
            "/v1/driver/approval",
            post(ask_approval).delete(close_approval),
        )
        .layer(middleware::from_fn_with_state(state.clone(), loopback_host))
        .with_state(state)
}

async fn health(State(s): State<Arc<ApiState>>) -> StatusCode {
    if s.shared.healthy(5_000) {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    }
}

async fn status(State(s): State<Arc<ApiState>>) -> impl IntoResponse {
    Json(s.shared.snapshot())
}

async fn live_stream(State(s): State<Arc<ApiState>>) -> impl IntoResponse {
    Sse::new(stream::events(s.tap.clone(), s.stop.clone())).keep_alive(KeepAlive::default())
}

async fn get_config(State(s): State<Arc<ApiState>>) -> Response {
    let loaded = s.config.lock().expect("config lock").clone();
    Json(ConfigReply {
        loaded: &loaded,
        restart_required: false,
    })
    .into_response()
}

async fn put_config(State(s): State<Arc<ApiState>>, Json(patch): Json<Value>) -> Response {
    let new = match config::apply_patch(&s.sources, patch) {
        Ok(new) => new,
        Err(e) => {
            return (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({ "error": format!("{e:#}") })),
            )
                .into_response();
        }
    };
    let old = std::mem::replace(&mut *s.config.lock().expect("config lock"), new.clone());
    let changed = old.effective != new.effective;
    let hot = old.effective.differs_only_in_live_toggle(&new.effective);
    if changed && hot {
        let _ = s.control.send(Control::Live(new.effective.live.enabled));
    } else if changed {
        info!("configuration changed, restarting the pipeline");
        s.shared.update(|st| st.agent.restart_pending = true);
        let control = s.control.clone();
        tokio::spawn(async move {
            tokio::time::sleep(systemd::RESTART_DELAY).await;
            let _ = control.send(Control::Restart);
        });
    }
    Json(ConfigReply {
        loaded: &new,
        restart_required: changed && !hot,
    })
    .into_response()
}

async fn get_enroll(State(s): State<Arc<ApiState>>) -> impl IntoResponse {
    Json(s.shared.snapshot().enrollment)
}

#[derive(Debug, Default, Deserialize)]
struct EnrollBody {
    requested_id: Option<String>,
}

async fn start_enroll(State(s): State<Arc<ApiState>>, Json(body): Json<EnrollBody>) -> Response {
    let cfg = s.config.lock().expect("config lock").effective.clone();
    let unprocessable = |msg: String| {
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({ "error": msg })),
        )
            .into_response()
    };
    let Some(origin) = cfg.enroll_origin() else {
        return unprocessable("set a wss:// broker URL (or enroll.url) first".into());
    };
    let requested = body
        .requested_id
        .map(|r| r.trim().to_owned())
        .filter(|r| !r.is_empty())
        .unwrap_or(cfg.kart_id.clone());
    if let Err(e) = enroll_proto::validate_device_id(enroll_proto::DeviceKind::Kart, &requested) {
        return unprocessable(e);
    }
    let extra_ca = match cfg.server_ca() {
        Ok(ca) => ca,
        Err(e) => return unprocessable(format!("{e:#}")),
    };
    match s.enrollment.start(&origin, &requested, extra_ca).await {
        Ok(()) => (StatusCode::ACCEPTED, Json(s.shared.snapshot().enrollment)).into_response(),
        Err(e) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "error": format!("{e:#}") })),
        )
            .into_response(),
    }
}

async fn cancel_enroll(State(s): State<Arc<ApiState>>) -> impl IntoResponse {
    s.enrollment.cancel();
    Json(s.shared.snapshot().enrollment)
}

async fn sign_out(State(s): State<Arc<ApiState>>) -> Response {
    let (reply, answer) = oneshot::channel();
    let sent = s.driver.send(driver::Input::SignOut(reply)).await;
    match (sent, answer.await) {
        (Ok(()), Ok(Ok(()))) => Json(s.shared.snapshot().driver).into_response(),
        (Ok(()), Ok(Err(SignOutError::Moving))) => (
            StatusCode::CONFLICT,
            Json(json!({ "error": "stop the kart first" })),
        )
            .into_response(),
        _ => restarting(),
    }
}

fn restarting() -> Response {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(json!({ "error": "kart-agent is restarting" })),
    )
        .into_response()
}

#[derive(Deserialize)]
struct ApprovalBody {
    action: ApprovalAction,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum ApprovalAction {
    EngineeringMode,
}

async fn ask_approval(State(s): State<Arc<ApiState>>, Json(body): Json<ApprovalBody>) -> Response {
    let action = match body.action {
        ApprovalAction::EngineeringMode => Action::EngineeringMode,
    };
    set_approval(&s, Some(action)).await
}

async fn close_approval(State(s): State<Arc<ApiState>>) -> Response {
    set_approval(&s, None).await
}

async fn set_approval(s: &ApiState, action: Option<Action>) -> Response {
    let (reply, answer) = oneshot::channel();
    if s.driver
        .send(driver::Input::Approval(action, reply))
        .await
        .is_err()
    {
        return restarting();
    }
    match answer.await {
        Ok(status) => Json(status).into_response(),
        Err(_) => restarting(),
    }
}

#[derive(Deserialize)]
struct SimulatedKey {
    uid: String,
}

async fn simulated_key(
    State(s): State<Arc<ApiState>>,
    Json(key): Json<SimulatedKey>,
) -> StatusCode {
    let Some(uid) = Uid::from_hex(&key.uid) else {
        return StatusCode::UNPROCESSABLE_ENTITY;
    };
    // As the reader does it (`crate::nfc`).
    let usable = !uid.is_random();
    s.tap.key(KeyTap {
        t_us: crate::log::now_ns() as i64 / 1000,
        usable,
    });
    if !usable {
        return StatusCode::ACCEPTED;
    }
    match s.driver.send(driver::Input::Key(uid)).await {
        Ok(()) => StatusCode::ACCEPTED,
        Err(_) => StatusCode::SERVICE_UNAVAILABLE,
    }
}

async fn loopback_host(State(s): State<Arc<ApiState>>, req: Request, next: Next) -> Response {
    let host = req
        .headers()
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .unwrap_or_default();
    let name = host.rsplit_once(':').map_or(host, |(name, _)| name);
    if s.allow_remote || matches!(name, "127.0.0.1" | "localhost" | "[::1]") {
        next.run(req).await
    } else {
        (StatusCode::FORBIDDEN, "loopback only").into_response()
    }
}
