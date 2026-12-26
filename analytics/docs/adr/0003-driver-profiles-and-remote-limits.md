# ADR-0003: Driver profiles and remote vehicle limits

## Status
Accepted. Signing in, linking keys, attributing drives, engineering mode, nicknames and pictures are built; the messages
for limits are still a draft.

## Date
2026-11-25, rewritten 2026-12-18 (sign-in by RFID key, linking keys, roles, profile contents, online portal), updated
2026-12-22 (temporary guest limit, permission prompts on the headunit, who sees what, portal first), 2026-12-23
(messages for signing in) and 2026-12-26 (what engineering mode means for a drive, and when it ends; where nickname and
picture are shown)

## Context
The pit crew wants to adapt a kart to its driver from the pit lane: lower the speed limit for an inexperienced driver,
and raise it again later. Drivers want their own stats and settings. Two ways to adapt the kart were considered:

- **Remote control:** an admin sets individual parameters, such as the speed limit, on a kart.
- **Driver profiles:** every driver has a profile with their limits. An admin changes the profile, and the kart the
  driver is signed into picks up the new limits.

ADR-0002 already decided that kart-agent owns the active driver and that profiles do not gate driving. It left open
where profiles are created and managed. This ADR closes that, and also settles how drivers sign in, which roles exist,
what a profile contains and where it is managed. The features are tracked in #202 and its sub-issues.

Constraints today:

- **Limits are not enforceable on the kart yet.** `zc_throttle` is not connected to the ecosystem and runs with
  hard-coded limits. Its integration comes later. Speed limit and drive mode are dead UI on the headunit.
- **What the Pi can enforce today** is what the headunit controls itself, for example unlocking engineering mode for a
  signed-in user with the right to it. Today that is the headunit's admin mode, unlocked with a PIN.

## Decision

### Profiles are the mechanism; changes reach the kart live
A driver's profile defines the limits for that driver. Admins change profiles, never individual kart parameters
directly. A profile change reaches the kart the driver is signed into **while driving**, without sign-out and
sign-in. The kart never needs a stop to pick up a change.

- **Gains:** one source of truth per driver; the audit log shows who changed which driver, not just which kart.
- **The one exception is `GUEST`**, which has no profile. Its limit can be changed temporarily, see below.

### A temporary guest limit
Visitors without a lab account all drive as `GUEST`, and their laps are recorded as driven by a guest, without a name.
The guest limit has a default, and it can be raised or lowered for whoever is driving as a guest right now.

- **From two places:** on the headunit, also without a connection, and by an admin in the portal.
- **kart-agent owns the value**, because it has to work offline. The latest change to reach the kart wins.
- **It goes back to the default by itself** when the kart is switched off or the Pi restarts, when a driver signs in,
  and after 10 minutes at standstill. Guests never sign out, so without this the next guest would inherit a raised
  limit.
- **A quick swap of guests within those 10 minutes keeps the limit.** The headunit therefore shows a changed guest
  limit clearly, with a button that resets it.
- **A change from the portal is only for now.** The portal refuses it while the kart is offline, and it expires if it
  is not delivered within seconds, so it can never reach a later guest after a reconnect.
- **The default is 15 km/h.** It is a setting of the kart, since it applies without a connection too. The kart's own
  hard bounds always apply on top.
- Every change is logged on the kart and, once it is connected, recorded in the audit log.

### Signing in with a personal RFID key
- **Everyone has their own RFID key**, a chip or a card (e.g. NTAG215). Its identifier is linked to the person's lab
  account. The kart has an RFID reader (e.g. PN532 NFC module V3), read by kart-agent like the other devices on the Pi
  (ADR-0002).
- **The key is the only way to sign in on the kart.** There is no password, lab account or passkey sign-in on the
  headunit. The lab SSO is used only in the online portal.
- **`GUEST` is the default.** With nobody signed in, or when sign-in fails (kart offline, unknown key), the kart runs
  as `GUEST`: it drives with the most restrictive limit set, and the session is logged without a driver. This keeps
  ADR-0002's "profiles do not gate driving".
- **Sign-in needs the server.** The kart asks analytics for the profile that belongs to the key, and the driver counts
  as signed in only once the profile has arrived. There is no offline sign-in and no cache of other drivers' profiles
  on the kart.
