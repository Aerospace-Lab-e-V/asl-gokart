//! The key reader: a PN532 module on the Pi's SPI bus. Drivers sign in with their personal
//! key (ADR-0003); this module only reads it, [`crate::driver`] decides what a tap does.
//!
//! A blocking thread sets the chip up (see [`chip`]) and polls it; [`presence`] turns
//! polls into taps. When the chip stops answering, the provider opens it again every few
//! seconds. Only a key's factory-set identifier is read, nothing is written to keys.
//!
//! The identifier is all it takes to copy a key. It is in the status (which the headunit
//! shows in engineering mode only), but not in the stream, and the logs have the masked form.

pub mod chip;
#[cfg(test)]
mod fake;
pub mod presence;

use std::{
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
};

use anyhow::Result;
use pn532::Interface;
use serde_json::json;
use tokio::sync::{mpsc, watch};
use tracing::{info, warn};

use crate::{
    config, driver,
    log::LogHandle,
    status::{KeyStatus, NfcStatus, Shared},
    stream::{KeyTap, Tap},
};
use chip::{Chip, Uid};
use presence::Presence;

const DEVICE_RETRY: Duration = Duration::from_secs(2);
const POLL_INTERVAL: Duration = Duration::from_millis(150);
/// Failed polls in a row until the chip is opened again.
const MAX_FAILURES: u32 = 5;

enum ReaderEvent {
    Ready {
        firmware: String,
    },
    Key {
        uid: Uid,
        t_us: i64,
    },
    /// A poll failed, the next one may work.
    Glitch,
    /// The reader gave up.
    Failed(String),
}

pub struct Provider {
    cfg: config::Nfc,
    shared: Arc<Shared>,
    tap: Arc<Tap>,
    log: LogHandle,
    status: NfcStatus,
    keys: mpsc::Sender<driver::Input>,
}

impl Provider {
    pub fn new(
        cfg: config::Nfc,
        shared: Arc<Shared>,
        tap: Arc<Tap>,
        log: LogHandle,
        keys: mpsc::Sender<driver::Input>,
    ) -> Self {
        let status = NfcStatus {
            state: "starting".into(),
            device: cfg.device.clone(),
            ..Default::default()
        };
        Self {
            cfg,
            shared,
            tap,
            log,
            status,
            keys,
        }
    }

    pub async fn run(self, stop: watch::Receiver<bool>) {
        self.run_with(chip::open_spi, stop).await;
    }

    async fn run_with<I: Interface + 'static>(
        mut self,
        open: fn(&str) -> Result<Chip<I>>,
        mut stop: watch::Receiver<bool>,
    ) {
        if !self.cfg.enabled {
            self.set_state("disabled", None);
            return;
        }
        loop {
            if Path::new(&self.cfg.device).exists() {
                let stopping = self.read(open, &mut stop).await;
                if stopping {
                    self.set_state("stopped", None);
                    return;
                }
            } else if self.status.state != "waiting_for_device" {
                info!(device = %self.cfg.device, "no key reader: is SPI enabled?");
                self.set_state("waiting_for_device", None);
            }
            if sleep_or_stop(DEVICE_RETRY, &mut stop).await {
                self.set_state("stopped", None);
                return;
            }
        }
    }

    /// Runs the reader thread until it fails (`false`) or the agent stops (`true`).
    async fn read<I: Interface + 'static>(
        &mut self,
        open: fn(&str) -> Result<Chip<I>>,
        stop: &mut watch::Receiver<bool>,
    ) -> bool {
        let (tx, mut rx) = mpsc::channel(16);
        let stop_reader = Arc::new(AtomicBool::new(false));
        let reader = {
            let device = self.cfg.device.clone();
            let stop_reader = stop_reader.clone();
            thread::Builder::new()
                .name("nfc-reader".into())
                .spawn(move || read_loop(|| open(&device), &tx, &stop_reader))
        };
        let reader = match reader {
            Ok(r) => r,
            Err(e) => {
                self.failed(format!("starting the reader: {e}"));
                return false;
            }
        };
        let stopping = loop {
            tokio::select! {
                event = rx.recv() => match event {
                    Some(event) => self.handle(event),
                    None => break false,
                },
                _ = stop.changed() => break true,
            }
        };
        stop_reader.store(true, Ordering::Relaxed);
        // A reader waiting for room in the channel would never see the flag.
        drop(rx);
        let panicked = matches!(
            tokio::task::spawn_blocking(move || reader.join()).await,
            Ok(Err(_))
        );
        if panicked {
            self.failed("the reader crashed".into());
        }
        stopping
    }

    fn handle(&mut self, event: ReaderEvent) {
        match event {
            ReaderEvent::Ready { firmware } => {
                info!(device = %self.cfg.device, %firmware, "key reader ready");
                self.log.event(
                    "nfc.connected",
                    json!({ "device": &self.cfg.device, "firmware": &firmware }),
                );
                self.status.firmware = Some(firmware);
                self.set_state("running", None);
            }
            ReaderEvent::Key { uid, t_us } => {
                let usable = !uid.is_random();
                info!(uid = %uid.masked(), usable, "key tapped");
                self.log.event(
                    "nfc.key",
                    json!({ "uid": uid.masked(), "usable": usable, "t_us": t_us }),
                );
                self.status.keys_read += 1;
                self.status.last_key = Some(KeyStatus {
                    uid: usable.then(|| uid.to_string()),
                    usable,
                    t_us,
                });
                self.publish();
                self.tap.key(KeyTap { t_us, usable });
                if usable && self.keys.try_send(driver::Input::Key(uid)).is_err() {
                    warn!("nobody takes the key");
                }
            }
            ReaderEvent::Glitch => {
                self.status.errors += 1;
                self.publish();
            }
            ReaderEvent::Failed(e) => self.failed(e),
        }
    }

    /// Logs only changes: a kart without a reader fails every few seconds, forever.
    fn failed(&mut self, error: String) {
        if self.status.state == "running" {
            warn!("key reader lost: {error}");
            self.log.event(
                "nfc.lost",
                json!({ "device": &self.cfg.device, "error": &error }),
            );
        } else if self.status.error.as_ref() != Some(&error) {
            warn!("key reader: {error}");
        }
        self.set_state("error", Some(error));
    }

    fn set_state(&mut self, state: &str, error: Option<String>) {
        self.status.state = state.into();
        self.status.error = error;
        self.publish();
    }

    fn publish(&self) {
        let status = self.status.clone();
        self.shared.update(|s| s.nfc = status);
    }
}

