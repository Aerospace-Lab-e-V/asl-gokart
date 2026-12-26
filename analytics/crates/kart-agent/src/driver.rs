//! The active driver (ADR-0003): sign-in with a key, sign-out, and what the headunit shows
//! about it. The kart runs as `GUEST` whenever nobody is signed in.
//!
//! [`Machine`] holds the rules and does no I/O. [`Provider`] feeds it taps from the key
//! reader, messages from the portal's worker, the headunit's sign-out button and the time,
//! and carries out what it returns. The messages are in `schema/proto/commands.proto`.
//!
//! The active driver is kept in the runtime directory together with the boot id, like the
//! session: a restart of the agent keeps the driver, a reboot does not. Nothing is queued
//! while the link is down. The worker's retained `Profile` arrives again after every
//! reconnect, and the kart then answers it with what is true by now.

use std::{
    fs::{self, OpenOptions},
    io::{self, Write as _},
    os::unix::fs::OpenOptionsExt as _,
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};

use base64::{Engine as _, prelude::BASE64_STANDARD as BASE64};
use kart_mqtt::Message;
use prost::Message as _;
use serde::{Deserialize, Serialize};
use serde_json::json;
use telemetry_schema::{
    commands::v1::{
        Action, ApprovalRequest, DriverEvent, DriverResult, Profile, ProfileAck, RefusedReason,
        Role, SignIn, SignOut, SignOutReason, driver_event::Event, driver_result,
    },
    ids,
};
use tokio::sync::{mpsc, oneshot, watch};
use tracing::{info, warn};
use uuid::Uuid;

use crate::{
    log::LogHandle,
    nfc::chip::Uid,
    status::{ApprovalStatus, DriverInfo, DriverNotice, DriverStatus, LinkStatus, Shared},
    stream::Tap,
};

/// How long a tap waits for the server.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(10);
/// Standstill until the driver is signed out, so that a forgotten sign-out does not count the
/// next person's drive for them.
const IDLE_SIGN_OUT: Duration = Duration::from_secs(10 * 60);
/// How long a prompt waits for a key. While it is open, a tap signs nobody in, so a forgotten
/// one must not stay.
const APPROVAL_TIMEOUT: Duration = Duration::from_secs(60);
const TICK: Duration = Duration::from_millis(500);

/// A speed older than this says nothing about now.
const SPEED_MAX_AGE_US: i64 = 2_000_000;
/// From the motor rpm.
const MOVING_KMH: f64 = 1.0;
/// GPS speed is noisy at standstill; only used without a motor speed.
const MOVING_GPS_KMH: f64 = 3.0;

const FILE: &str = "driver.json";

/// No `Debug`: the key's identifier must not end up in the journal.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
struct Active {
    sign_in_id: String,
    /// Tapping it again signs out.
    key_uid: String,
    since_us: i64,
    info: DriverInfo,
}

/// The last sign-in that ended here, in case the server has not heard of it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Ended {
    sign_in_id: String,
    t_us: i64,
    reason: i32,
}

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
struct Stored {
    version: u32,
    boot_id: String,
    kart_id: String,
    active: Option<Active>,
    ended: Option<Ended>,
}

struct Pending {
    sign_in_id: String,
    key_uid: String,
    since: Instant,
}

struct Link {
    /// The request the code came for.
    sign_in_id: String,
    status: LinkStatus,
}

/// A prompt on the headunit that a key can approve. It approves one action, once.
struct Approval {
    id: String,
    action: Action,
    /// When it was opened, tapped at or approved.
    touched: Instant,
    state: ApprovalState,
}

enum ApprovalState {
    WaitingForKey,
    /// Every tap is a request of its own, so that a late answer to one is not taken for the
    /// answer to the next.
    Checking {
        request_id: String,
        since: Instant,
    },
    Approved {
        name: String,
    },
}

#[derive(Debug, Clone, Copy)]
struct Now {
    mono: Instant,
    t_us: i64,
}

impl Now {
    fn get() -> Self {
        Self {
            mono: Instant::now(),
            t_us: crate::log::now_ns() as i64 / 1000,
        }
    }
}

/// What the kart is doing at the moment of an input.
#[derive(Debug, Clone, Copy)]
struct Kart {
    now: Now,
    moving: bool,
    online: bool,
}