- **Link loss while signed in** keeps the current driver and their current limits. Changes made meanwhile arrive
  after the reconnect, through the retained profile message, and ramp in as usual.
- **Signing in, switching and signing out by hand work only at standstill.** Tapping the signed-in key again, or a
  button on the headunit, signs out. Tapping another key switches the driver.
- **Automatic sign-out to `GUEST`:** when the kart is switched off, when the whole Pi restarts, and after 10 minutes at
  standstill. This way a forgotten sign-out does not count the next person's drive for the wrong driver.
  After a power cut the server may still have the old driver's retained profile, so the kart always boots as `GUEST`
  and ignores it. It answers the retained profile with a sign-out on `kart/{id}/driver`, and the server replaces the
  profile, so the server no longer counts the old driver as signed in on that kart.
- **A driver is signed in on one kart at most.** A sign-in on another kart signs them out of the first one:
  the server publishes a profile without a driver there, and that kart drops to `GUEST` with the limit ramping down.
- **A restart of only the headunit app or kart-agent keeps the driver signed in**, so a crash or an update does not
  change the limits or the attribution in the middle of a drive. kart-agent therefore has to keep the active driver
  across its own restart, but not across a reboot.
- kart-agent owns the active driver (ADR-0002). It stamps sign-in and sign-out into the log and the uplink as timed
  events, so sessions and laps stay attributable.

### Permission prompts on the headunit
Some actions on the headunit need a right that the current driver does not have. The headunit then says so and asks
someone who has the right to tap their key, like the administrator prompt on Windows.

| Action | Who can approve it with a key |
|---|---|
| Change the guest limit | `ADMIN` |
| Unlock engineering mode | `ENGINEER` |

- **A tap approves this one action, once.** It does not sign anyone in, and the current driver stays signed in.
- **While a prompt is open, a tap only answers the prompt.** It never signs in, switches or signs out. The prompt
  closes by itself after a short time.
- **The server decides.** The kart sends the key's identifier and the action, and the server answers yes or no. The
  audit log records who approved what.
- **The PIN is always offered as well** and approves every action. Without a connection it is the only way, so nothing
  on the kart depends on being online. Use of the PIN is logged, but not tied to a person.

### Engineering mode
Engineering mode unlocks the engineer settings on the headunit, and nothing else. (Until 2026-12 the headunit called it
admin mode.)

- **A drive in engineering mode is a normal drive.** The engineer stays signed in as the driver, and their laps and stats
  count.
- **A signed-in `ENGINEER` opens it without a prompt:** the headunit asks once after each sign-in whether to just drive or
  to open engineering mode, and offers it in the settings later.
- **It ends with whoever is driving**, no matter whether a key or the PIN opened it: when a driver signs in, switches or
  signs out, when the driver loses the role, and after 10 minutes at standstill. It also ends with a tap on *Lock* and
  when the headunit restarts.
- **Exception:** a running welcome show (showroom page) counts as activity. The kart stands still for hours at a booth, and
  the show may outlast the engineer's automatic sign-out.

### Linking a key to an account
Everyone links their own keys, without an approval. It works like device enrollment
([ADR-0004](0004-device-access-to-the-broker.md)) and needs the kart to be online:

1. **Tap.** Someone taps an unknown key on the kart. The kart stays in `GUEST`, and the headunit shows a QR code and the
   same code as text. The server generates the code; it works once and expires after 10 minutes.
2. **Confirm.** They open the link on their phone, sign in to the portal with the lab SSO and confirm that the key
   should be linked to their account. The page names the kart that shows the code. An admin can pick another user
   instead.
3. **Done.** The key is linked. The kart stays in `GUEST` and the headunit asks to tap the key again; that tap signs the
   driver in like any other sign-in, at standstill. Confirming never signs anyone in by itself, because someone else
   may be sitting in the kart by then.

This proves that the person has both the key and the account, and needs no second reader.

- **A key belongs to one account at most.** To move it to another account, it has to be unlinked first.
- **An account can have several keys**, for example a chip and a card, each with a name.
- **Cards and phones that send a random identifier on every read cannot be used as a key.**

