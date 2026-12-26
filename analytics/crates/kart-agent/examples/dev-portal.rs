//! Stands in for the broker and the portal's worker on a development machine, so that the
//! uplink and signing in with a key work without the analytics stack. `bun run start` in
//! infotainment/headunit runs it; it is not part of any package.
//!
//! It is just enough of an MQTT 3.1.1 broker for one kart-agent, and answers sign-ins like
//! `web/portal/src/worker` (messages: `schema/proto/commands.proto`). The keys are the ones
//! in the headunit's Kart menu (`src/main/dev/kart-menu.ts`). An unknown key gets a link
//! code, and a few seconds later "somebody" has linked it.

use std::{
    collections::HashMap,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result, bail};
use bytes::BytesMut;
use prost::Message as _;
use rumqttc::{
    ConnAck, ConnectReturnCode, Packet, PubAck, Publish, QoS, SubAck, SubscribeReasonCode,
};
use telemetry_schema::commands::v1::{
    Approval, Driver, DriverEvent, DriverResult, KeyLinked, LinkCode, Profile, Refused,
    RefusedReason, Role, driver_event::Event, driver_result::Result as Answer,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::{Instant, sleep_until},
};

const LISTEN: &str = "127.0.0.1:18830";
const MAX_PACKET: usize = 1 << 20;
const LINK_AFTER: Duration = Duration::from_secs(12);

/// Key, name and role; without a role the account is deactivated.
const DRIVERS: [(&str, &str, Option<Role>); 3] = [
    ("04ADA000000001", "Ada", Some(Role::Driver)),
    ("04E31100000002", "Emil", Some(Role::Engineer)),
    ("04D08A00000003", "Dora", None),
];

/// What the worker has to say, on `kart/{id}/{topic}`.
struct Reply {
    topic: &'static str,
    payload: Vec<u8>,
}

struct Link {
    at: Instant,
    kart_id: String,
    sign_in_id: String,
    key_uid: String,
}

#[derive(Default)]
struct Portal {
    /// Keys linked since the start, with their driver's name.
    linked: HashMap<String, String>,
    pending: Option<Link>,
}

impl Portal {
    fn sign_in(&mut self, kart_id: &str, sign_in_id: String, key_uid: String) -> Reply {
        let known = DRIVERS
            .iter()
            .find(|(uid, ..)| *uid == key_uid)
            .map(|&(_, name, role)| (name.to_owned(), role))
            .or_else(|| {
                let name = self.linked.get(&key_uid)?;
                Some((name.clone(), Some(Role::Driver)))
            });
        match known {
            Some((name, Some(role))) => {
                println!("{name} signs in");
                let driver = Driver {
                    user_id: format!("dev-{}", name.to_lowercase().replace(' ', "-")),
                    name,
                    roles: vec![role as i32],
                    color: "#0369a1".into(),
                    ..Default::default()
                };
                let profile = Profile {
                    sign_in_id,
                    driver: Some(driver),
                };
                Reply {
                    topic: "profile",
                    payload: profile.encode_to_vec(),
                }
            }
            Some((name, None)) => {
                println!("{name} is deactivated");
                let reason = RefusedReason::UserDeactivated as i32;
                result(sign_in_id, Answer::Refused(Refused { reason }))
            }
            None => {
                println!("unknown key, linked in {} s", LINK_AFTER.as_secs());
                self.pending = Some(Link {
                    at: Instant::now() + LINK_AFTER,
                    kart_id: kart_id.into(),
                    sign_in_id: sign_in_id.clone(),
                    key_uid,
                });
                let expires = SystemTime::now() + Duration::from_secs(600);
                let code = LinkCode {
                    code: "DEV-KART".into(),
                    url: "http://localhost:3100/link/DEV-KART".into(),
                    expires_at_s: expires
                        .duration_since(UNIX_EPOCH)
                        .expect("clock before 1970")
                        .as_secs() as i64,
                };
                result(sign_in_id, Answer::LinkCode(code))
            }
        }
    }

    /// Only an engineer's key approves anything so far.
    fn approve(request_id: String, key_uid: &str) -> Reply {
        let name = DRIVERS
            .iter()
            .find(|(uid, _, role)| *uid == key_uid && *role == Some(Role::Engineer))
            .map(|(_, name, _)| name.to_string());
        println!("approval: {}", name.as_deref().unwrap_or("refused"));
        let approval = Approval {
            approved: name.is_some(),
            name: name.unwrap_or_default(),
        };
        result(request_id, Answer::Approval(approval))
    }