#[derive(Debug, PartialEq)]
enum Output {
    /// On `kart/{id}/driver`.
    Event(DriverEvent),
    /// On `kart/{id}/cmd/ack`.
    Ack(ProfileAck),
    SignedIn {
        sign_in_id: String,
        user_id: String,
    },
    SignedOut {
        sign_in_id: String,
        reason: SignOutReason,
    },
    Approved {
        request_id: String,
        action: Action,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SignOutError {
    Moving,
}

struct Machine {
    session_id: String,
    active: Option<Active>,
    ended: Option<Ended>,
    pending: Option<Pending>,
    link: Option<Link>,
    approval: Option<Approval>,
    notice: Option<DriverNotice>,
    /// Last movement, or the sign-in if that was later.
    last_moved: Instant,
}

impl Machine {
    fn new(session_id: String, active: Option<Active>, ended: Option<Ended>, now: Now) -> Self {
        Self {
            session_id,
            active,
            ended,
            pending: None,
            link: None,
            approval: None,
            notice: None,
            last_moved: now.mono,
        }
    }

    fn status(&self) -> DriverStatus {
        DriverStatus {
            state: if self.pending.is_some() {
                "signing_in"
            } else if self.active.is_some() {
                "signed_in"
            } else {
                "guest"
            }
            .into(),
            driver: self.active.as_ref().map(|a| a.info.clone()),
            since_us: self.active.as_ref().map(|a| a.since_us),
            link: self.link.as_ref().map(|l| l.status.clone()),
            approval: self.approval.as_ref().map(Approval::status),
            notice: self.notice.clone(),
        }
    }

    fn notify(&mut self, now: Now, kind: &str, name: Option<String>) {
        self.notice = Some(DriverNotice {
            kind: kind.into(),
            name,
            t_us: now.t_us,
        });
    }

    fn key(&mut self, uid: &str, kart: Kart) -> Vec<Output> {
        // Taps until the answer arrives change nothing: it takes well under a second.
        if self.pending.is_some() {
            return vec![];
        }
        if self.approval.is_some() {
            return self.approve_with(uid, kart);
        }
        self.link = None;
        if kart.moving {
            self.notify(kart.now, "moving", None);
            return vec![];
        }
        if self.active.as_ref().is_some_and(|a| a.key_uid == uid) {
            return self.end(SignOutReason::Manual, kart.now);
        }
        if !kart.online {
            self.notify(kart.now, "offline", None);
            return vec![];
        }
        let sign_in_id = Uuid::now_v7().to_string();
        self.pending = Some(Pending {
            sign_in_id: sign_in_id.clone(),
            key_uid: uid.into(),
            since: kart.now.mono,
        });
        vec![Output::Event(DriverEvent {
            sign_in_id,
            t_us: kart.now.t_us,
            event: Some(Event::SignIn(SignIn {
                key_uid: uid.into(),
                session_id: self.session_id.clone(),
            })),
        })]
    }

    /// Opens a prompt, in place of one that is still open.
    fn ask_approval(&mut self, action: Action, now: Now) {
        self.approval = Some(Approval {
            id: Uuid::now_v7().to_string(),
            action,
            touched: now.mono,
            state: ApprovalState::WaitingForKey,
        });
    }

    /// A tap while a prompt is open only answers the prompt, whoever's key it is.
    fn approve_with(&mut self, uid: &str, kart: Kart) -> Vec<Output> {
        let Some(approval) = &mut self.approval else {
            return vec![];
        };
        if !matches!(approval.state, ApprovalState::WaitingForKey) {
            return vec![];
        }
        approval.touched = kart.now.mono;
        if !kart.online {
            self.notify(kart.now, "approval_offline", None);
            return vec![];
        }
        let request_id = Uuid::now_v7().to_string();
        approval.state = ApprovalState::Checking {
            request_id: request_id.clone(),
            since: kart.now.mono,
        };
        vec![Output::Event(DriverEvent {
            sign_in_id: request_id,
            t_us: kart.now.t_us,
            event: Some(Event::ApprovalRequest(ApprovalRequest {
                key_uid: uid.into(),
                action: approval.action as i32,
            })),
        })]
    }

    fn approval_answer(
        &mut self,
        id: &str,
        answer: telemetry_schema::commands::v1::Approval,
        now: Now,
    ) -> Vec<Output> {
        let Some(approval) = self.approval.as_mut().filter(|a| a.is_checking(id)) else {
            return vec![];
        };
        approval.touched = now.mono;
        if !answer.approved {
            // Someone else may have the right key.
            approval.state = ApprovalState::WaitingForKey;
            self.notify(now, "approval_refused", None);
            return vec![];
        }
        approval.state = ApprovalState::Approved { name: answer.name };
        vec![Output::Approved {
            request_id: id.into(),
            action: approval.action,
        }]
    }

    fn sign_out(&mut self, kart: Kart) -> Result<Vec<Output>, SignOutError> {
        if self.active.is_some() && kart.moving {
            return Err(SignOutError::Moving);
        }
        Ok(self.end(SignOutReason::Manual, kart.now))
    }

    /// Back to `GUEST`; nothing if that is already the case.
    fn end(&mut self, reason: SignOutReason, now: Now) -> Vec<Output> {
        let Some(active) = self.active.take() else {
            return vec![];
        };
        let ended = Ended {
            sign_in_id: active.sign_in_id.clone(),
            t_us: now.t_us,
            reason: reason as i32,
        };
        let report = report(&ended);
        self.ended = Some(ended);
        let kind = match reason {
            SignOutReason::Idle => "signed_out_idle",
            SignOutReason::Remote => "signed_out_remotely",
            _ => "signed_out",
        };
        self.notify(now, kind, Some(active.info.name));
        vec![
            report,
            Output::SignedOut {
                sign_in_id: active.sign_in_id,
                reason,
            },
        ]
    }

    fn profile(&mut self, profile: Profile, kart: Kart) -> Vec<Output> {
        let id = profile.sign_in_id;
        let pending = self.pending.take_if(|p| p.sign_in_id == id);
        let is_active = self.active.as_ref().is_some_and(|a| a.sign_in_id == id);
        match (profile.driver, pending) {
            (Some(driver), _) if is_active => {
                let active = self.active.as_mut().expect("checked above");
                active.info = driver_info(driver);
                vec![ack(active)]
            }
            (None, _) if is_active => self.end(SignOutReason::Remote, kart.now),
            // The limits of a new driver apply at once, so the kart has to stand still.
            (Some(_), Some(_)) if kart.moving => {
                self.notify(kart.now, "moving", None);
                vec![not_active(id)]
            }
            (Some(driver), Some(pending)) => {
                let mut out = self.end(SignOutReason::Switched, kart.now);
                let active = Active {
                    sign_in_id: id.clone(),
                    key_uid: pending.key_uid,
                    since_us: kart.now.t_us,
                    info: driver_info(driver),
                };
                out.push(ack(&active));
                out.push(Output::SignedIn {
                    sign_in_id: id,
                    user_id: active.info.user_id.clone(),
                });
                self.last_moved = kart.now.mono;
                self.notify(kart.now, "signed_in", Some(active.info.name.clone()));
                self.active = Some(active);
                out
            }
            _ => match &self.ended {
                Some(ended) if ended.sign_in_id == id => vec![report(ended)],
                _ => vec![not_active(id)],
            },
        }
    }

    fn result(&mut self, answer: DriverResult, now: Now) -> Vec<Output> {
        let id = answer.sign_in_id;
        if let Some(driver_result::Result::Approval(a)) = answer.result {
            return self.approval_answer(&id, a, now);
        }
        if self.pending.as_ref().is_some_and(|p| p.sign_in_id == id) {
            match answer.result {
                Some(driver_result::Result::LinkCode(l)) => {
                    self.link = Some(Link {
                        sign_in_id: id,
                        status: LinkStatus {
                            code: l.code,
                            url: l.url,
                            expires_at_s: l.expires_at_s,
                        },
                    });
                }
                Some(driver_result::Result::Refused(r)) => {
                    let kind = match r.reason() {
                        RefusedReason::UserDeactivated => "deactivated",
                        RefusedReason::Unspecified => "refused",
                    };
                    self.notify(now, kind, None);
                }
                _ => return vec![],
            }
            self.pending = None;
        } else if self.link.as_ref().is_some_and(|l| l.sign_in_id == id)
            && let Some(driver_result::Result::KeyLinked(k)) = answer.result
        {
            self.link = None;
            self.notify(now, "key_linked", Some(k.name));
        }
        vec![]
    }

    fn tick(&mut self, kart: Kart) -> Vec<Output> {
        let now = kart.now;
        if kart.moving {
            self.last_moved = now.mono;
        }
        if self
            .pending
            .as_ref()
            .is_some_and(|p| now.mono.duration_since(p.since) >= ANSWER_TIMEOUT)
        {
            // Should the profile still arrive, it is answered as not active.
            self.pending = None;
            self.notify(now, "no_answer", None);
        }
        if self
            .link
            .as_ref()
            .is_some_and(|l| l.status.expires_at_s * 1_000_000 <= now.t_us)
        {
            self.link = None;
        }
        self.approval
            .take_if(|a| now.mono.duration_since(a.touched) >= APPROVAL_TIMEOUT);
        if let Some(approval) = &mut self.approval
            && let ApprovalState::Checking { since, .. } = approval.state
            && now.mono.duration_since(since) >= ANSWER_TIMEOUT
        {
            approval.state = ApprovalState::WaitingForKey;
            self.notify(now, "approval_no_answer", None);
        }
        if now.mono.duration_since(self.last_moved) >= IDLE_SIGN_OUT {
            return self.end(SignOutReason::Idle, now);
        }
        vec![]
    }
}

impl Approval {
    fn is_checking(&self, id: &str) -> bool {
        matches!(&self.state, ApprovalState::Checking { request_id, .. } if request_id == id)
    }

    fn status(&self) -> ApprovalStatus {
        let (state, name) = match &self.state {
            ApprovalState::WaitingForKey => ("waiting_for_key", None),
            ApprovalState::Checking { .. } => ("checking", None),
            ApprovalState::Approved { name } => ("approved", Some(name.clone())),
        };
        ApprovalStatus {
            id: self.id.clone(),
            action: action_name(self.action),
            state: state.into(),
            name,
        }
    }
}

/// As in the local API: `engineering_mode`.
fn action_name(action: Action) -> String {
    action
        .as_str_name()
        .trim_start_matches("ACTION_")
        .to_lowercase()
}

fn report(ended: &Ended) -> Output {
    Output::Event(DriverEvent {
        sign_in_id: ended.sign_in_id.clone(),
        t_us: ended.t_us,
        event: Some(Event::SignOut(SignOut {
            reason: ended.reason,
        })),
    })
}

fn not_active(sign_in_id: String) -> Output {
    report(&Ended {
        sign_in_id,
        t_us: 0,
        reason: SignOutReason::NotActive as i32,
    })
}

fn ack(active: &Active) -> Output {
    Output::Ack(ProfileAck {
        sign_in_id: active.sign_in_id.clone(),
        active_since_us: active.since_us,
    })
}

fn driver_info(driver: telemetry_schema::commands::v1::Driver) -> DriverInfo {
    let roles = driver
        .roles()
        .filter(|r| *r != Role::Unspecified)
        .map(|r| r.as_str_name().trim_start_matches("ROLE_").to_owned())
        .collect();
    DriverInfo {
        user_id: driver.user_id,
        name: driver.name,
        roles,
        picture: (!driver.picture.is_empty())
            .then(|| format!("data:image/jpeg;base64,{}", BASE64.encode(&driver.picture))),
        color: driver.color,
    }
}

/// Whether the kart moves, from the last speeds in `tap`. Without any recent speed it counts
/// as standing: then neither the motor controller nor the GPS receiver is running.
fn moving(tap: &Tap, now_us: i64) -> bool {
    let recent = |id| {
        tap.latest(id)
            .filter(|s| (now_us - s.t_us).abs() <= SPEED_MAX_AGE_US)
            .map(|s| s.value.abs())
    };
    match recent(ids::DRIVE_SPEED) {
        Some(kmh) => kmh > MOVING_KMH,
        None => recent(ids::GPS_SPEED).is_some_and(|kmh| kmh > MOVING_GPS_KMH),
    }
}

/// Where the driver is kept across restarts of the agent.
struct Store {
    path: PathBuf,
    boot_id: String,
    kart_id: String,
}

impl Store {
    fn load(&self) -> (Option<Active>, Option<Ended>) {
        fs::read(&self.path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Stored>(&b).ok())
            .filter(|s| s.version == 1 && s.boot_id == self.boot_id && s.kart_id == self.kart_id)
            .map(|s| (s.active, s.ended))
            .unwrap_or_default()
    }

    fn save(&self, active: &Option<Active>, ended: &Option<Ended>) -> io::Result<()> {
        let stored = Stored {
            version: 1,
            boot_id: self.boot_id.clone(),
            kart_id: self.kart_id.clone(),
            active: active.clone(),
            ended: ended.clone(),
        };
        // tmpfs: an atomic rename is enough, no fsync needed.
        let tmp = self.path.with_extension("tmp");
        OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&tmp)?
            .write_all(&serde_json::to_vec(&stored)?)?;
        fs::rename(&tmp, &self.path)
    }
}

pub enum Input {
    /// A usable key was held to the reader.
    Key(Uid),
    /// From the broker, on one of [`topics`].
    Message(Message),
    /// The button on the headunit.
    SignOut(oneshot::Sender<Result<(), SignOutError>>),
    /// The headunit wants an action approved; `None` closes the prompt. Answered with the
    /// new status.
    Approval(Option<Action>, oneshot::Sender<DriverStatus>),
}

/// What the kart subscribes to for signing in.
pub fn topics(kart_id: &str) -> Vec<String> {
    vec![
        telemetry_schema::profile_topic(kart_id),
        telemetry_schema::driver_result_topic(kart_id),
    ]
}

pub struct Provider {
    pub kart_id: String,
    pub session_id: String,
    pub boot_id: String,
    pub runtime_dir: PathBuf,
    pub shared: Arc<Shared>,
    pub tap: Arc<Tap>,
    pub log: LogHandle,
    /// To the pipeline, which owns the link.
    pub uplink: mpsc::Sender<Message>,
}

impl Provider {
    pub async fn run(self, mut inputs: mpsc::Receiver<Input>, mut stop: watch::Receiver<bool>) {
        let store = Store {
            path: self.runtime_dir.join(FILE),
            boot_id: self.boot_id.clone(),
            kart_id: self.kart_id.clone(),
        };
        let (active, ended) = store.load();
        if let Some(a) = &active {
            info!(sign_in_id = %a.sign_in_id, "driver still signed in");
        }
        let mut machine = Machine::new(self.session_id.clone(), active, ended, Now::get());
        self.publish(&machine);
        let mut tick = tokio::time::interval(TICK);
        loop {
            let input = tokio::select! {
                _ = stop.changed() => return,
                input = inputs.recv() => match input {
                    Some(input) => Some(input),
                    None => return,
                },
                _ = tick.tick() => None,
            };
            let now = Now::get();
            let kart = Kart {
                now,
                moving: moving(&self.tap, now.t_us),
                online: self.shared.snapshot().live.connected,
            };
            let before = (machine.active.clone(), machine.ended.clone());
            let mut answer = None;
            let mut asked = None;
            let outputs = match input {
                None => machine.tick(kart),
                Some(Input::Key(uid)) => machine.key(&uid.to_string(), kart),
                Some(Input::SignOut(reply)) => {
                    let result = machine.sign_out(kart);
                    answer = Some((reply, result.as_ref().map(|_| ()).map_err(|e| *e)));
                    result.unwrap_or_default()
                }
                Some(Input::Approval(action, reply)) => {
                    match action {
                        Some(action) => machine.ask_approval(action, now),
                        None => machine.approval = None,
                    }
                    asked = Some(reply);
                    vec![]
                }
                Some(Input::Message(m)) => self.message(&mut machine, &m, kart),
            };
            for output in outputs {
                self.carry_out(output);
            }
            if before != (machine.active.clone(), machine.ended.clone())
                && let Err(e) = store.save(&machine.active, &machine.ended)
            {
                warn!("keeping the active driver: {e}");
            }
            self.publish(&machine);
            // Last, so that the status is already the new one.
            if let Some((reply, result)) = answer {
                let _ = reply.send(result);
            }
            if let Some(reply) = asked {
                let _ = reply.send(machine.status());
            }
        }
    }

