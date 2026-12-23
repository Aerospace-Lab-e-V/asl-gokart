//! The PN532 itself: set it up, then ask it for a key in its field.
//!
//! Framing, checksums and the SPI transport come from the `pn532` crate. Its blocking
//! `process` is not used: it busy-loops on the bus until the chip answers. Command
//! references are to the PN532 user manual (NXP UM0701-02).

use std::{
    fmt,
    thread::sleep,
    time::{Duration, Instant},
};

use anyhow::{Context as _, Result, anyhow, bail};
use linux_embedded_hal::{
    SpidevDevice,
    spidev::{SpiModeFlags, SpidevOptions},
};
use pn532::{
    Interface, Pn532,
    requests::{BorrowedRequest, Command},
    spi::SPIInterface,
};

/// The chip supports up to 5 MHz; slower tolerates longer wires and is fast enough.
const SPI_HZ: u32 = 1_000_000;
const IC_PN532: u8 = 0x32;
/// The first command after power-up can get lost while the chip wakes up.
const WAKE_ATTEMPTS: u32 = 5;
const COMMAND_TIMEOUT: Duration = Duration::from_millis(100);
const POLL_TIMEOUT: Duration = Duration::from_millis(300);
const READY_INTERVAL: Duration = Duration::from_millis(2);

/// Longest response we accept, without framing.
const RESPONSE_MAX: usize = 55;
/// `pn532` needs 9 bytes of framing on top of the longest response.
const BUFFER: usize = RESPONSE_MAX + 9;

/// The identifier of an ISO 14443A key: 4, 7 or 10 bytes.
#[derive(Clone, PartialEq, Eq)]
pub struct Uid(Vec<u8>);

impl Uid {
    pub fn new(bytes: &[u8]) -> Option<Self> {
        matches!(bytes.len(), 4 | 7 | 10).then(|| Self(bytes.to_vec()))
    }

    pub fn from_hex(hex: &str) -> Option<Self> {
        let bytes: Option<Vec<u8>> = hex
            .as_bytes()
            .chunks(2)
            .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok())
            .collect();
        Self::new(&bytes.filter(|_| hex.len().is_multiple_of(2))?)
    }

    /// Phones and some cards make up a new identifier for every read. ISO 14443-3 marks
    /// those with 4 bytes starting with 0x08.
    pub fn is_random(&self) -> bool {
        self.0.len() == 4 && self.0[0] == 0x08
    }

    /// For logs: whoever knows the full identifier can copy the key.
    pub fn masked(&self) -> String {
        let hex = self.to_string();
        format!("…{}", &hex[hex.len() - 4..])
    }
}

impl fmt::Display for Uid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.iter().try_for_each(|b| write!(f, "{b:02X}"))
    }
}

/// Masked, so that a stray `{:?}` does not put a key into the journal.
impl fmt::Debug for Uid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Uid({})", self.masked())
    }
}

pub struct Chip<I: Interface> {
    pn532: Pn532<I, (), BUFFER>,
    firmware: String,
}

/// Opens the SPI device and sets up the chip behind it.
pub fn open_spi(device: &str) -> Result<Chip<SPIInterface<SpidevDevice>>> {
    let mut spi = SpidevDevice::open(device).with_context(|| format!("opening {device}"))?;
    let options = SpidevOptions::new()
        .bits_per_word(8)
        .max_speed_hz(SPI_HZ)
        .mode(SpiModeFlags::SPI_MODE_0)
        .build();
    spi.configure(&options)
        .with_context(|| format!("configuring {device}"))?;
    Chip::init(SPIInterface { spi })
}

impl<I: Interface> Chip<I> {
    pub fn init(interface: I) -> Result<Self> {
        let mut chip = Self {
            pn532: Pn532::new(interface, ()),
            firmware: String::new(),
        };
        chip.firmware = chip.wake()?;
        // Normal mode, no secure access module; the IRQ pin is not wired.
        chip.command(Command::SAMConfiguration, &[0x01, 0x00, 0x00])?;
        // Only "automatic ATR_RES". Leaving out "automatic RATS" keeps phones and smart
        // cards from adding their long ATS to the answer.
        chip.command(Command::SetParameters, &[0x04])?;
        // Item 5, retries: ATR and PSL at their defaults, few attempts at finding a key
        // (default: try forever), so a poll without one returns right away.
        chip.command(Command::RFConfiguration, &[0x05, 0xFF, 0x01, 0x02])?;
        Ok(chip)
    }

