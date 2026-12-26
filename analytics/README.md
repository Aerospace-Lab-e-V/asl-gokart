# Kart Telemetry & Analytics

Real-time telemetry and long-term analytics for our electric go-kart. Data from the onboard ECUs is collected on the Raspberry Pi head unit, streamed live to our own infrastructure over LTE/5G, and stored for analysis. The same platform shows live data during a session and historical data across seasons, and lets authorized team members adjust vehicle parameters remotely.

> **Core principle:** the kart's local log is the source of truth. The live stream is a best-effort preview. Anything lost on the link is backfilled from the kart afterwards, so every session ends up complete in the cloud.

---

## Architecture

```mermaid
flowchart TB
    subgraph kart["Kart"]
        ecus["Zone controllers (ECUs)"]
        sensors["USB GPS, RFID key reader"]
        subgraph pi["Raspberry Pi"]
            agent["kart-agent<br/>(systemd service)"]
            headunit["Headunit<br/>(Electron app)"]
            log[("Session log, MCAP<br/>source of truth")]
        end
    end

    timing["Trackside timing<br/>(speedcamera)"]
    browser["Browser<br/>(portal, Grafana)"]
    keycloak["Lab Keycloak<br/>(SSO, identity only)"]
    nginx["Lab border Nginx (DMZ), TLS on 443<br/>/mqtt requires a device certificate"]

    subgraph vm["Proxmox VE: Debian 13 VM (Docker Compose)"]
        enroll["enroll<br/>(device CA, broker users)"]
        broker["Mosquitto<br/>(per-device login, ACLs)"]
        caddy["portal-proxy<br/>(Caddy)"]
        ingest["ingest"]
        db[("TimescaleDB")]
        grafana["Grafana<br/>(history, near-live)"]
        portal["Portal, Next.js<br/>(live view, users, roles)"]
        worker["Portal worker<br/>(driver sign-in)"]
        userdb[("Portal schema<br/>users, roles, keys, drives")]
    end

    ecus -->|"Sero/UDP events"| agent
    ecus <-->|"Sero/UDP signals, commands"| headunit
    sensors -->|"USB, SPI"| agent
    agent -->|"every batch"| log
    agent <-->|"local API: status, config,<br/>enrollment, live stream (SSE)"| headunit

    agent -->|"LTE/5G, MQTT over wss:<br/>live (~50 ms batches, QoS 0), status"| nginx
    timing <-->|"MQTT over wss:<br/>laps out, live and status in"| nginx
    browser <-->|"https, wss"| nginx

    nginx <-->|"/mqtt"| broker
    nginx -->|"/enroll/<br/>(lab network, VPN)"| enroll
    nginx <-->|"/ and /live-mqtt"| caddy
    nginx -->|"/grafana/"| grafana

    enroll -->|"manages users, roles"| broker
    broker -->|"live, status, laps"| ingest
    broker -->|"live view:<br/>MQTT over WebSocket"| caddy
    ingest --> db
    db -->|"recent samples, laps"| portal
    db --> grafana
    grafana -->|"OIDC sign-in"| keycloak

    caddy <--> portal
    portal -->|"OIDC sign-in"| keycloak
    portal --> userdb
    portal -->|"short-lived broker logins"| enroll
    userdb <--> worker
    worker <-->|"sign-ins, profiles"| broker
```

Planned: backfill of log chunks from the kart, limits in the drivers' profiles, and remote commands, which kart-agent will validate, apply and acknowledge.

**Latency target:** aim for ≤ 250 ms from ECU to the screen in the pits; 500 ms is the hard limit. Budget: 25–50 ms batching, 50–150 ms LTE uplink, ~5 ms border proxy and broker, leaving tens of milliseconds for the browser to decode and render. That is why the live view reads MQTT directly over WebSocket. Every path through Grafana adds a database poll or a fixed flush timer, which costs 100 ms to 1 s. LTE spikes cause gaps in the live view only; backfill restores them.

---

## Tech stack