    fn message(&self, machine: &mut Machine, m: &Message, kart: Kart) -> Vec<Output> {
        if m.payload.is_empty() {
            return vec![];
        }
        if m.topic == telemetry_schema::profile_topic(&self.kart_id) {
            match Profile::decode(m.payload.as_slice()) {
                Ok(p) => return machine.profile(p, kart),
                Err(e) => warn!("unreadable profile: {e}"),
            }
        } else if m.topic == telemetry_schema::driver_result_topic(&self.kart_id) {
            match DriverResult::decode(m.payload.as_slice()) {
                Ok(r) => return machine.result(r, kart.now),
                Err(e) => warn!("unreadable answer to a tap: {e}"),
            }
        }
        vec![]
    }

    fn carry_out(&self, output: Output) {
        let (topic, payload) = match output {
            Output::Event(e) => (
                telemetry_schema::driver_topic(&self.kart_id),
                e.encode_to_vec(),
            ),
            Output::Ack(a) => (
                telemetry_schema::ack_topic(&self.kart_id),
                a.encode_to_vec(),
            ),
            Output::SignedIn {
                sign_in_id,
                user_id,
            } => {
                info!(%sign_in_id, "driver signed in");
                self.log.event(
                    "driver.signed_in",
                    json!({ "sign_in_id": sign_in_id, "user_id": user_id }),
                );
                return;
            }
            Output::SignedOut { sign_in_id, reason } => {
                let reason = reason
                    .as_str_name()
                    .trim_start_matches("SIGN_OUT_REASON_")
                    .to_lowercase();
                info!(%sign_in_id, reason, "driver signed out");
                self.log.event(
                    "driver.signed_out",
                    json!({ "sign_in_id": sign_in_id, "reason": reason }),
                );
                return;
            }
            Output::Approved { request_id, action } => {
                let action = action_name(action);
                info!(%request_id, action, "approved with a key");
                self.log.event(
                    "driver.approved",
                    json!({ "request_id": request_id, "action": action }),
                );
                return;
            }
        };
        if self.uplink.try_send(Message { topic, payload }).is_err() {
            warn!("the uplink does not take driver messages");
        }
    }