    /// E.g. `PN532 1.6`.
    pub fn firmware(&self) -> &str {
        &self.firmware
    }

    /// The key in the field, if there is one. Afterwards the field is off, which resets
    /// the key: every poll finds it again until it is taken away.
    pub fn poll(&mut self) -> Result<Option<Uid>> {
        // One target, 106 kbps type A.
        let answer = self.exchange(Command::InListPassiveTarget, &[0x01, 0x00], POLL_TIMEOUT)?;
        let uid = parse_target(&answer)?;
        self.field_off()?;
        Ok(uid)
    }

    pub fn field_off(&mut self) -> Result<()> {
        self.command(Command::RFConfiguration, &[0x01, 0x00])
    }

    fn wake(&mut self) -> Result<String> {
        let mut attempt = 1;
        let answer = loop {
            match self.exchange(Command::GetFirmwareVersion, &[], COMMAND_TIMEOUT) {
                Ok(answer) => break answer,
                Err(e) if attempt == WAKE_ATTEMPTS => return Err(e),
                Err(_) => attempt += 1,
            }
        };
        match answer[..] {
            [IC_PN532, version, revision, _] => Ok(format!("PN532 {version}.{revision}")),
            _ => bail!("not a PN532 (answered {answer:02X?})"),
        }
    }

    fn command(&mut self, command: Command, data: &[u8]) -> Result<()> {
        self.exchange(command, data, COMMAND_TIMEOUT).map(drop)
    }

    fn exchange(&mut self, command: Command, data: &[u8], timeout: Duration) -> Result<Vec<u8>> {
        let result = self.try_exchange(command, data, timeout);
        if result.is_err() {
            // The chip may still be working on the command; make it listen again.
            let _ = self.pn532.abort();
        }
        result.with_context(|| format!("{command:?}"))
    }

    fn try_exchange(
        &mut self,
        command: Command,
        data: &[u8],
        timeout: Duration,
    ) -> Result<Vec<u8>> {
        let deadline = Instant::now() + timeout;
        self.pn532
            .send(BorrowedRequest::new(command, data))
            .map_err(chip_error)?;
        self.wait_ready(deadline)?;
        self.pn532.receive_ack().map_err(chip_error)?;
        self.wait_ready(deadline)?;
        self.pn532
            .receive_response(command, RESPONSE_MAX)
            .map(<[u8]>::to_vec)
            .map_err(chip_error)
    }

    fn wait_ready(&mut self, deadline: Instant) -> Result<()> {
        while self
            .pn532
            .interface
            .wait_ready()
            .map_err(|e| anyhow!("{e:?}"))?
            .is_pending()
        {
            if Instant::now() >= deadline {
                bail!("no answer from the PN532");
            }
            sleep(READY_INTERVAL);
        }
        Ok(())
    }
}

fn chip_error<E: fmt::Debug>(e: pn532::Error<E>) -> anyhow::Error {
    anyhow!("{e:?}")
}

