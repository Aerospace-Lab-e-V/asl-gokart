//! Live telemetry (`kart/{id}/live`): the batches waiting in the queue, merged into one write.

use anyhow::{Context, Result};
use chrono::{DateTime, Utc};
use prost::Message;
use telemetry_schema::v1::Batch;
use uuid::Uuid;

/// Samples of several batches, column by column, the way `UNNEST` takes them.
#[derive(Debug, Default)]
pub struct Rows {
    pub times: Vec<DateTime<Utc>>,
    pub kart_ids: Vec<String>,
    pub session_ids: Vec<Uuid>,
    pub seqs: Vec<i64>,
    pub signal_ids: Vec<i32>,
    pub values: Vec<f64>,
}

impl Rows {
    pub fn len(&self) -> usize {
        self.times.len()
    }

    pub fn is_empty(&self) -> bool {
        self.times.is_empty()
    }
}

/// The time range one session's samples cover in a write.
#[derive(Debug, Clone, PartialEq)]
pub struct Span {
    pub kart_id: String,
    pub session_id: Uuid,
    pub first: DateTime<Utc>,
    pub last: DateTime<Utc>,
}

/// One database write: the samples of every batch added, and a span per session.
#[derive(Debug, Default)]
pub struct Write {
    pub rows: Rows,
    pub spans: Vec<Span>,
    pub batches: usize,
}

impl Write {
    /// Adds one `kart/{id}/live` message. A message that cannot be decoded is left out.
    pub fn add_message(&mut self, topic: &str, payload: &[u8]) -> Result<()> {
        let Some(kart_id) = telemetry_schema::kart_id_from_topic(topic) else {
            return Ok(());
        };
        let batch = Batch::decode(payload).context("decoding Batch")?;
        let session_id = Uuid::parse_str(&batch.session_id).context("invalid session_id")?;
        self.add(kart_id, session_id, &batch);
        Ok(())
    }

    pub fn add(&mut self, kart_id: &str, session_id: Uuid, batch: &Batch) {
        self.batches += 1;
        for s in &batch.samples {
            let Some(t) = DateTime::<Utc>::from_timestamp_micros(s.t_us) else {
                continue;
            };
            let rows = &mut self.rows;
            rows.times.push(t);
            rows.kart_ids.push(kart_id.to_owned());
            rows.session_ids.push(session_id);
            rows.seqs.push(batch.seq as i64);
            rows.signal_ids.push(s.signal_id as i32);
            rows.values.push(s.value);
            self.widen(kart_id, session_id, t);
        }
    }

    fn widen(&mut self, kart_id: &str, session_id: Uuid, t: DateTime<Utc>) {
        // A write holds one or two sessions, a linear search is enough.
        match self.spans.iter_mut().find(|s| s.session_id == session_id) {
            Some(span) => {
                span.first = span.first.min(t);
                span.last = span.last.max(t);
            }
            None => self.spans.push(Span {
                kart_id: kart_id.to_owned(),
                session_id,
                first: t,
                last: t,
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use telemetry_schema::v1::Sample;

    const S1: &str = "01a267a1-1afd-75be-ba6a-3486939ca72f";
    const S2: &str = "01a25c5d-0000-7000-8000-000000000000";

    fn batch(session: &str, seq: u64, samples: &[(u32, i64, f64)]) -> Batch {
        Batch {
            kart_id: String::new(),
            session_id: session.into(),
            seq,
            samples: samples
                .iter()
                .map(|&(signal_id, t_us, value)| Sample {
                    signal_id,
                    t_us,
                    value,
                })
                .collect(),
        }
    }

    fn t(us: i64) -> DateTime<Utc> {
        DateTime::from_timestamp_micros(us).unwrap()
    }

    #[test]
    fn merges_batches_into_one_set_of_rows() {
        let mut w = Write::default();
        w.add_message(
            "kart/kart-01/live",
            &batch(S1, 7, &[(1, 1_000, 1.5), (2, 1_050, 2.5)]).encode_to_vec(),
        )
        .unwrap();
        w.add_message(
            "kart/kart-01/live",
            &batch(S1, 8, &[(1, 2_000, 3.5)]).encode_to_vec(),
        )
        .unwrap();

        assert_eq!(w.batches, 2);
        assert_eq!(w.rows.len(), 3);
        assert_eq!(w.rows.seqs, [7, 7, 8]);
        assert_eq!(w.rows.signal_ids, [1, 2, 1]);
        assert_eq!(w.rows.values, [1.5, 2.5, 3.5]);
        assert_eq!(w.rows.times, [t(1_000), t(1_050), t(2_000)]);
        assert!(w.rows.kart_ids.iter().all(|k| k == "kart-01"));
        assert_eq!(
            w.spans,
            [Span {
                kart_id: "kart-01".into(),
                session_id: Uuid::parse_str(S1).unwrap(),
                first: t(1_000),
                last: t(2_000),
            }]
        );
    }

    #[test]
    fn keeps_a_span_per_session() {
        let mut w = Write::default();
        let (s1, s2) = (Uuid::parse_str(S1).unwrap(), Uuid::parse_str(S2).unwrap());
        w.add("kart-01", s1, &batch(S1, 1, &[(1, 5_000, 0.0)]));
        w.add("kart-02", s2, &batch(S2, 1, &[(1, 9_000, 0.0)]));
        // Out of order: the span still covers the earliest sample.
        w.add("kart-01", s1, &batch(S1, 2, &[(1, 4_000, 0.0)]));

        assert_eq!(w.spans.len(), 2);
        assert_eq!((w.spans[0].first, w.spans[0].last), (t(4_000), t(5_000)));
        assert_eq!(w.spans[1].kart_id, "kart-02");
        assert_eq!((w.spans[1].first, w.spans[1].last), (t(9_000), t(9_000)));
        assert_eq!(w.rows.session_ids, [s1, s2, s1]);
    }

    #[test]
    fn skips_samples_with_an_impossible_time() {
        let mut w = Write::default();
        w.add(
            "kart-01",
            Uuid::parse_str(S1).unwrap(),
            &batch(S1, 1, &[(1, i64::MAX, 0.0), (2, 1_000, 0.0)]),
        );
        assert_eq!(w.rows.signal_ids, [2]);
        assert_eq!(w.spans[0].first, t(1_000));
    }

    #[test]
    fn a_bad_message_leaves_the_others() {
        let mut w = Write::default();
        assert!(w.add_message("kart/kart-01/live", b"\xff\xff").is_err());
        assert!(
            w.add_message(
                "kart/kart-01/live",
                &batch("not-a-uuid", 1, &[(1, 1, 0.0)]).encode_to_vec()
            )
            .is_err()
        );
        w.add_message(
            "kart/kart-01/live",
            &batch(S1, 3, &[(1, 1_000, 0.0)]).encode_to_vec(),
        )
        .unwrap();
        assert_eq!(w.batches, 1);
        assert_eq!(w.rows.len(), 1);
    }

    #[test]
    fn ignores_topics_without_a_kart() {
        let mut w = Write::default();
        w.add_message("other/live", &batch(S1, 1, &[(1, 1, 0.0)]).encode_to_vec())
            .unwrap();
        assert!(w.rows.is_empty());
        assert_eq!(w.batches, 0);
    }
}