    /// Tells the headunit when something changed.
    fn publish(&self, machine: &Machine) {
        let status = machine.status();
        let mut changed = false;
        self.shared.update(|s| {
            changed = s.driver != status;
            s.driver = status;
        });
        if changed {
            self.tap.driver_changed();
        }
    }
}

#[cfg(test)]
mod tests {
    use telemetry_schema::{
        commands::v1::{Driver, KeyLinked, LinkCode, Refused},
        v1::Sample,
    };

    use super::*;

    const ADA: &str = "04789B0A927280";
    const BEN: &str = "04A1B2C3D4E5F6";

    struct Rig {
        m: Machine,
        kart: Kart,
    }

    impl Rig {
        fn new() -> Self {
            let now = Now {
                mono: Instant::now(),
                t_us: 1_000_000_000,
            };
            Self {
                m: Machine::new("session".into(), None, None, now),
                kart: Kart {
                    now,
                    moving: false,
                    online: true,
                },
            }
        }

        fn wait(&mut self, d: Duration) -> Vec<Output> {
            self.kart.now.mono += d;
            self.kart.now.t_us += d.as_micros() as i64;
            self.m.tick(self.kart)
        }

        /// Taps a key and returns the ID of the sign-in it asked for.
        fn tap(&mut self, uid: &str) -> String {
            let out = self.m.key(uid, self.kart);
            match out.as_slice() {
                [Output::Event(e)] => {
                    assert!(
                        matches!(&e.event, Some(Event::SignIn(s)) if s.key_uid == uid && s.session_id == "session")
                    );
                    e.sign_in_id.clone()
                }
                other => panic!("no sign-in request: {other:?}"),
            }
        }