/// InListPassiveTarget's answer (7.3.5): number of targets, then for the one we asked for
/// its number, SENS_RES (2), SEL_RES, the identifier's length and the identifier.
fn parse_target(answer: &[u8]) -> Result<Option<Uid>> {
    match answer {
        [0, ..] => Ok(None),
        [1, _, _, _, _, len, rest @ ..] => rest
            .get(..usize::from(*len))
            .and_then(Uid::new)
            .map(Some)
            .context("malformed key identifier"),
        _ => bail!("malformed answer"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nfc::fake::Fake;

    const NTAG: [u8; 7] = [0x04, 0x78, 0x9B, 0x0A, 0x92, 0x72, 0x80];

    #[test]
    fn init_reports_the_firmware() {
        let chip = Chip::init(Fake::default()).unwrap();
        assert_eq!(chip.firmware(), "PN532 1.6");
    }

    #[test]
    fn a_lost_first_command_is_retried() {
        let fake = Fake::default();
        fake.state().ignore_commands = 2;
        assert!(Chip::init(fake).is_ok());
    }

    #[test]
    fn a_silent_chip_is_an_error() {
        let fake = Fake::default();
        fake.state().dead = true;
        let e = format!("{:#}", Chip::init(fake).err().unwrap());
        assert!(e.contains("no answer from the PN532"), "{e}");
    }

    #[test]
    fn another_chip_is_an_error() {
        let fake = Fake::default();
        fake.state().ic = 0x33;
        let e = format!("{:#}", Chip::init(fake).err().unwrap());
        assert!(e.contains("not a PN532"), "{e}");
    }

    #[test]
    fn polls_find_the_key_until_it_is_gone() {
        let fake = Fake::default();
        let mut chip = Chip::init(fake.clone()).unwrap();
        assert_eq!(chip.poll().unwrap(), None);
        fake.state().key = Some(NTAG.to_vec());
        assert_eq!(chip.poll().unwrap(), Uid::new(&NTAG));
        assert_eq!(chip.poll().unwrap(), Uid::new(&NTAG));
        fake.state().key = None;
        assert_eq!(chip.poll().unwrap(), None);
    }

    #[test]
    fn the_field_is_off_between_polls() {
        let fake = Fake::default();
        let mut chip = Chip::init(fake.clone()).unwrap();
        for key in [None, Some(NTAG.to_vec())] {
            fake.state().key = key;
            chip.poll().unwrap();
            assert!(!fake.state().field_on);
        }
    }

    #[test]
    fn every_identifier_length_is_read() {
        let fake = Fake::default();
        let mut chip = Chip::init(fake.clone()).unwrap();
        for len in [4, 7, 10] {
            let key: Vec<u8> = (1..=len).collect();
            fake.state().key = Some(key.clone());
            assert_eq!(chip.poll().unwrap(), Uid::new(&key));
        }
    }

    #[test]
    fn a_corrupt_answer_is_an_error_and_the_next_poll_works() {
        let fake = Fake::default();
        let mut chip = Chip::init(fake.clone()).unwrap();
        fake.state().key = Some(NTAG.to_vec());
        fake.state().corrupt_next = true;
        assert!(chip.poll().is_err());
        assert_eq!(chip.poll().unwrap(), Uid::new(&NTAG));
    }

    #[test]
    fn a_stuck_command_is_aborted_so_the_next_poll_works() {
        let fake = Fake::default();
        let mut chip = Chip::init(fake.clone()).unwrap();
        fake.state().stuck = true;
        assert!(chip.poll().is_err());
        assert_eq!(chip.poll().unwrap(), None);
    }

    #[test]
    fn malformed_targets_are_errors() {
        for answer in [
            &[][..],
            &[1],
            &[1, 1, 0, 0x44, 0],
            // Says 7 bytes, has 3.
            &[1, 1, 0, 0x44, 0, 7, 1, 2, 3],
            // No such length.
            &[1, 1, 0, 0x44, 0, 5, 1, 2, 3, 4, 5],
            &[2, 1, 0, 0x44, 0, 4, 1, 2, 3, 4],
        ] {
            assert!(parse_target(answer).is_err(), "{answer:?}");
        }
    }

    #[test]
    fn only_the_masked_identifier_is_printed_by_accident() {
        let uid = Uid::new(&NTAG).unwrap();
        assert_eq!(uid.to_string(), "04789B0A927280");
        assert_eq!(uid.masked(), "…7280");
        assert_eq!(format!("{uid:?}"), "Uid(…7280)");
    }

    #[test]
    fn random_identifiers_are_recognised() {
        assert!(Uid::new(&[0x08, 1, 2, 3]).unwrap().is_random());
        assert!(!Uid::new(&[0x04, 1, 2, 3]).unwrap().is_random());
        assert!(!Uid::new(&[0x08, 1, 2, 3, 4, 5, 6]).unwrap().is_random());
    }
}
