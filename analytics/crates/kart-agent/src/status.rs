//! What `GET /v1/status` reports. Each component owns its part and updates it in
//! [`Shared`]; the API serialises a snapshot. `tests/fixtures/status.json` is the
//! contract the headunit's Telemetry page is tested against.

use std::{
    collections::BTreeMap,
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Status {
    pub agent: AgentStatus,
    pub session: SessionStatus,
    pub clock: ClockStatus,
    pub sero: SeroStatus,
    pub gps: GpsStatus,
    pub nfc: NfcStatus,
    pub driver: DriverStatus,
    pub live: LiveStatus,
    pub log: LogStatus,
    pub enrollment: EnrollmentStatus,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct AgentStatus {
    pub version: String,
    pub uptime_s: u64,
    /// Agent starts within this session.
    pub runs: u32,
    /// A configuration change is being applied.
    pub restart_pending: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct SessionStatus {
    pub id: String,
    pub boot_id: String,
    pub next_seq: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct ClockStatus {
    /// The kernel considers the clock synchronised (NTP/GPS). Sample times are only
    /// trustworthy when this is true.
    pub synced: bool,
    pub max_error_us: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct SeroStatus {
    /// `starting`, `waiting_for_interface`, `running` or `error`
    pub state: String,
    pub error: Option<String>,
    pub interface: String,
    pub address: Option<String>,
    pub client_id: u16,
    pub services: Vec<ServiceStatus>,
    pub counters: BTreeMap<String, u32>,
    /// Events dropped because the agent could not keep up (should stay 0).
    pub rx_queue_full: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct ServiceStatus {
    pub id: u16,
    pub name: String,
    pub found: bool,
    pub provider: Option<String>,
    pub events: Vec<EventStatus>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct EventStatus {
    pub id: u16,
    /// Return code of the last subscription acknowledgement (0 = accepted).
    pub ack: Option<u8>,
    /// Last accepted subscription (µs since the Unix epoch).
    pub last_ack_us: Option<i64>,
    pub last_rx_us: Option<i64>,
    pub rx: u64,
    pub decode_errors: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct GpsStatus {
    /// `disabled`, `waiting_for_device`, `configuring`, `running`, `error` or `stopped`
    pub state: String,
    pub error: Option<String>,
    /// The opened (or expected) serial device.
    pub device: Option<String>,
    /// From the receiver's start-up text, e.g. `UBX-G60xx 00040007, EXT CORE 7.03 …`.
    pub firmware: Option<String>,
    /// The receiver acknowledged every configuration message.
    pub configured: bool,
    pub rate_hz: u8,
    /// `gps.fix` of the last epoch: 0 = none, 2 = 2D, 3 = 3D, 4 = 3D + SBAS/DGPS.
    pub fix: u8,
    pub satellites: u32,
    pub hdop: Option<f64>,
    /// Last epoch with a position (µs since the Unix epoch).
    pub last_fix_us: Option<i64>,
    pub epochs: u64,
    pub sentences: u64,
    /// Malformed sentences and UBX frames.
    pub errors: u64,
    /// Reads dropped because the agent could not keep up (should stay 0).
    pub rx_queue_full: u64,
}

/// The key reader, see [`crate::nfc`].
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct NfcStatus {
    /// `disabled`, `waiting_for_device` (no SPI device), `running`, `error` (the chip does
    /// not answer, retrying) or `stopped`
    pub state: String,
    pub error: Option<String>,
    pub device: String,
    /// E.g. `PN532 1.6`.
    pub firmware: Option<String>,
    /// Taps since the agent started.
    pub keys_read: u64,
    /// Failed polls.
    pub errors: u64,
    pub last_key: Option<KeyStatus>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct KeyStatus {
    /// The full identifier in hex; `None` for a key that is not usable. Whoever knows it
    /// can copy the key, so the headunit shows it in engineering mode only.
    pub uid: Option<String>,
    /// `false` for phones and cards that make up a new identifier on every read.
    pub usable: bool,
    /// When it was tapped (µs since the Unix epoch).
    pub t_us: i64,
}

/// Who drives, see [`crate::driver`].
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct DriverStatus {
    /// `guest`, `signing_in` (waiting for the server; `driver` is still the previous one) or
    /// `signed_in`
    pub state: String,
    pub driver: Option<DriverInfo>,
    /// Signed in since (µs since the Unix epoch).
    pub since_us: Option<i64>,
    /// An unknown key was tapped: show this code until it is linked or expires.
    pub link: Option<LinkStatus>,
    /// The headunit asked for a key to approve an action.
    pub approval: Option<ApprovalStatus>,
    /// The last thing worth telling the driver.
    pub notice: Option<DriverNotice>,
}

/// Also stored with the sign-in: `default` keeps the driver signed in across an update.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DriverInfo {
    pub user_id: String,
    pub name: String,
    /// `DRIVER`, `ENGINEER`, `ADMIN`
    pub roles: Vec<String>,
    /// A small JPEG as a `data:` URL; `None`: show the initials.
    pub picture: Option<String>,
    /// Behind the initials, `#rrggbb`; empty if the server sent none.
    pub color: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct LinkStatus {
    pub code: String,
    pub url: String,
    /// Unix seconds.
    pub expires_at_s: i64,
}

/// An open prompt. It is gone once it was closed or nobody tapped a key for a while.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct ApprovalStatus {
    pub id: String,
    /// `engineering_mode`
    pub action: String,
    /// `waiting_for_key`, `checking` (waiting for the server) or `approved`
    pub state: String,
    /// Who approved it.
    pub name: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct DriverNotice {
    /// `signed_in`, `signed_out`, `signed_out_idle`, `signed_out_remotely`, `key_linked`,
    /// `deactivated`, `refused`, `offline`, `moving` or `no_answer`; about an approval:
    /// `approval_refused`, `approval_offline` or `approval_no_answer`
    pub kind: String,
    /// The person it is about, where there is one.
    pub name: Option<String>,
    pub t_us: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct LiveStatus {
    pub enabled: bool,
    /// A broker URL is set.
    pub configured: bool,
    pub broker_url: String,
    pub connected: bool,
    pub published: u64,
    pub dropped: u64,
    pub last_connack_us: Option<i64>,
    /// Why the uplink is not connected: the last connection error, or e.g. not enrolled.
    pub error: Option<String>,
}

/// The kart's identity for the uplink (ADR-0004), see [`crate::identity`].
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct EnrollmentStatus {
    /// `none`, `pending` (waiting for an admin) or `enrolled`
    pub state: String,
    /// The enrolled ID; it replaces the configured `kart_id`.
    pub device_id: Option<String>,
    /// Certificate expiry, Unix seconds.
    pub not_after_s: Option<i64>,
    /// While pending: the code to show, and until when it is valid (Unix seconds).
    pub code: Option<String>,
    pub expires_at_s: Option<i64>,
    pub requested_id: Option<String>,
    /// The last enrollment problem (rejected, expired, unreachable, …).
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct LogStatus {
    pub dir: String,
    pub active_segment: Option<String>,
    pub total_bytes: u64,
    pub segments: u64,
    pub fs_free_bytes: u64,
    pub last_sync_us: Option<i64>,
    pub write_errors: u64,
    pub last_error: Option<String>,
    /// Batches or events the writer could not keep up with (should stay 0).
    pub dropped: u64,
}

/// State shared between the components and the API.
#[derive(Debug, Default)]
pub struct Shared {
    status: Mutex<Status>,
    /// Monotonic ms of the batcher's last tick, for the watchdog.
    pub pipeline_heartbeat_ms: AtomicU64,
    /// Monotonic ms of the log writer's last loop, for the watchdog.
    pub log_heartbeat_ms: AtomicU64,
}

impl Shared {
    pub fn snapshot(&self) -> Status {
        self.status.lock().expect("status lock").clone()
    }

    pub fn update(&self, f: impl FnOnce(&mut Status)) {
        f(&mut self.status.lock().expect("status lock"));
    }

    pub fn beat(counter: &AtomicU64) {
        counter.store(sero_sys::now_ms() as u64, Ordering::Relaxed);
    }

    /// Both loops ran within `max_age_ms`.
    pub fn healthy(&self, max_age_ms: u64) -> bool {
        let now = sero_sys::now_ms() as u64;
        [&self.pipeline_heartbeat_ms, &self.log_heartbeat_ms]
            .iter()
            .all(|c| now.saturating_sub(c.load(Ordering::Relaxed)) <= max_age_ms)
    }
}