        fn profile(&mut self, id: &str, name: Option<&str>) -> Vec<Output> {
            let driver = name.map(|name| Driver {
                user_id: format!("id-{name}"),
                name: name.into(),
                roles: vec![Role::Driver as i32, Role::Admin as i32],
                color: "#0369a1".into(),
                ..Default::default()
            });
            self.m.profile(
                Profile {
                    sign_in_id: id.into(),
                    driver,
                },
                self.kart,
            )
        }

        fn sign_in(&mut self, uid: &str, name: &str) -> String {
            let id = self.tap(uid);
            self.profile(&id, Some(name));
            assert_eq!(self.driver().as_deref(), Some(name));
            id
        }

        fn driver(&self) -> Option<String> {
            self.m.status().driver.map(|d| d.name)
        }

        fn notice(&self) -> String {
            self.m.status().notice.map(|n| n.kind).unwrap_or_default()
        }
    }

    /// The sign-outs reported to the server.
    fn reported(out: &[Output]) -> Vec<(String, SignOutReason, i64)> {
        out.iter()
            .filter_map(|o| match o {
                Output::Event(e) => match &e.event {
                    Some(Event::SignOut(s)) => Some((e.sign_in_id.clone(), s.reason(), e.t_us)),
                    _ => None,
                },
                _ => None,
            })
            .collect()
    }

