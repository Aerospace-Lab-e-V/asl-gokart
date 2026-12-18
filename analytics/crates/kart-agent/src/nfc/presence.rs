//! Turns polls into taps: a key counts once when it appears and again only after it was
//! taken away.

use super::chip::Uid;

/// Polls without a key until it counts as taken away. A key at the edge of the field is
/// missed now and then.
const GONE_AFTER: u32 = 4;

#[derive(Clone, PartialEq, Eq)]
enum Key {
    Fixed(Uid),
    /// Any key with a random identifier: it looks like a different one on every poll.
    Random,
}

/// The keys at the reader, with the number of polls that missed them. Usually at most
/// one; two held together may be found in turn and must not count as a tap each time.
#[derive(Default)]
pub struct Presence(Vec<(Key, u32)>);

impl Presence {
    /// One poll's result; `true` if it is a new tap.
    pub fn update(&mut self, seen: Option<&Uid>) -> bool {
        let seen = seen.map(|uid| {
            if uid.is_random() {
                Key::Random
            } else {
                Key::Fixed(uid.clone())
            }
        });
        let mut new = seen.is_some();
        for (key, misses) in &mut self.0 {
            if Some(&*key) == seen.as_ref() {
                *misses = 0;
                new = false;
            } else {
                *misses += 1;
            }
        }
        self.0.retain(|(_, misses)| *misses < GONE_AFTER);
        if new {
            self.0.extend(seen.map(|key| (key, 0)));
        }
        new
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The polls that count as a tap. `.` is no key, `A` and `B` are keys, `r` is a random
    /// identifier that differs on every poll.
    fn taps(polls: &str) -> Vec<usize> {
        let mut presence = Presence::default();
        polls
            .bytes()
            .enumerate()
            .filter(|&(i, c)| {
                let uid = match c {
                    b'.' => None,
                    b'r' => Uid::new(&[0x08, i as u8, 0, 0]),
                    c => Uid::new(&[0x04, c, 0, 0, 0, 0, 0]),
                };
                presence.update(uid.as_ref())
            })
            .map(|(i, _)| i)
            .collect()
    }

    #[test]
    fn holding_a_key_is_one_tap() {
        assert_eq!(taps("..AAAAAAAAAAAAAAAA"), [2]);
    }

    #[test]
    fn a_missed_poll_is_not_a_new_tap() {
        assert_eq!(taps("AA.A..A...A"), [0]);
    }

    #[test]
    fn taking_the_key_away_and_tapping_again_is_a_second_tap() {
        assert_eq!(taps("AA....AA"), [0, 6]);
    }

    #[test]
    fn another_key_counts_at_once() {
        assert_eq!(taps("AABB"), [0, 2]);
    }

    #[test]
    fn two_keys_held_together_count_once_each() {
        assert_eq!(taps("ABABBAAB"), [0, 1]);
    }

    #[test]
    fn a_phone_is_one_tap_although_its_identifier_changes() {
        assert_eq!(taps("rrrr....rr"), [0, 8]);
    }
}