/// Blocking: opens the chip and polls it until stopped or it fails for good.
fn read_loop<I: Interface>(
    open: impl FnOnce() -> Result<Chip<I>>,
    tx: &mpsc::Sender<ReaderEvent>,
    stop: &AtomicBool,
) {
    let mut chip = match open() {
        Ok(chip) => chip,
        Err(e) => {
            let _ = tx.blocking_send(ReaderEvent::Failed(format!("{e:#}")));
            return;
        }
    };
    let firmware = chip.firmware().to_owned();
    if tx.blocking_send(ReaderEvent::Ready { firmware }).is_err() {
        return;
    }
    let mut presence = Presence::default();
    let mut failures = 0;
    while !stop.load(Ordering::Relaxed) {
        let event = match chip.poll() {
            Ok(seen) => {
                failures = 0;
                let t_us = crate::log::now_ns() as i64 / 1000;
                let tapped = presence.update(seen.as_ref());
                seen.filter(|_| tapped)
                    .map(|uid| ReaderEvent::Key { uid, t_us })
            }
            Err(e) => {
                failures += 1;
                if failures == MAX_FAILURES {
                    let _ = tx.blocking_send(ReaderEvent::Failed(format!("{e:#}")));
                    return;
                }
                Some(ReaderEvent::Glitch)
            }
        };
        if let Some(event) = event
            && tx.blocking_send(event).is_err()
        {
            break;
        }
        thread::sleep(POLL_INTERVAL);
    }
    let _ = chip.field_off();
}

/// `true` if asked to stop.
async fn sleep_or_stop(d: Duration, stop: &mut watch::Receiver<bool>) -> bool {
    tokio::select! {
        _ = tokio::time::sleep(d) => false,
        _ = stop.changed() => true,
    }
}

#[cfg(test)]
mod tests {
    use std::{fs, sync::LazyLock};

    use super::*;
    use crate::{
        log::{LogWriter, SessionInfo},
        stream::Note,
    };
    use fake::Fake;

    const NTAG: [u8; 7] = [0x04, 0x78, 0x9B, 0x0A, 0x92, 0x72, 0x80];

    struct Rig {
        shared: Arc<Shared>,
        stop: watch::Sender<bool>,
        task: tokio::task::JoinHandle<()>,
        writer: LogWriter,
        dir: std::path::PathBuf,
        keys: mpsc::Receiver<driver::Input>,
    }