    #[test]
    fn a_picture_is_ready_to_show() {
        let info = driver_info(Driver {
            picture: vec![0xff, 0xd8, 0xff],
            ..Default::default()
        });
        assert_eq!(info.picture.as_deref(), Some("data:image/jpeg;base64,/9j/"));
    }

    #[test]
    fn a_sign_in_stored_before_there_were_pictures_still_counts() {
        let old = r#"{"user_id":"u-1","name":"Ada","roles":["DRIVER"]}"#;
        let info: DriverInfo = serde_json::from_str(old).unwrap();
        assert_eq!((info.name.as_str(), info.picture), ("Ada", None));
    }

    #[test]
    fn a_driver_is_signed_in_once_the_profile_arrives() {
        let mut r = Rig::new();
        let id = r.tap(ADA);
        assert_eq!(r.m.status().state, "signing_in");
        assert_eq!(r.driver(), None);

        let out = r.profile(&id, Some("Ada"));
        assert!(matches!(&out[0], Output::Ack(a) if a.sign_in_id == id));
        let status = r.m.status();
        assert_eq!(status.state, "signed_in");
        let driver = status.driver.unwrap();
        assert_eq!(driver.roles, ["DRIVER", "ADMIN"]);
        assert_eq!((driver.picture, driver.color.as_str()), (None, "#0369a1"));
        assert_eq!(r.notice(), "signed_in");
    }

    #[test]
    fn a_repeated_profile_updates_the_driver_and_keeps_the_start() {
        let mut r = Rig::new();
        let id = r.sign_in(ADA, "Ada");
        let since = r.m.status().since_us.unwrap();
        r.wait(Duration::from_secs(60));
        r.kart.moving = true;
        let out = r.profile(&id, Some("Ada L."));
        assert_eq!(
            out,
            [Output::Ack(ProfileAck {
                sign_in_id: id,
                active_since_us: since
            })]
        );
        assert_eq!(r.driver().as_deref(), Some("Ada L."));
    }

    #[test]
    fn the_same_key_again_signs_out() {
        let mut r = Rig::new();
        let id = r.sign_in(ADA, "Ada");
        let out = r.m.key(ADA, r.kart);
        assert_eq!(
            reported(&out),
            [(id, SignOutReason::Manual, r.kart.now.t_us)]
        );
        assert_eq!(r.m.status().state, "guest");
    }

    #[test]
    fn another_key_switches_only_once_its_profile_arrives() {
        let mut r = Rig::new();
        let ada = r.sign_in(ADA, "Ada");
        let ben = r.tap(BEN);
        assert_eq!(r.driver().as_deref(), Some("Ada"));
        let out = r.profile(&ben, Some("Ben"));
        assert_eq!(
            reported(&out),
            [(ada, SignOutReason::Switched, r.kart.now.t_us)]
        );
        assert_eq!(r.driver().as_deref(), Some("Ben"));
    }

    #[test]
    fn nothing_changes_by_hand_while_driving() {
        let mut r = Rig::new();
        r.sign_in(ADA, "Ada");
        r.kart.moving = true;
        assert!(r.m.key(ADA, r.kart).is_empty());
        assert!(r.m.key(BEN, r.kart).is_empty());
        assert_eq!(r.notice(), "moving");
        assert_eq!(r.m.sign_out(r.kart), Err(SignOutError::Moving));
        assert_eq!(r.driver().as_deref(), Some("Ada"));
    }

    #[test]
    fn a_profile_that_arrives_while_driving_signs_nobody_in() {
        let mut r = Rig::new();
        let id = r.tap(ADA);
        r.kart.moving = true;
        let out = r.profile(&id, Some("Ada"));
        assert_eq!(reported(&out), [(id, SignOutReason::NotActive, 0)]);
        assert_eq!(r.m.status().state, "guest");
    }

