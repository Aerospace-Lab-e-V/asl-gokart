//! A simulated PN532 for the tests: it parses the frames it is sent and answers the
//! commands the driver uses, as described in the user manual.

use std::{
    collections::VecDeque,
    convert::Infallible,
    sync::{Arc, Mutex, MutexGuard},
    task::Poll,
};

use pn532::Interface;

const ACK: [u8; 6] = [0x00, 0x00, 0xFF, 0x00, 0xFF, 0x00];

pub struct State {
    /// The key in front of the reader.
    pub key: Option<Vec<u8>>,
    /// Unplugged: never answers.
    pub dead: bool,
    /// Commands to lose, like a chip that is still waking up.
    pub ignore_commands: u32,
    /// Busy with a command that never finishes, until the host aborts it with an ACK.
    pub stuck: bool,
    /// Flip a bit in the next answer (not in its ACK).
    pub corrupt_next: bool,
    pub ic: u8,
    pub field_on: bool,
    ready: VecDeque<Vec<u8>>,
}

/// Clones share the chip, so a test can change it while the driver owns another clone.
#[derive(Clone)]
pub struct Fake(Arc<Mutex<State>>);

impl Default for Fake {
    fn default() -> Self {
        Self(Arc::new(Mutex::new(State {
            key: None,
            dead: false,
            ignore_commands: 0,
            stuck: false,
            corrupt_next: false,
            ic: 0x32,
            field_on: false,
            ready: VecDeque::new(),
        })))
    }
}

impl Fake {
    pub fn state(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap()
    }
}

impl State {
    fn answer(&mut self, command: u8, data: &[u8]) -> Vec<u8> {
        match (command, data) {
            (0x02, []) => vec![self.ic, 1, 6, 7],
            (0x14, [1, ..]) | (0x12, [_]) | (0x32, [5, _, _, _]) => vec![],
            (0x32, [1, field]) => {
                self.field_on = field & 1 == 1;
                vec![]
            }
            (0x4A, [1, 0]) => {
                self.field_on = true;
                match &self.key {
                    Some(key) => [&[1, 1, 0x00, 0x44, 0x00, key.len() as u8], &key[..]].concat(),
                    None => vec![0],
                }
            }
            _ => panic!("unexpected command {command:#04x} {data:02x?}"),
        }
    }
}

fn frame(command: u8, data: &[u8]) -> Vec<u8> {
    let body = [&[0xD5, command + 1], data].concat();
    let len = body.len() as u8;
    let sum = body.iter().fold(0u8, |s, b| s.wrapping_add(*b));
    let mut frame = vec![0x00, 0x00, 0xFF, len, len.wrapping_neg()];
    frame.extend(body);
    frame.extend([sum.wrapping_neg(), 0x00]);
    frame
}

impl Interface for Fake {
    type Error = Infallible;

    fn write(&mut self, sent: &mut [u8]) -> Result<(), Infallible> {
        let mut s = self.state();
        // A new command, or an ACK from the host, aborts the current one.
        s.ready.clear();
        if sent == ACK {
            s.stuck = false;
        }
        if s.dead || s.stuck || sent == ACK {
            return Ok(());
        }
        if s.ignore_commands > 0 {
            s.ignore_commands -= 1;
            return Ok(());
        }
        assert_eq!(sent[..3], [0x00, 0x00, 0xFF]);
        assert_eq!(sent[5], 0xD4);
        let end = 5 + usize::from(sent[3]);
        let command = sent[6];
        let data = s.answer(command, &sent[7..end]);
        let mut answer = frame(command, &data);
        if std::mem::take(&mut s.corrupt_next) {
            answer[7] ^= 0x10;
        }
        s.ready.extend([ACK.to_vec(), answer]);
        Ok(())
    }

    fn wait_ready(&mut self) -> Poll<Result<(), Infallible>> {
        if self.state().ready.is_empty() {
            Poll::Pending
        } else {
            Poll::Ready(Ok(()))
        }
    }

    /// Like SPI: the host clocks out as many bytes as it wants, whatever the frame's length.
    fn read(&mut self, buf: &mut [u8]) -> Result<(), Infallible> {
        let frame = self.state().ready.pop_front().expect("read when not ready");
        let n = frame.len().min(buf.len());
        buf.fill(0);
        buf[..n].copy_from_slice(&frame[..n]);
        Ok(())
    }
}