    /// The pending link, once its time has come.
    fn finish_link(&mut self) -> Option<(String, Reply)> {
        let link = self.pending.take()?;
        let name = format!("New driver {}", self.linked.len() + 1);
        println!("key linked to {name}");
        self.linked.insert(link.key_uid, name.clone());
        let reply = result(link.sign_in_id, Answer::KeyLinked(KeyLinked { name }));
        Some((link.kart_id, reply))
    }
}

fn result(sign_in_id: String, answer: Answer) -> Reply {
    let message = DriverResult {
        sign_in_id,
        result: Some(answer),
    };
    Reply {
        topic: "driver/result",
        payload: message.encode_to_vec(),
    }
}

struct Connection {
    stream: TcpStream,
    input: BytesMut,
    next_id: u16,
}

impl Connection {
    async fn read(&mut self) -> Result<Option<Packet>> {
        loop {
            match Packet::read(&mut self.input, MAX_PACKET) {
                Ok(packet) => return Ok(Some(packet)),
                Err(rumqttc::Error::InsufficientBytes(_)) => {}
                Err(e) => bail!("not MQTT 3.1.1: {e:?}"),
            }
            if self.stream.read_buf(&mut self.input).await? == 0 {
                return Ok(None);
            }
        }
    }

    async fn send(&mut self, packet: Packet) -> Result<()> {
        let mut out = BytesMut::new();
        if let Err(e) = packet.write(&mut out, MAX_PACKET) {
            bail!("encoding {packet:?}: {e:?}");
        }
        Ok(self.stream.write_all(&out).await?)
    }

    async fn reply(&mut self, kart_id: &str, reply: Reply) -> Result<()> {
        let topic = format!("kart/{kart_id}/{}", reply.topic);
        let mut publish = Publish::new(topic, QoS::AtLeastOnce, reply.payload);
        self.next_id = self.next_id % u16::MAX + 1;
        publish.pkid = self.next_id;
        self.send(Packet::Publish(publish)).await
    }
}

/// Serves one agent until it disconnects.
async fn serve(stream: TcpStream, portal: &mut Portal) -> Result<()> {
    let mut agent = Connection {
        stream,
        input: BytesMut::new(),
        next_id: 0,
    };
    loop {
        let link_at = portal.pending.as_ref().map(|l| l.at);
        let packet = tokio::select! {
            packet = agent.read() => match packet? {
                Some(packet) => packet,
                None => return Ok(()),
            },
            () = async { sleep_until(link_at.expect("guarded")).await }, if link_at.is_some() => {
                if let Some((kart_id, reply)) = portal.finish_link() {
                    agent.reply(&kart_id, reply).await?;
                }
                continue;
            }
        };
        match packet {
            Packet::Connect(_) => {
                let ack = ConnAck::new(ConnectReturnCode::Success, false);
                agent.send(Packet::ConnAck(ack)).await?;
            }
            Packet::Subscribe(s) => {
                let granted = SubscribeReasonCode::Success(QoS::AtLeastOnce);
                let ack = SubAck::new(s.pkid, vec![granted; s.filters.len()]);
                agent.send(Packet::SubAck(ack)).await?;
            }
            Packet::PingReq => agent.send(Packet::PingResp).await?,
            Packet::Publish(p) => {
                if p.qos == QoS::AtLeastOnce {
                    agent.send(Packet::PubAck(PubAck::new(p.pkid))).await?;
                }
                let Some(kart_id) = telemetry_schema::kart_id_from_topic(&p.topic) else {
                    continue;
                };
                if p.topic != telemetry_schema::driver_topic(kart_id) {
                    continue;
                }
                let event = DriverEvent::decode(p.payload).context("reading a driver event")?;
                match event.event {
                    Some(Event::SignIn(s)) => {
                        let reply = portal.sign_in(kart_id, event.sign_in_id, s.key_uid);
                        agent.reply(kart_id, reply).await?;
                    }
                    Some(Event::ApprovalRequest(a)) => {
                        let reply = Portal::approve(event.sign_in_id, &a.key_uid);
                        agent.reply(kart_id, reply).await?;
                    }
                    Some(Event::SignOut(_)) => println!("signed out"),
                    None => {}
                }
            }
            Packet::Disconnect => return Ok(()),
            _ => {}
        }
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    let listener = TcpListener::bind(LISTEN)
        .await
        .with_context(|| format!("listening on {LISTEN}"))?;
    println!("portal stand-in on mqtt://{LISTEN}");
    let mut portal = Portal::default();
    // One agent at a time is all there is.
    loop {
        let (stream, _) = listener.accept().await?;
        if let Err(e) = serve(stream, &mut portal).await {
            eprintln!("connection closed: {e:#}");
        }
    }
}