    #[test]
    fn the_server_ends_a_sign_in_even_while_driving() {
        let mut r = Rig::new();
        let id = r.sign_in(ADA, "Ada");
        r.kart.moving = true;
        let out = r.profile(&id, None);
        assert_eq!(
            reported(&out),
            [(id, SignOutReason::Remote, r.kart.now.t_us)]
        );
        assert_eq!(r.m.status().state, "guest");
    }

    #[test]
    fn after_a_reboot_the_old_profile_is_ignored_and_reported() {
        let mut r = Rig::new();
        let out = r.profile("before-the-reboot", Some("Ada"));
        assert_eq!(
            reported(&out),
            [("before-the-reboot".into(), SignOutReason::NotActive, 0)]
        );
        assert_eq!(r.m.status().state, "guest");
    }

    #[test]
    fn a_sign_out_without_a_link_is_reported_with_its_own_time_later() {
        let mut r = Rig::new();
        let id = r.sign_in(ADA, "Ada");
        r.kart.online = false;
        r.m.sign_out(r.kart).unwrap();
        let signed_out = r.kart.now.t_us;
        r.wait(Duration::from_secs(300));
        // The reconnect delivers the retained profile.
        let out = r.profile(&id, Some("Ada"));
        assert_eq!(reported(&out), [(id, SignOutReason::Manual, signed_out)]);
        assert_eq!(r.driver(), None);
    }

    #[test]
    fn a_tap_without_a_link_or_an_answer_leaves_the_guest() {
        let mut r = Rig::new();
        r.kart.online = false;
        assert!(r.m.key(ADA, r.kart).is_empty());
        assert_eq!(r.notice(), "offline");

        r.kart.online = true;
        let id = r.tap(ADA);
        r.wait(ANSWER_TIMEOUT);
        assert_eq!((r.notice().as_str(), r.driver()), ("no_answer", None));
        // Too late.
        let out = r.profile(&id, Some("Ada"));
        assert_eq!(reported(&out), [(id, SignOutReason::NotActive, 0)]);
        assert_eq!(r.driver(), None);
    }

    #[test]
    fn an_unknown_key_shows_the_code_until_it_is_linked_or_expires() {
        let mut r = Rig::new();
        let code = |id: &str, r: &Rig| DriverResult {
            sign_in_id: id.into(),
            result: Some(driver_result::Result::LinkCode(LinkCode {
                code: "ABCD-EFGH".into(),
                url: "https://example.org/link/ABCD-EFGH".into(),
                expires_at_s: r.kart.now.t_us / 1_000_000 + 600,
            })),
        };
        let id = r.tap(ADA);
        r.m.result(code(&id, &r), r.kart.now);
        assert_eq!(r.m.status().state, "guest");
        assert_eq!(r.m.status().link.unwrap().code, "ABCD-EFGH");
        r.m.result(
            DriverResult {
                sign_in_id: id,
                result: Some(driver_result::Result::KeyLinked(KeyLinked {
                    name: "Ada".into(),
                })),
            },
            r.kart.now,
        );
        // Linking signs nobody in.
        let status = r.m.status();
        assert_eq!((status.state.as_str(), status.link), ("guest", None));
        assert_eq!(r.notice(), "key_linked");

        let id = r.tap(BEN);
        r.m.result(code(&id, &r), r.kart.now);
        r.wait(Duration::from_secs(599));
        assert!(r.m.status().link.is_some());
        r.wait(Duration::from_secs(1));
        assert!(r.m.status().link.is_none());
    }

    #[test]
    fn a_deactivated_user_is_told_at_once() {
        let mut r = Rig::new();
        let id = r.tap(ADA);
        r.m.result(
            DriverResult {
                sign_in_id: id,
                result: Some(driver_result::Result::Refused(Refused {
                    reason: RefusedReason::UserDeactivated as i32,
                })),
            },
            r.kart.now,
        );
        assert_eq!(
            (r.notice().as_str(), r.m.status().state.as_str()),
            ("deactivated", "guest")
        );
    }

    /// Taps a key at an open prompt and returns the ID of the request.
    fn tap_to_approve(r: &mut Rig, uid: &str) -> String {
        match r.m.key(uid, r.kart).as_slice() {
            [Output::Event(e)] => {
                assert!(matches!(&e.event, Some(Event::ApprovalRequest(a))
                    if a.key_uid == uid && a.action() == Action::EngineeringMode));
                e.sign_in_id.clone()
            }
            other => panic!("no approval request: {other:?}"),
        }
    }

    fn approval(id: &str, approved: bool) -> DriverResult {
        DriverResult {
            sign_in_id: id.into(),
            result: Some(driver_result::Result::Approval(
                telemetry_schema::commands::v1::Approval {
                    approved,
                    name: if approved {
                        "Emil".into()
                    } else {
                        String::new()
                    },
                },
            )),
        }
    }

    fn prompt(r: &Rig) -> Option<String> {
        r.m.status().approval.map(|a| a.state)
    }