### Unlinking, lost keys and deactivated users
- Users unlink their own keys in the portal; admins can unlink any key.
- Unlinking a key that is signed in puts the kart back to `GUEST` while driving, and the limit ramps down.
- Past sessions, laps and stats stay with the driver. They are stored per user, not per key.
- **Admins can deactivate a user in the portal.** None of the user's keys work from then on. This is needed because
  disabling the lab account alone does not stop a key: the kart's sign-in asks our database, not Keycloak.
  If the user is signed in at that moment, deactivating works like unlinking: the kart goes back to `GUEST` while
  driving, and the limit ramps down.
- Linking, unlinking and deactivating are audited like profile changes.

### Roles
Every lab account becomes a `DRIVER` automatically at its first sign-in to the portal. Its maximum speed starts at the
`GUEST` limit until an admin raises it, so nobody gains speed just by linking a key. Admins assign the other roles. A
user can have more than one role.

| Role | On the kart | In the online portal |
|---|---|---|
| `GUEST` | Default without sign-in; the guest limit | — |
| `DRIVER` | Drives with the limits and settings of their profile | Own stats, own nickname and picture, own keys |
| `ENGINEER` | Can use engineering mode and unlock it for others | Logs accidents |
| `ADMIN` | Approves changes to the guest limit; nothing else | Changes the admin-only profile values, the temporary guest limit and roles, links and unlinks any key, deactivates users, approves devices, edits race tracks, logs accidents |

- **`DRIVER` and `ENGINEER` together:** the user chooses at sign-in whether to drive normally or switch to engineering
  mode, see *Engineering mode*.
- **The PIN keeps working for now, online and offline.** It unlocks engineering mode without a sign-in, for example when
  the kart has no connection to analytics or an engineer has no key at hand.

### Who sees what in the portal
The portal is open within the team. Nothing is visible without signing in.

| Visible to | What |
|---|---|
| Everyone signed in | Live view, sessions and laps, leaderboards, accidents and who caused them, every driver's real name, nickname, picture and stats |
| The driver and admins | The driver's keys and speed limit |
| Admins | Audit log, roles, devices |

**When someone leaves the lab**, an admin deactivates their account. Their laps, stats and accidents stay under their
name.

### What a profile contains
| Value | Changed by | Stored |
|---|---|---|
| Maximum allowed speed, or no limit | Admin | Online |
| Real name | Taken from the lab account | Online |
| Nickname | The driver | Online |
| Profile picture; without one, the initials from the lab account on a random colour | The driver | Online |
| Last used system settings: drive page style, drive mode, lighting | Remembered automatically | Only on the headunit |

- **The real name is shown everywhere**, on the kart as well. The nickname is only on the driver's own page.
- **The picture is shown wherever the portal names a driver, and on the kart.** The server draws uploaded pictures anew
  in two sizes and keeps nothing else of the file, such as where a photo was taken. The kart gets 128 x 128 pixels and
  at most 6 KiB: kart-agent drops its connection on messages above 10 KiB, and since the profile is retained, a bigger
  one would keep the kart offline.
- **The headunit shows the maximum speed as a traffic sign:** a speed limit sign, or the "no limit" sign. "No limit"
  only means that the profile sets none. The kart's own hard bounds always apply.
- **System settings are restored at the next sign-in on the same kart.** They never leave the headunit. The first
  version of ADR-0002 had them in the profile as an opaque `ui` object; it is updated to match.
- **Drive mode is the driver's choice**, not a limit set by an admin.

**Personal stats** are kept per driver and gokart: distance, top and average speed, fastest lap per track, energy used,
peak power, driving time and number of drives. They come from the sessions and laps attributed to the driver. Accidents
belong to the stats too, but engineers and admins enter them by hand in the portal, on a 2D map of the vehicle. The
accident log is there for fun: kart, date, driver or guest, description, photos and marked spots. It does not track
repairs.

### Limits ramp in both directions
While the kart is moving, the effective limit never jumps:

- **Lowering** ramps the limit down from its current value, so the kart does not brake hard on its own.
- **Raising** ramps the limit up, so the driver can get used to the extra power and the kart does not suddenly become
  hard to control.