    fn start(
        name: &str,
        cfg: config::Nfc,
        open: fn(&str) -> Result<Chip<Fake>>,
        tap: Arc<Tap>,
    ) -> Rig {
        let dir =
            std::env::temp_dir().join(format!("kart-agent-nfc-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let shared = Arc::new(Shared::default());
        let session = SessionInfo {
            kart_id: "kart-01".into(),
            session_id: "s".into(),
            boot_id: "b".into(),
            agent_version: "test".into(),
            run: 1,
        };
        let (writer, log) = LogWriter::spawn(
            &dir,
            session,
            0,
            config::Log::default(),
            config::Retention::default(),
            shared.clone(),
        )
        .unwrap();
        let (stop, stopped) = watch::channel(false);
        let (keys, received) = mpsc::channel(8);
        let provider = Provider::new(cfg, shared.clone(), tap, log, keys);
        Rig {
            shared,
            stop,
            task: tokio::spawn(provider.run_with(open, stopped)),
            writer,
            dir,
            keys: received,
        }
    }

    impl Rig {
        async fn until(&self, what: &str, f: impl Fn(&NfcStatus) -> bool) -> NfcStatus {
            for _ in 0..500 {
                let nfc = self.shared.snapshot().nfc;
                if f(&nfc) {
                    return nfc;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            panic!("{what}: {:?}", self.shared.snapshot().nfc);
        }

        /// Stops everything and returns what was written to the MCAP log.
        async fn finish(self) -> Vec<u8> {
            self.stop.send(true).unwrap();
            tokio::time::timeout(Duration::from_secs(5), self.task)
                .await
                .expect("stops in time")
                .unwrap();
            assert_eq!(self.shared.snapshot().nfc.state, "stopped");
            tokio::task::spawn_blocking(move || self.writer.stop())
                .await
                .unwrap();
            let mut events = Vec::new();
            for entry in fs::read_dir(self.dir.join("log/s")).unwrap() {
                let bytes = fs::read(entry.unwrap().path()).unwrap();
                for message in mcap::MessageStream::new(&bytes).unwrap() {
                    events.extend_from_slice(&message.unwrap().data);
                }
            }
            events
        }
    }

    /// Any device that exists; the fake does not open it.
    fn cfg() -> config::Nfc {
        config::Nfc {
            enabled: true,
            device: "/dev/null".into(),
        }
    }

    #[tokio::test]
    async fn a_tap_reaches_status_stream_and_log() {
        static CHIP: LazyLock<Fake> = LazyLock::new(Fake::default);
        let tap = Arc::new(Tap::default());
        let mut notes = tap.subscribe_notes();
        let mut rig = start("tap", cfg(), |_| Chip::init(CHIP.clone()), tap);
        let nfc = rig.until("running", |n| n.state == "running").await;
        assert_eq!(nfc.firmware.as_deref(), Some("PN532 1.6"));

        CHIP.state().key = Some(NTAG.to_vec());
        let Note::Key(key) = notes.recv().await.unwrap() else {
            panic!("not a key");
        };
        assert!(key.usable);
        // Held for some more polls: still one tap.
        tokio::time::sleep(POLL_INTERVAL * 4).await;
        let nfc = rig.shared.snapshot().nfc;
        assert_eq!(nfc.keys_read, 1);
        let last = nfc.last_key.unwrap();
        assert_eq!(last.uid.as_deref(), Some("04789B0A927280"));
        assert_eq!(last.t_us, key.t_us);
        assert!(
            matches!(rig.keys.try_recv(), Ok(driver::Input::Key(k)) if k.to_string() == "04789B0A927280")
        );

        let log = String::from_utf8(rig.finish().await).unwrap();
        assert!(log.contains("nfc.key") && log.contains("…7280"), "{log}");
        assert!(!log.contains("04789B0A927280"), "{log}");
        assert!(!CHIP.state().field_on);
    }

    #[tokio::test]
    async fn a_phone_is_reported_as_not_usable_without_its_identifier() {
        static CHIP: LazyLock<Fake> = LazyLock::new(Fake::default);
        CHIP.state().key = Some(vec![0x08, 1, 2, 3]);
        let mut rig = start("phone", cfg(), |_| Chip::init(CHIP.clone()), Arc::default());
        let nfc = rig.until("key read", |n| n.keys_read == 1).await;
        let last = nfc.last_key.unwrap();
        assert_eq!((last.uid, last.usable), (None, false));
        assert!(rig.keys.try_recv().is_err());
        rig.finish().await;
    }

    #[tokio::test]
    async fn an_unplugged_chip_is_reported_and_comes_back() {
        static CHIP: LazyLock<Fake> = LazyLock::new(Fake::default);
        let rig = start(
            "unplug",
            cfg(),
            |_| Chip::init(CHIP.clone()),
            Arc::default(),
        );
        rig.until("running", |n| n.state == "running").await;
        CHIP.state().dead = true;
        let nfc = rig.until("error", |n| n.state == "error").await;
        assert!(nfc.error.unwrap().contains("no answer from the PN532"));
        CHIP.state().dead = false;
        rig.until("running again", |n| n.state == "running").await;
        rig.finish().await;
    }

    #[tokio::test]
    async fn without_spi_it_waits_for_the_device() {
        let cfg = config::Nfc {
            device: "/dev/no-such-spidev".into(),
            ..cfg()
        };
        let rig = start("no-spi", cfg, |_| unreachable!(), Arc::default());
        rig.until("waiting", |n| n.state == "waiting_for_device")
            .await;
        rig.finish().await;
    }
}