| Layer | Choice |
|---|---|
| Onboard agent | Rust (Tokio, rumqttc) on Raspberry Pi, systemd service in the headunit `.deb`; Sero via the C++ sero library (`sero-sys`) |
| Local log | MCAP session segments (zstd); an upload index comes with backfill |
| Time sync | chrony with GPS + PPS; Pi is time source for ECUs |
| Network | MQTT over WebSocket and TLS on 443 through the lab's border Nginx; device certificates from our own CA open the gate, a per-device broker login is the identity ([ADR-0004](docs/adr/0004-device-access-to-the-broker.md)). The kart dials out; no open ports on the kart |
| Transport | MQTT 5, Protobuf payloads, zstd-compressed batches |
| Broker | Mosquitto (or NanoMQ) |
| Time-series DB | TimescaleDB |
| Portal | TypeScript: Next.js, tRPC, Drizzle, better-auth, Tailwind + shadcn/ui ([ADR-0005](docs/adr/0005-portal.md)). Its live view (Chart.js, Leaflet) reads MQTT over WebSocket straight from the broker |
| Dashboards | Grafana OSS on TimescaleDB (history, near-live overview) |
| Session deep dive | Lichtblick / PlotJuggler (open MCAP files directly) |
| Auth | The lab's Keycloak (UCS SSO) for the web services over OIDC, identity only; Grafana and the portal use it (runbook, [section 7](deploy/vm/README.md#7-grafana-sign-in-with-the-lab-sso) and [8](deploy/vm/README.md#8-portal-sign-in-with-the-lab-sso-adr-0005)). Users, driver profiles and roles live in our own DB ([ADR-0003](docs/adr/0003-driver-profiles-and-remote-limits.md)) |
| Platform | Docker Compose in a Debian 13 VM on Proxmox VE (DMZ); images on GHCR, pulled by a systemd timer |
| Later | Parquet archive on S3-compatible storage, analysis tooling, MediaMTX for video, LoRa fallback link (ChirpStack if LoRaWAN) |

> Grafana OSS supports OIDC but not SAML (SAML is Enterprise-only). Connect Grafana to Keycloak via OIDC; Keycloak handles any SAML identity provider upstream.

---

## Repository layout

```
analytics/
├── schema/          # Source of truth: signal catalog + protobuf definitions
│   ├── signals.yaml # name, ECU, unit, scale, rate, limits
│   ├── proto/       # telemetry.proto, timing.proto, commands.proto (driver sign-in)
│   └── buf.yaml     # lint + breaking-change checks
├── docs/adr/        # architecture decisions
├── crates/          # Rust workspace (server crates carry their own Dockerfile)
│   ├── telemetry-schema/  # types generated from schema/
│   ├── ecu-sero/          # Sero wire layouts of the zone controllers (decode + encode)
│   ├── sero-sys/          # bindings for the sero C++ runtime (git submodule) + C shim
│   ├── kart-mqtt/         # MQTT uplink shared by kart-agent and kart-sim
│   ├── kart-agent/        # runs on the Pi (dist/: systemd unit, example config)
│   ├── ingest/            # MQTT → TimescaleDB, idempotent by (session, seq)
│   ├── enroll/            # device enrollment: device CA, approval by code, per-device broker users (ADR-0004)
│   ├── enroll-proto/      # enrollment wire format, shared by enroll and kart-agent
│   ├── lap-timing/        # (planned) GPS geofence → lap_crossings
│   └── kart-sim/          # fake kart: publishes over MQTT, or plays the ECUs over Sero
├── web/
│   └── portal/      # web portal (Next.js): live view, sign-in, users, roles, keys, drives, audit log so far;
│                    # src/worker: signs drivers in on the karts (ADR-0005)
├── maps/            # offline map packs for the headunit: areas.yaml → PMTiles on the `maps` GitHub release
├── db/migrations/   # TimescaleDB schema, hypertables, continuous aggregates
├── grafana/
│   ├── dashboards/  # dashboard JSON (provisioned, read-only in prod)
│   └── provisioning/
├── deploy/
│   ├── compose/     # Docker Compose stacks
│   │   ├── compose.yml       # shared: broker, TimescaleDB, Grafana
│   │   ├── compose.dev.yml   # local overrides (exposed ports, dev credentials)
│   │   ├── compose.prod.yml  # prod overrides (GHCR images, enroll, restart policies, volumes)
│   │   ├── caddy/            # proxy in front of the portal
│   │   ├── .env.example      # variable names only; the real .env is untracked
│   │   └── timescaledb-init/ # first-start DB setup (database roles of Grafana and the portal)
│   ├── mosquitto/   # broker config (dev: anonymous, prod: dynamic security plugin)
│   ├── vm/          # production host: runbook, installer, updater, systemd units, border Nginx example
│   └── bundle.Dockerfile # deploy bundle (compose + config) published next to the images
└── testdata/sessions/      # (planned) small recorded sessions (Git LFS)
```

---

## Getting started (local development)

You don't need the kart to work on most of this. `kart-sim` simulates a kart driving laps on a placeholder track and publishes its telemetry through the real MQTT path. Replaying recorded sessions comes later.

