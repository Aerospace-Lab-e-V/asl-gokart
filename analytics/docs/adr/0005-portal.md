# ADR-0005: One web portal in TypeScript, behind the lab SSO

## Status
Accepted

## Date
2026-12-22

## Context
[ADR-0003](0003-driver-profiles-and-remote-limits.md) decided that driver profiles, stats and admin functions live in
one online portal that includes the pit wall. [ADR-0004](0004-device-access-to-the-broker.md) needs a management
interface behind Keycloak to approve devices. Both left the portal's architecture open (#251).

What it has to do:

- **Accounts:** sign-in with the lab SSO, roles, linking and unlinking RFID keys, deactivating users, audit log
- **Control:** speed limits in driver profiles, the temporary guest limit
- **Live view:** everything the pit wall shows today
- **Stats:** per driver and kart, leaderboards, a simple list of tracks
- **Accident logbook** with a 2D map of the kart, for fun, not for maintenance
- **Devices:** approving karts and timing devices

Constraints:

- **The team maintains it, and knows TypeScript, React and Next.js best.** Rust is kept for low-level and
  performance-critical parts.
- **The live view has a latency target** of 250 ms from ECU to screen, 500 ms at most.
- **It is used on a PC.** The most important controls should work on a phone later.
- **It will be open to the internet**, like Grafana, and shows real names and the karts' positions.
- **Pull-based deployment** with Docker Compose on one VM. The database is dumped before every deploy, and the
  whole VM is in the lab's scheduled Proxmox backups.

"Portal" is a working name.

## Decision

### TypeScript for the portal, Rust for the kart and the data path
| Part | Language |
|---|---|
| Portal: web app, its API, the worker that talks to the karts | TypeScript |
| kart-agent, ingest, enroll, kart-sim | Rust, as today |
| pit-api, and `command-api` as planned in ADR-0003 | Become part of the portal |

- **Next.js, tRPC, Drizzle, Tailwind and shadcn/ui**, in `analytics/web/portal`. The pit wall's daisyUI components are
  converted when its pages move, so there is one design system.
- **better-auth** signs users in through the lab's Keycloak (OIDC, authorization code flow with PKCE) and keeps the
  sessions in our database. Every other sign-in method is off.
- **There is no public API.** tRPC serves the portal's own pages only.

### Two processes from one codebase
- **The web app** serves the pages and the API. It writes to the database and never talks to a kart itself.
- **The worker** is a small process that runs all the time and holds one MQTT connection. It answers sign-ins and
  permission requests from the karts, publishes profiles and guest limits, and records acknowledgments. It is the only
  publisher to the karts and takes over the role ADR-0003 gave to `command-api`.
- They share the database and wake each other with Postgres `LISTEN`/`NOTIFY`. A missed notification must not lose a
  change, so the worker also reads all pending changes when it starts or reconnects.

A separate process keeps the broker connection out of the web server's request handling and restarts, and there is
exactly one publisher.

### Database
- **Same Postgres instance, own schema `portal`, own database user.** That user owns the schema and can only read the
  telemetry tables. Drizzle manages the migrations.
- `ingest` keeps owning the telemetry tables and their migrations.
- **Grafana's user gets no access to `portal`.** Keys, sessions and limits must not show up in a dashboard query.
- **Profile pictures and accident photos are stored in the database**, scaled down on upload, so the existing backup
  covers them. Move them to files if they make the backups too large.

### Permissions
- Keycloak only says who someone is. Roles are in our database, and the server checks them on every request, not only
  in the page.
- **Who sees what** is listed in ADR-0003. In short: everyone signed in sees drives, stats, names and accidents; other
  people's keys and limits, the audit log, roles and devices are for admins.
- **The first admin** is set with a command on the VM, after they have signed in once.
- Deactivating a user ends their portal sessions at once.

### The live view keeps reading MQTT directly
The browser stays connected to the broker over WebSocket, because every relay costs latency. The shared password in the
public `/config.json` goes away:

- When a signed-in user opens the live view, the portal asks `enroll` for a **broker login for this one page**. `enroll`
  already manages the broker's users (ADR-0004).
- The login can only read `live`, `status` and `laps`, and is pinned to its own client ID, so it cannot take over
  another client's connection.
- It is short-lived (5 min). The page renews it while it is open. `enroll` removes expired logins. It keeps them in
  memory only, so after its own restart it removes all of them, and open pages ask for a new one.
- Signing out or being deactivated removes the user's logins, which disconnects them.
- For this, `enroll` gets an internal API for the portal, protected by a shared secret on the compose network. Its
  admin API has no authentication today and only listens on loopback. Approving devices in the portal later uses the
  same API.

### Deployment
- Caddy stays in front on port 8080 as a small proxy: `/mqtt` goes to the broker, everything else to the portal.
- The lab admins create a second Keycloak client and, **once the portal has replaced the pit wall**, remove the
  network restriction from the two pit wall locations on the border Nginx. See
  [deploy/vm/README.md](../../deploy/vm/README.md), section 8.
- The pit wall and `pit-api` keep running until the portal's live view matches them, then both are removed. (Done with
  the release after 0.3.0. The WebSocket path keeps the name `/pit-wall/mqtt`.)
- For development, a Keycloak container with made-up users replaces the lab's.

## Alternatives considered

### A Rust (axum) backend, like pit-api and enroll
- Pros: one server language; the telemetry schema, MQTT and database code exist.
- Cons: most of the team would not work on it; sign-in, forms and types shared with the page are more work.
- Rejected. The parts that protect the kart stay in Rust anyway: kart-agent checks every limit it receives.

### TanStack Start instead of Next.js
- Pros: the pit wall already uses TanStack Router and Vite, so its routes could move over almost unchanged.
- Cons: the team doesn't know it, and it is younger than Next.js.
- Rejected. The pit wall has few routes, and its data handling does not depend on the router.

### Keep the pit wall as a separate app behind the same sign-in
- Rejected in ADR-0003: two web apps to run and secure.

### Relay live data through the portal (Server-Sent Events)
- Pros: no broker logins for browsers; the portal checks every connection itself.
- Cons: every batch passes through one more process, which then also has to handle slow clients.
- Rejected for now. It is the fallback if the short-lived logins turn out to be unreliable.

### Publish to the karts from the web app
- Pros: one process less.
- Cons: the broker connection would share the web server's restarts, and a second instance would mean two publishers.
- Rejected.

## Consequences
- Two server languages. Messages to the karts are generated from `schema/proto` on both sides, so they cannot drift.
- `enroll` becomes necessary for the live view, not only for enrolling devices. If it is down, open pages keep working,
  but new ones get no live data, and logins neither expire nor can be revoked until it is back.
- If Keycloak is down, nobody can sign in newly; existing sessions keep working. Karts are not affected.
- If the portal is down, karts drive as `GUEST` or keep the signed-in driver (ADR-0003). The PIN still works.
- Follow-ups: the name; phone layouts for the most important controls; the full track editor (#249).