- **On sign-in** the profile's limits apply at once. The kart stands still then.
- Ramp rates (km/h per second, per direction) are configuration with safe defaults. The values are to be decided
  with the `zc_throttle` integration. Lowering may ramp faster than raising.
- Which component runs the ramp (`zc_throttle` itself or kart-agent) is open and decided with the `zc_throttle`
  integration. Wherever it runs, the kart enforces its own hard bounds and never trusts the server alone.

### One online portal, which includes the live view
- **Profiles, stats and admin functions live in one online portal** (#251, name not decided yet). It is also the
  management interface that [ADR-0004](0004-device-access-to-the-broker.md) plans for approving device enrollments.
- **The live view is part of the portal**, so it sits behind the lab SSO as well.
- **Grafana stays a separate site.** It already uses the lab SSO.

### Where users, profiles and rights live
- **Our own database in analytics** (the existing Postgres/TimescaleDB instance, own schema) holds users, their RFID
  keys, profiles and roles. Authorization decisions are made from this database, not from an identity provider.
- **Keycloak does SSO for the web services** (the portal and Grafana). It only answers *who* someone is and
  provides the real name. Users are linked to their Keycloak identity; roles are never maintained in Keycloak.
- **Development** uses a local Keycloak with made-up users. No real names, contact data or key identifiers go into the
  repository.
- The portal is the only writer of profiles, and its worker process is the only publisher to the kart
  ([ADR-0005](0005-portal.md); earlier versions called this `command-api`). Every change is audited (who,
  which driver, old/new values, when), as planned for parameter writes.

### MQTT
| Topic | Direction | QoS | Content |
|---|---|---|---|
| `kart/{id}/driver` | kart → cloud | 1 | sign-in request with the key's identifier, sign-out with its time and reason, request to approve an action with a key; later also changes of the guest limit |
| `kart/{id}/driver/result` | cloud → kart | 1 | answer to a sign-in that fails (unknown key with its link code, or deactivated user), that a key was linked, and whether a key may approve an action |
| `kart/{id}/cmd` | cloud → kart | 1, expires | planned: temporary guest limit set in the portal |
| `kart/{id}/profile` | cloud → kart | 1, retained | the signed-in driver's effective profile (roles, name and a small picture, later limits); without a driver when that sign-in has ended |

The kart acknowledges each applied profile and guest limit on `kart/{id}/cmd/ack`. The portal reports a change as
applied only after the ack. Only its worker may publish to `profile`, `driver/result` and `cmd`. The messages are
defined in `commands.proto` (second reviewer required).

**Messages state what is true, so any of them may be lost or repeated.** The link drops often, and either side can
restart at any time. Counting on every message to arrive exactly once would leave a driver signed in on one side only.

- The kart gives every sign-in its own ID, and all messages about it carry that ID. A repeated or late message is
  recognised by it.
- An approval is only for the prompt that is open right now, so nothing about it is repeated. If a message is lost, the
  headunit says that there was no answer, and the key can be tapped again.
- The kart acknowledges a profile with the time the sign-in became active. The drive starts at that time.
- **The kart has the last word on whether a sign-in is active.** Whenever it receives a profile for a sign-in that is
  not active, it answers with a sign-out, with the real time and reason if it still knows them. This covers a sign-out
  without a connection, a lost message and a reboot with one rule.
- The worker publishes the profiles of all open sign-ins again when it starts or reconnects. Together with the rule
  above, both sides agree again without any special handling.
- **Switching drivers takes effect when the new profile arrives**, not at the tap. If it never arrives, the old driver
  stays signed in. The first kart of a driver who signs in on a second one is released once the second one has
  acknowledged.
- After a power cut nobody knows when the driver left. The drive then ends at the last sign of life the kart sent.

### Phases
1. **The portal** ([ADR-0005](0005-portal.md)): lab SSO, users and roles, live view. Linking keys
   needs it, so it comes first.
2. **On the kart:** RFID sign-in and linking, attribution of sessions and laps, live profile delivery, the temporary
   guest limit, and what the Pi can enforce itself (engineering mode for `ENGINEER`). Limits are delivered, shown on the
   headunit and logged, but **not applied** to the drivetrain.
3. **With the `zc_throttle` integration:** limits are applied, with the ramp and the kart's own hard bounds.

## Alternatives considered

### Remote control of individual parameters only
- Pros: simplest command path; no sign-in on the kart.
- Cons: limits follow the kart, not the driver. After a driver swap someone has to remember to reset them; the
  audit log cannot say which driver a limit was meant for.
- Rejected as the main mechanism. It exists only for `GUEST`, as the temporary guest limit (see above).

### Lab account or passkey sign-in on the headunit
- Pros: no reader and no keys to hand out; proves who someone is better than a key identifier.
- Cons: typing a password on a small touchscreen, or a passkey flow, at every driver swap.
- Rejected. The lab account is used in the portal, where the key is linked to it.

### Engineering mode without the PIN
- Pros: one way in, always tied to a person.
- Cons: sign-in needs the server, so nobody could reach engineering mode on a kart without a connection.
- Rejected for now. The PIN keeps working.

### Only admins link keys
- Pros: an admin checks every key that is handed out.
- Cons: an admin has to be there for every new driver and every replacement key.
- Rejected. A new account only gets the `GUEST` limit, so linking a key to it gives nobody more than they already had.
  For an account with a raised limit, approving links would not help: its owner can copy their own key just by reading
  it (see Consequences).

### Keys with real cryptography (e.g. NTAG 424 DNA)
- Pros: the key cannot be copied by reading it.
- Cons: secrets to manage for every key; cheap standard tags could not be used.
- Not for now. Can be added later if copied keys become a problem.

### System settings in the online profile
- Pros: they follow the driver to every kart.
- Cons: preferences have to be synced and published to the kart along with the limits.
- Rejected. Each headunit remembers them itself.

### Apply profile changes only at the next sign-in
- Pros: no ramp needed while driving.
- Cons: the pit cannot slow down a driver who is struggling right now.
- Rejected.

### Step changes instead of ramps
- Rejected: a sudden drop brakes the kart unexpectedly, a sudden rise can make it hard to control.

### Offline sign-in from a profile cache on the kart
- Pros: sign-in works without LTE.
- Cons: profile changes and revoked rights could be ignored until the next sync; every driver's profile sits on
  every kart.
- Rejected. Without the server the kart drives as `GUEST` instead.

### Roles and rights in Keycloak
- Rejected: our own database keeps the rights model under our control and close to the data it protects.

## Consequences
- Driver attribution and engineering mode by role become possible before any drivetrain integration.
- Until `zc_throttle` is integrated, limits shown on the headunit are informational. The UI must make that clear and
  must not suggest that the kart enforces them.
- A kart without LTE at the start of a session always drives as `GUEST`, with the guest limit.
- **An RFID key is weak proof of identity, and we accept that for now, also for `ENGINEER`.** Only its identifier is
  checked, so anyone who can read the key can copy it, and a lost key works until it is unlinked. Engineering mode is
  already reachable with one PIN shared by everyone who knows it, so a copied key adds little risk there.
- **A copied admin key can raise the guest limit.** Accepted for the same reason: the shared PIN allows the same, and an
  approval by key at least shows in the audit log whose key it was.
- **A raised limit passes to anyone holding a key of that account**, whether a second linked key or a copy. Their
  drives are attributed to the key's owner, who is responsible for them. If this becomes a problem, keys with real
  cryptography (see above) are the upgrade path.
- **Use of the PIN is not tied to a person**, also not while the kart is online.
- A link code confirmed by the wrong person gives someone else's key their rights. The confirmation page has to say
  clearly which kart the key was tapped on.
- A restart of the Pi while driving signs the driver out: the rest of the drive counts as `GUEST`, with the `GUEST`
  limit.
- A driver's system settings do not follow them to another kart.
- The kart needs new hardware, the RFID reader.
- `commands.proto` gets its first messages; the broker ACLs get the `driver`, `driver/result` and
  `profile` topics.
- Follow-ups:
  - whether the PIN should be limited or removed once RFID sign-in has proven itself
  - the online portal's name (#251)
  - whether the guest limit may be changed on the headunit while the kart is moving; until decided, only at standstill
  - ramp rates, and where the ramp runs (with the `zc_throttle` integration)