**Prerequisites:** Docker (with Compose). For working on the Rust code: Rust (stable) and the sero submodule (`git submodule update --init`, or clone with `--recursive`). For the portal: [Bun](https://bun.sh) (`buf` comes with its npm dependencies). Later: Git LFS.

### One-command demo

Runs the whole pipeline in containers: fake kart → Mosquitto → ingest → TimescaleDB → Grafana.

```bash
docker compose -f deploy/compose/compose.yml -f deploy/compose/compose.dev.yml --profile sim up --build
```

Open Grafana at http://localhost:3000 (anonymous viewer access; admin login is `admin` / `admin`). If port 3000 is taken (the speedcamera daemon uses it too), start with `GRAFANA_PORT=3001` and open that port instead.
- **Kart Live**: the home dashboard. It refreshes every second and shows the kart moving on the track map. This is a near-live overview only, about 1–2 s behind.
- **Kart Session History**: click a session in the table to open its full time range.

The real-time **live view** is part of the portal, which runs on the host: see [Developing the portal](#developing-the-portal). The raw feed is at `ws://localhost:9001` (MQTT over WebSocket, anonymous in dev).

Stop the stack with `Ctrl-C`. Add `down -v` to wipe the database and Grafana volumes.

### The real kart path, without a kart

The `sero` profile runs what the kart runs: `kart-sim --output sero` plays the zone controllers (lights, battery, motor) over Sero, `kart-agent` consumes them and publishes to the broker, and ingest and Grafana work as in the demo.

```bash
docker compose -f deploy/compose/compose.yml -f deploy/compose/compose.dev.yml --profile sero up --build
curl -s 127.0.0.1:7411/v1/status   # the agent's status, as the headunit sees it
```

Natively, both need an interface with IPv4 and multicast; any local Docker bridge that is up works (`ip -br addr`):

```bash
cargo run -p kart-sim -- --output sero --sero-interface <iface>
cargo run -p kart-agent -- --state-dir /tmp/ka/state --runtime-dir /tmp/ka/run --config-dir /tmp/ka/etc \
    --config my-agent.toml      # e.g. [sero] interface = "<iface>", [live] broker_url = "mqtt://localhost:1883"
cargo run -p sero-sys --example sniff -- <iface> 0x0004:0x8001   # raw Sero events
```

To work on the headunit or on how it uses kart-agent, none of this is needed: `bun run start` in [`infotainment/headunit`](../infotainment/headunit/README.md#run) starts both with a simulated kart. If an agent already answers on `127.0.0.1:7411`, like the one of the `sero` profile, it uses that one instead of starting its own.

### Developing ingest / kart-sim locally

```bash
# 1. Start the backend only (broker, TimescaleDB, Grafana)
docker compose -f deploy/compose/compose.yml -f deploy/compose/compose.dev.yml up -d

# 2. Start ingest. It applies db/migrations automatically (sqlx) and syncs the signal catalog.
DATABASE_URL=postgres://kart:kart@localhost:5432/telemetry cargo run -p ingest

# 3. Drive a fake kart (new session per run; see --help for drive mode, duration, track position)
cargo run -p kart-sim -- --kart-id kart-01 --drive-mode sport

# Tests: catalog consistency, protobuf round trip, sim values within signals.yaml limits
cargo test --workspace
```

Useful checks:

```bash
# Raw MQTT traffic (payloads are Protobuf, so mostly binary)
docker compose -f deploy/compose/compose.yml -f deploy/compose/compose.dev.yml exec mosquitto mosquitto_sub -t 'kart/#' -v

# Rows per signal
docker compose -f deploy/compose/compose.yml -f deploy/compose/compose.dev.yml exec timescaledb \
  psql -U kart -d telemetry -c "SELECT s.name, count(*), max(time) FROM samples JOIN signals s ON s.id = signal_id GROUP BY 1 ORDER BY 1"
```

New signals: add them to `schema/signals.yaml` (new id, never reuse one) and to the sim in `crates/kart-sim/src/physics.rs`. No proto or DB change is needed. The tests fail if a catalog signal is not simulated or leaves its `min`/`max` range.

### Developing the portal

The portal runs on the host, next to the database and a Keycloak container that stands in for the lab SSO. Its users are made up: `ada`, `emil` and `dora`, each with their name as password (`deploy/compose/keycloak/lab-realm.dev.json`).

```bash
# Backend, Keycloak, and a fake kart with its history. Without `--profile sim`: no live data.
docker compose -f deploy/compose/compose.yml -f deploy/compose/compose.dev.yml --profile portal --profile sim up -d --build

cd web/portal
bun install
cp .env.example .env
bun run db:migrate
bun run dev                               # http://localhost:3100
bun run make-admin ada@lab.example        # after ada has signed in once
```

**Signing in on the kart** needs the kart's real path instead of the demo, and the worker. The simulator stands still for 30 s after every three laps, because drivers only change at standstill:

```bash
SIM_PIT_STOP_S=30 docker compose -f deploy/compose/compose.yml -f deploy/compose/compose.dev.yml --profile portal --profile sero up -d --build
bun run worker                            # in web/portal, next to `bun run dev`

# A tap, without a key reader. The first one gives a link code (driver.link in the status).
curl -H 'content-type: application/json' -d '{"uid":"04A1B2C3D4E5F6"}' 127.0.0.1:7411/v1/driver/simulated-key
curl -s 127.0.0.1:7411/v1/status | jq .driver
```

The development broker accepts everyone, so the live view needs no broker login here: leave `ENROLL_URL` unset. `bun run gen` (also run by `dev` and `build`) generates `src/gen/` from `schema/proto` and `schema/signals.yaml`. Generated files are not committed.

Change tables in `src/server/db/schema.ts`, then `bun run db:generate` writes the migration to commit. `lint`, `format:check`, `typecheck` and `test` work as usual; `bun run test:e2e` signs in through the real Keycloak and needs the setup above, with the fake kart as the only one. `e2e/keys.spec.ts` needs the setup for signing in on the kart instead (`bun run test:e2e keys`; the others: `bun run test:e2e live portal`). It ends one user's live view by deactivating them only when `ENROLL_URL` is set.

> Exact commands will be updated as each component lands.

---

## Components

### `kart-agent` (Raspberry Pi)
The vehicle-data gateway on the Pi. It subscribes to the zone controllers' Sero events and reads the USB GPS, decodes both into catalog signals (stamped when received), and writes **everything** to the local session log first. It also reads the drivers' RFID keys. In parallel it publishes batched live data over MQTT; backfill and parameter commands (checked against its own allowlist and ranges, never trusting the cloud alone) come later. Why it is a separate service rather than part of the Electron app: [ADR-0001](docs/adr/0001-kart-agent-integration.md).

- **Deployment.** The agent ships inside the headunit `.deb` (`/usr/lib/headunit/resources/kart-agent/`) and runs as the systemd service `kart-agent`, independent of the app: it keeps logging when the app is closed, crashed or updating. The package's maintainer scripts link, enable and restart the unit; the in-app updater updates both. CI cross-builds it with `cargo zigbuild` for x86_64 and aarch64 (glibc ≥ 2.31, no C++ runtime) and tests the package lifecycle on the runner (`infotainment/headunit/packaging/test/`).
- **Configuration.** Built-in defaults, then `/etc/kart-agent/agent.toml` (optional, see `crates/kart-agent/dist/agent.toml.example`), then what the headunit's Telemetry page set (`/var/lib/kart-agent/config.override.json`). `live.enabled` switches the uplink only; local logging is always on.
- **Uplink and enrollment** ([ADR-0004](docs/adr/0004-device-access-to-the-broker.md)). In production the broker URL is `wss://<DEVICE_HOST>/mqtt` through the lab's border Nginx, which needs a client certificate; the agent also logs in to the broker as the kart's own user. Both come from enrollment: *Enroll* on the Telemetry page (engineering mode) generates a key on the Pi, sends a signing request to `https://<DEVICE_HOST>/enroll/` (or `[enroll] url`) and shows the returned code until an admin approves it with `kart-enroll approve <CODE>` on the VM (see `deploy/vm/README.md`). Certificate, key and login land in `/var/lib/kart-agent/identity/`; from then on the certificate's ID replaces `kart_id`. A pending request survives restarts. The status reports the enrollment and, under `live.error`, why the uplink is not connected (not enrolled, certificate refused, login refused, clock not set). `mqtt://` still works for development and in the lab; `ws://` for tests.
- **GPS.** A u-blox 6 receiver on USB (Navilock NL-602U), found at `/dev/serial/by-id/usb-u-blox*` or the path in `[gps] device`. On every open the agent configures the receiver's RAM (nothing is saved to it): `rate_hz` solutions per second (default 5, the u-blox 6 maximum), the automotive dynamic model, and only RMC, GGA and GSA sentences. Each solution becomes `gps.fix` and `gps.satellites`, plus position, speed, altitude and HDOP when there is a fix (`gps.heading` only above 3 km/h). All samples of one solution share a timestamp: the Pi's receive time, like Sero samples; GPS time is not used for the clock yet. Unplugging is fine: the agent waits and reopens. The systemd unit allows USB serial ports (`DeviceAllow=char-ttyACM`, group `dialout`). On a dev machine: `cargo run -p kart-agent -- --config crates/kart-agent/dev/agent.gps.toml` (see the file for the directories).
- **Key reader.** A PN532 NFC module (V3) on the Pi's SPI bus reads the drivers' RFID keys. A tap signs its owner in or out, see *Driver*.
  - *Setup on the Pi.* Switch SPI on once with `sudo raspi-config nonint do_spi 0` and reboot. Set the module's switches to SPI (1 off, 2 on; compare with the table printed on the board). Keep the wires short:

    | PN532 | Pi header pin |
    |---|---|
    | VCC | 1 (3.3 V) |
    | GND | 6 |
    | SCK | 23 (GPIO11) |
    | MISO | 21 (GPIO9) |
    | MOSI | 19 (GPIO10) |
    | SS | 24 (GPIO8, CE0) |

  - *Keys.* Only the factory-set identifier of ISO 14443A keys (e.g. NTAG215) is read; nothing is written to them. Phones and cards that make up a new identifier on every read are reported as not usable. Holding a key counts as one tap until it has been away for about 0.6 s.
  - *Privacy.* Whoever knows an identifier can copy the key. The full one is only in `GET /v1/status` (`nfc.last_key.uid`), which the headunit shows on the Telemetry page in engineering mode; the journal and the session log have its last four digits. While someone is signed in, `driver.json` in the runtime directory (in memory, readable by the agent only) has it too, so that the same key still signs out after a restart of the agent.
  - *Troubleshooting.* The Telemetry page says `SPI is off` without `/dev/spidev0.0` and `Not answering` when the module does not respond (wiring, switches); details in the status and the journal. `[nfc] enabled = false` or the switch in the Telemetry settings turns the reader off on a kart without one. The unit allows SPI with `DeviceAllow=char-spi` and the group `spi`.
- **Driver** ([ADR-0003](docs/adr/0003-driver-profiles-and-remote-limits.md)). The agent owns who is signed in. A tap asks the portal's worker over MQTT, and the driver is signed in once their profile has arrived; without a connection the kart stays with a guest. A tap with the same key, `DELETE /v1/driver` (the headunit's button) or 10 minutes at standstill signs out, and so does a reboot, but not a restart of the agent. Drivers only change at standstill (motor speed, else GPS speed). `status.driver` has the driver, the link code of an unknown key and the last notice for the headunit; a `driver` event on the stream says that it changed. `POST /v1/driver/approval` opens a prompt: the next tap then asks the worker whether this key may open engineering mode, and signs nobody in or out.
- **Local API** (loopback only): `GET /v1/status`, `GET /v1/health`, `GET`/`PUT /v1/config` (JSON merge patch), `GET`/`POST`/`DELETE /v1/enroll` on `127.0.0.1:7411`. The headunit polls it for the cloud icon in its header bar (red: not recording) and the Telemetry page (Settings → Telemetry, or tap the icon). Anyone can switch the uplink; kart id, broker, car network interface, the GPS (on/off, device) and the key reader (on/off) need engineering mode, the other settings only the TOML. `tests/fixtures/status.json` is the contract both sides test against. `GET /v1/stream` streams the live samples to the headunit as Server-Sent Events (snapshot on connect, then every sample as it arrives, JSON by catalog name; `curl -N 127.0.0.1:7411/v1/stream`), and a `key` event for each tap at the key reader, without the key's identifier. The headunit takes only the signals no zone controller measures (today `gps.*`) and keeps its own Sero client for the rest, see [ADR-0002](docs/adr/0002-kart-agent-as-headunit-data-source.md); `tests/fixtures/stream.sse` is that contract.
- **Sessions.** One session per power cycle of the Pi (kernel boot id). Agent restarts and updates continue the session and its `seq`.
- **Log.** `/var/lib/kart-agent/log/<session>/seg-<first_seq>-<utc>.mcap`: the same `Batch` bytes as published, plus the schema, session metadata, `signals.yaml` and agent events. Chunks are synced every second; an unfinished `.mcap.active` file after a power cut is readable up to the last sync (`mcap recover`). The oldest segments are deleted above 4 GiB or below 1 GiB free.
- **Clock.** The Pi has no RTC; the status reports whether the clock is synchronised. GPS/PPS time sync comes later.
- On the Pi: `systemctl status kart-agent`, `journalctl -u kart-agent`.

Sero client registry (subscriptions are keyed by client id, so each consumer needs its own):

| Client | Client id | Unicast port |
|---|---|---|
| headunit (`sero-node`) | `0x0002` | 30491 |
| zone controllers | `0x771B` | 30491 |
| kart-agent | `0x0010` | 30492 |
| kart-sim `--output sero` | `0x0F00` + service id | 30500 + service id |
| headunit's simulated kart (development, loopback) | `0x0F00` | 30500 |

The ECU firmware accepts 4 subscribers per event.

### `ingest`
Subscribes to live and backfill topics and writes to TimescaleDB. Inserts are idempotent on `(session_id, seq)`, so live data and backfill can overlap safely and gaps fill in automatically. Lap crossings from `kart/+/laps` go to `lap_crossings`, idempotent on `crossing_id`.

### Portal (in progress)
**So far:** sign-in with the lab SSO, users and roles, deactivating users, audit log, the live view (next section), linking keys, signing in on the kart, the list of drives with their laps, and a page for every driver with their picture, nickname and drives. Limits, stats and the accident log are planned.

It runs as two processes from one image. The **web app** serves the pages and writes to the database. The **worker** (`src/worker`, `node worker.mjs`) holds the connection to the broker: it answers sign-ins and approvals with a key, and keeps each kart's current driver as a retained profile. The web app wakes it with Postgres `NOTIFY`, and it publishes everything again after a restart or a lost connection, so neither side depends on the other running.

One web app behind the lab SSO for accounts, keys, limits, the live view, stats, the accident log and administration ([ADR-0005](docs/adr/0005-portal.md)). It is the only path for changing remotely what a kart is allowed to do. Admins change **driver profiles** (for example the maximum speed), not individual kart parameters: the kart a driver is signed into receives the new limits live and ramps to them, up or down, so the kart never brakes or gains power suddenly. Every request is authenticated (lab SSO), authorized from the roles in our own database, logged (who, which driver, old/new values, when), published to the kart, and only reported as applied after the kart's acknowledgment.

- **Sign-in on the kart** uses a personal RFID key and needs the server: without a confirmed profile, or with nobody signed in, the kart runs as `GUEST` with the most restrictive limits. An unknown key shows a QR code on the headunit; its owner links it to their lab account in the online portal.
- **Not enforced yet:** `zc_throttle` still runs hard-coded limits. Until it is integrated, limits are delivered, shown and logged only. What the Pi can enforce today, such as unlocking engineering mode for users with the `ENGINEER` role, works from the start.
- **Guests:** visitors drive as `GUEST`. Their limit can be changed temporarily in the portal or on the headunit, where it also works offline with the PIN.
- Details: [ADR-0003](docs/adr/0003-driver-profiles-and-remote-limits.md).

### `enroll`
Device enrollment ([ADR-0004](docs/adr/0004-device-access-to-the-broker.md)). Holds the device CA, takes certificate signing requests from karts and timing devices behind the border Nginx (`/enroll/v1/requests`, lab network and VPN only for now), and answers each with a code the device shows. An admin approves by that code (`sudo kart-enroll approve <CODE>` on the VM); the service then creates the device's broker user and role in Mosquitto's dynamic security plugin (pinned to the device's client ID, only its own `kart/<id>/` topics) and signs a one-year client certificate for the approved ID. On every start it also keeps the internal broker users (`ingest`, `portal-worker`) and the roles in sync with this version. `kart-enroll disable <ID>` blocks a device at once.

It also hands out the **broker logins of the portal's live view** ([ADR-0005](docs/adr/0005-portal.md)): one per open page, read-only (`live`, `status`, `laps`), pinned to its own client ID, and valid for 5 min unless the page renews it. The portal asks for them on `:8084` inside the compose network with the secret `PORTAL_ENROLL_SECRET`; without that secret, this API is off. The logins are only known in memory: after a restart, `enroll` removes the old ones, and open pages get a new one within about a second.

### Lap timing
Laps come from a trackside timing device: the speedcamera's light barrier ([speedcamera repo](https://github.com/LeoLTM/speedcamera), lap timer plugin). It joins the driver's phone hotspot, subscribes to its kart's `live` and `status` topics, and publishes one `kart.timing.v1.LapCrossing` (`schema/proto/timing.proto`) per barrier crossing on `kart/{id}/laps`:

- **Durations** are measured by the barrier's microcontroller to the µs (`lap_us`); the wall-clock time `t_us` is the device's NTP clock.
- **Verdict:** the device only counts a crossing when the kart's own GPS put it at the barrier around that time (`VERDICT_ACCEPTED`). A crossing while the kart is far away (someone walking through), too slow, a double trigger or with the kart offline is published as rejected and never ends a lap. Without a usable GPS position or synced clocks the crossing counts as `VERDICT_ACCEPTED_UNVERIFIED`.
- **Storage:** every crossing lands in `lap_crossings`, rejected ones included (they explain gaps). The `laps` view holds the completed laps: counted crossings with a `lap_us`.
- **Delivery:** QoS 1 from an outbox on the device, so crossings recorded while the hotspot was down arrive later; ingest ignores resends.

A GPS-geofence lap source (`crates/lap-timing`, planned) would publish the same message for karts without a barrier.

### Live view
The portal's real-time view for the pit area (`/live` in `web/portal`; the store, decoding and presets are in `src/live/`, the pages in `src/app/(app)/live/`). The crew watches one kart at a time and judges what they see. It shows data and link state only and raises no automatic warnings.

- **Views** (fixed, defined in `src/live/presets.ts`): Overview, Battery, Drivetrain, Thermal, Track (the GPS trail coloured by speed on OpenStreetMap tiles, with the latest position and the light barrier), and Laps (running lap clock, last and best lap, the session's laps and the barrier's crossings with their verdicts). Each view shows value tiles and rolling charts over the last 1, 5 or 10 min (`?window=`).
- **Status line:** broker connection, kart online/offline (retained status, last will), session, data age, lost batches.
- **Sign-in:** every page and the data behind it need a signed-in user. Each open page gets its own short-lived broker login (see [`enroll`](#enroll)). Signing out or being deactivated disconnects it at once.
- **Connection:** `src/live/connection.ts` gets and renews the login and reconnects with a new one when the broker ends it. The WebSocket path is `/live-mqtt` everywhere, because `/mqtt` on the border Nginx belongs to the devices.
- **Data path:** MQTT messages go straight into a store outside React (`src/live/store.ts`). One `requestAnimationFrame` loop redraws the charts when new data arrived; tiles refresh at 10 Hz.
- **History seed:** on open, the charts are filled through the portal's API with the session's recent past, then live data appends. Where both overlap, live data wins. The lap list is seeded with every crossing of the session the same way.
- **Map tiles** come from OpenStreetMap, so the map background needs internet in the browser; the trail draws without it.

This is the contract the implementation follows:

- **Connect** to the broker over MQTT on WebSocket. Dev: anonymous, through the development server. Prod: `wss://` through the border Nginx and Caddy, with the page's broker login. The live view never publishes.
- **Subscribe**
  - `kart/+/status`: retained, so you immediately learn every kart's online state, `session_id` and schema version.
  - `kart/+/live`: QoS 0.
  - `kart/+/laps`: QoS 1, crossings of the lap timing device.
- **Decode** with code generated from `schema/proto/telemetry.proto`, not hand-written:
  - `live` payloads are `kart.telemetry.v1.Batch`;
  - `status` payloads are `Status`;
  - `laps` payloads are `kart.timing.v1.LapCrossing` (`schema/proto/timing.proto`).
- **Signals:** map `Sample.signal_id` through `schema/signals.yaml` (name, unit, min/max, rate). Load the catalog at build time. Ignore unknown IDs, which come from a newer kart-agent.
- **Time:** `Sample.t_us` is Unix time in microseconds from the kart clock (GPS/PPS-disciplined). Plot on that time, not on arrival time.
- **Data age:** show `now − newest t_us`. This is the live latency measurement and the way to verify the 250 ms target. The browser machine's clock must be NTP-synced.
- **Batches** arrive at most every ~50 ms.
  - A batch holds the samples that arrived since the last one. The ECUs send at most 10 Hz (motor every 100 ms, battery and lights only when a value changes), so a signal appears in about every other batch, and intervals without data produce no batch at all.
  - `seq` increments by one per batch. A gap means a batch was lost on the link (QoS 0, expected on LTE). Don't interpolate across it. Backfill only repairs the database, not the live view.
- **Rendering:** the display path has only tens of milliseconds of budget. Buffer incoming samples, draw once per animation frame instead of once per message, and keep a bounded window (for example the last 60 s).
- **Compression:** payloads are uncompressed today. The tech stack plans zstd-compressed batches; if that lands, the browser has to decompress zstd (a WASM decoder in `src/live/decode.ts`).

For testing without the kart, the one-command demo runs `kart-sim`, which publishes `kart/kart-01/live` and `kart/kart-01/status` through the real path.

### Grafana
Historical dashboards, track maps (Geomap) and speed-vs-distance overlays (XY chart) via TimescaleDB, plus a near-live overview polled every second. It is not the real-time view; see the live view above. Dashboards are code in `grafana/dashboards/`; export changes from the UI and commit them.

---

## MQTT topics

| Topic | Direction | QoS | Content |
|---|---|---|---|
| `kart/{id}/live` | kart → cloud | 0 | batched signal samples (~50 ms) |
| `kart/{id}/backfill` | kart → cloud | 1 | log chunks with sequence numbers |
| `kart/{id}/alerts` | kart → cloud | 1 | threshold violations |
| `kart/{id}/status` | kart → cloud | 1, retained | online/offline (last will), agent + schema version |
| `kart/{id}/laps` | timing device → cloud | 1 | lap crossings of the light barrier (`timing.proto`) |
| `kart/{id}/cmd` | cloud → kart | 1 | planned: changes such as the temporary guest limit |
| `kart/{id}/cmd/ack` | kart → cloud | 1 | the kart has applied a profile, with the time |
| `kart/{id}/driver` | kart → cloud | 1 | driver sign-in request, sign-out with its reason, request to approve an action with a key (`commands.proto`, like the next two) |
| `kart/{id}/driver/result` | cloud → kart | 1 | why a sign-in failed, with the link code for an unknown key; that a key was linked; whether a key may approve an action |
| `kart/{id}/profile` | cloud → kart | 1, retained | signed-in driver's profile (name, roles and a small picture; limits later) |

Only the portal's worker may publish to `cmd`, `driver/result` and `profile`. Karts and timing devices connect over `wss://` through the lab's border Nginx, which only lets clients with a certificate from our device CA through. Each device then logs in to the broker as its own user, and the ACLs check that user, so a kart can only use its own topics ([ADR-0004](docs/adr/0004-device-access-to-the-broker.md)). The timing device may only publish to `laps`. Browser clients (the portal's live view) connect through the WebSocket listener and may only subscribe to `live`, `status` and `laps`.

---

## Deployment

Production runs in a Debian 13 VM on a Proxmox VE node in the DMZ, with Docker Compose inside it. Docker runs in a VM rather than an LXC container because a container shares the host kernel, so an escape from it reaches the Proxmox host itself. Deploys are pull-based.

1. Push a tag `analytics-vX.Y.Z`. `ci-analytics-release.yml` runs the checks, then pushes `kart-ingest`, `kart-enroll` and `kart-portal` to GHCR, and last the deploy bundle `kart-analytics-deploy` (compose files, Grafana dashboards, broker config).
2. On the VM, `kart-analytics-update.timer` checks GHCR every 5 minutes for the highest stable version, takes a `pg_dump`, pulls and restarts the stack, and goes back to the previous version if it doesn't come up healthy.

Pre-release tags (`analytics-v1.2.0-rc.1`) are published but only deployed when pinned. Setting up the VM, secrets, pinning and rollback: [deploy/vm/README.md](deploy/vm/README.md).

---

## Conventions

- **Schema changes go through `schema/`.** CI runs `buf lint` and `buf breaking`. Never change a field's meaning; add a new one.
- **Version everything together.** Each session records the `kart-agent` version and schema version used, so old logs stay decodable.
- **CI uses path filters.** A change in `schema/` rebuilds and tests everything; other changes only rebuild what they touch.
- **Dashboards, Grafana config and DB schema are code.** No changes made only in a UI.
- **No secrets in Git.** Server secrets live in an untracked `.env` on the host (only `.env.example` is committed). Device private keys, broker passwords and the device CA key never enter the repo.
- **Safety-relevant code needs a second reviewer.** [`CODEOWNERS`](../.github/CODEOWNERS) requests one for `commands.proto`, `kart-agent`, `enroll` and the portal's worker.

---

## Roadmap

1. **Live MVP:** kart-agent with local logging (done: Sero, MCAP, live MQTT, packaged with the headunit), time sync, device enrollment and the `wss://` uplink (ADR-0004), MQTT, ingest, TimescaleDB, live view, basic Grafana dashboards.
2. **Complete data:** backfill with sequence numbers, lap timing, session and lap-overlay dashboards.
3. **Portal:** one web app behind the lab SSO with accounts, roles and the live view ([ADR-0005](docs/adr/0005-portal.md)). Grafana stays separate (SSO: done).
4. **Drivers:** RFID sign-in on the kart and linking keys, live profile delivery, temporary guest limit, audit log ([ADR-0003](docs/adr/0003-driver-profiles-and-remote-limits.md)); then stats and leaderboards, the accident log, and approving devices in the portal. Limits are applied once `zc_throttle` is integrated.
5. **More data:** video (MediaMTX), LoRa fallback link, Parquet archive and analysis tooling.