    #[test]
    fn a_key_approves_an_action_and_changes_nothing_about_the_driver() {
        let mut r = Rig::new();
        r.sign_in(ADA, "Ada");
        r.m.ask_approval(Action::EngineeringMode, r.kart.now);
        assert_eq!(prompt(&r).as_deref(), Some("waiting_for_key"));

        // Not even the driver's own key signs out now.
        let id = tap_to_approve(&mut r, ADA);
        assert_eq!(prompt(&r).as_deref(), Some("checking"));
        assert!(r.m.result(approval(&id, false), r.kart.now).is_empty());
        assert_eq!(r.notice(), "approval_refused");

        let id = tap_to_approve(&mut r, BEN);
        let out = r.m.result(approval(&id, true), r.kart.now);
        assert!(matches!(&out[..], [Output::Approved { request_id, .. }] if *request_id == id));
        let status = r.m.status();
        assert_eq!(status.driver.unwrap().name, "Ada");
        let approved = status.approval.unwrap();
        assert_eq!(
            (approved.action.as_str(), approved.state.as_str()),
            ("engineering_mode", "approved")
        );
        assert_eq!(approved.name.as_deref(), Some("Emil"));
    }

    #[test]
    fn an_answer_to_another_tap_approves_nothing() {
        let mut r = Rig::new();
        r.m.ask_approval(Action::EngineeringMode, r.kart.now);
        let late = tap_to_approve(&mut r, BEN);
        r.wait(ANSWER_TIMEOUT);
        assert_eq!(r.notice(), "approval_no_answer");
        tap_to_approve(&mut r, ADA);
        assert!(r.m.result(approval(&late, true), r.kart.now).is_empty());
        assert_eq!(prompt(&r).as_deref(), Some("checking"));

        r.m.approval = None;
        assert!(r.m.result(approval(&late, true), r.kart.now).is_empty());
        assert_eq!(prompt(&r), None);
    }

    #[test]
    fn a_forgotten_prompt_closes_and_keys_sign_in_again() {
        let mut r = Rig::new();
        r.m.ask_approval(Action::EngineeringMode, r.kart.now);
        r.wait(APPROVAL_TIMEOUT - Duration::from_secs(1));
        assert!(prompt(&r).is_some());
        r.wait(Duration::from_secs(1));
        assert_eq!(prompt(&r), None);
        r.sign_in(ADA, "Ada");
    }

    #[test]
    fn without_a_link_a_key_approves_nothing() {
        let mut r = Rig::new();
        r.m.ask_approval(Action::EngineeringMode, r.kart.now);
        r.kart.online = false;
        assert!(r.m.key(BEN, r.kart).is_empty());
        assert_eq!(r.notice(), "approval_offline");
        assert_eq!(prompt(&r).as_deref(), Some("waiting_for_key"));
    }

    #[test]
    fn ten_minutes_of_standstill_sign_out() {
        let mut r = Rig::new();
        let id = r.sign_in(ADA, "Ada");
        r.wait(Duration::from_secs(9 * 60));
        r.kart.moving = true;
        r.wait(Duration::from_secs(1));
        r.kart.moving = false;
        assert!(r.wait(Duration::from_secs(9 * 60)).is_empty());
        let out = r.wait(Duration::from_secs(60));
        assert_eq!(reported(&out)[0].0, id);
        assert_eq!(reported(&out)[0].1, SignOutReason::Idle);
        assert_eq!(r.notice(), "signed_out_idle");
        assert!(r.wait(IDLE_SIGN_OUT).is_empty());
    }

    #[test]
    fn the_driver_survives_an_agent_restart_but_not_a_reboot() {
        let dir = std::env::temp_dir().join(format!("kart-agent-driver-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let store = |boot: &str, kart: &str| Store {
            path: dir.join(FILE),
            boot_id: boot.into(),
            kart_id: kart.into(),
        };
        let mut r = Rig::new();
        r.sign_in(ADA, "Ada");
        store("boot-1", "kart-01")
            .save(&r.m.active, &r.m.ended)
            .unwrap();
        let mode = {
            use std::os::unix::fs::PermissionsExt as _;
            fs::metadata(dir.join(FILE)).unwrap().permissions().mode()
        };
        assert_eq!(mode & 0o777, 0o600);

        assert!(store("boot-1", "kart-01").load().0 == r.m.active);
        assert!(store("boot-2", "kart-01").load().0.is_none());
        assert!(store("boot-1", "kart-02").load().0.is_none());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn standstill_comes_from_the_motor_and_else_from_gps() {
        let speed = |id, t_us, value| {
            [Sample {
                signal_id: id,
                t_us,
                value,
            }]
        };
        let now = 10_000_000;
        let tap = Tap::default();
        assert!(!moving(&tap, now));
        tap.push(&speed(ids::GPS_SPEED, now, 20.0));
        assert!(moving(&tap, now));
        // The motor controller is more precise at low speed.
        tap.push(&speed(ids::DRIVE_SPEED, now, 0.0));
        assert!(!moving(&tap, now));
        tap.push(&speed(ids::DRIVE_SPEED, now, 5.0));
        assert!(moving(&tap, now));
        assert!(!moving(&tap, now + SPEED_MAX_AGE_US + 1));
    }
}
