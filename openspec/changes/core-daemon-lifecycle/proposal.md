# Proposal: core-daemon-lifecycle (C6)

**Stage:** 05 (acceptance criteria). Slice 1, batch 1.3. Depends on C5 `core-transport` and C7 `lane-host-sandbox`.

## Why

The core must outlive the shell, keep serving lanes while the shell is closed or rebuilt, and come
back by itself after a crash. Vision P6 (lean core) and ADR 0001 §4 fix the mechanism: a classic
per-user LaunchAgent, because without a Team ID an `SMAppService` agent stops launching after every
rebuild (spike S3) while a plist with an absolute `Program` keeps launching (spike S3b). The
mechanism has sharp edges that spikes showed and that nobody owns yet: a plist rewrite posts a
macOS "can run in the background" notification, a LaunchAgent inherits neither PATH nor proxy, and
`launchd` kills the job's process group on exit unless told not to, which would end every lane.

Serves `docs/product/vision.md`: P1 (no polling: the core keeps working without the owner watching),
P5 (honest durability across restarts), P6 (lean core), D-010 (macOS arm64), D-013 (stack); use cases
U1 and U2 (lanes and pending decisions survive core restarts) and U5 (a core that is down at a
schedule time is reported, not silent).

## Current workflow and baseline

Today the "daemon" is the owner's own session: a Claude Code coordinator in a herdr pane schedules
its own status wakeups (637 in 60 days, `B:statusPolls.scheduledStatusCommands`) and the owner asks
for progress by hand (55, `B:statusPolls.manualPolls`). Nothing supervises lanes when that session
ends. The weekly digest has 3 silent failures, one of them a cycle that never ran because the
scheduler was not running (`B:digest.silentFailuresIncludingMissedCycles`, 2026-11-06). The
evidence for the mechanism is `spikes/s3-core-packaging/REPORT.md` §3.4, §3.5, §10.

## What changes

- A **LaunchAgent installer** in the shell's Rust host: renders the plist, writes it only when its
  bytes change, loads it with `launchctl bootstrap`, repairs it when the app moved, updates the core
  with a graceful stop and start (`launchctl kickstart -k` as fallback), and uninstalls it. Uninstall
  stops lane hosts explicitly (owner-confirmed) via `talktalk-core lanes stop-all`, because `setsid`
  lane hosts survive `bootout` of the core (spike S4).
- The plist content is fixed by this change: `Program` = the core binary inside the app bundle,
  `ProcessType = Standard`, `KeepAlive = {SuccessfulExit: false}`, `AbandonProcessGroup = true`,
  `RunAtLoad`, log paths under `~/Library/Logs/<app>/`.
- **Core settings** (PATH, proxy) stored in a file in the control directory, read at start, validated,
  and the only source of the environment the core hands to children. They are deliberately not in
  the plist, so changing them never rewrites the plist.
- **Single instance** per control directory, **graceful shutdown**, and **startup sequencing**
  (`main.ts`: open store, run recovery, register modules, serve).
- A **version handshake** between shell and core after an app update, with a bounded automatic
  restart and a banner when versions stay mismatched.
- **Bounded, redacted logs.**

## Capabilities

### New Capabilities
- `daemon-lifecycle`: install, repair, update, and uninstall of the core LaunchAgent; the plist
  contract; core settings (PATH, proxy); single instance; graceful stop; version handshake; logs.

### Modified Capabilities
- None. (`protocol` and `core-transport` own the wire handshake; this change only uses it.)

## Scope and explicit non-goals

In scope: everything above, for a development or personal install without a Team ID.

Non-goals:
- `SMAppService` registration and Team ID signing (ADR 0001 §4: at distribution, with the Kiln
  rename after the MVP). The installer is written behind a `LaunchMechanism` port so that switch
  does not rewrite callers.
- Login Items UI in System Settings; the BTM record that remains after uninstall (documented, not
  removed; `sfltool resetbtm` affects every app).
- Keychain, code signing and the bundle layout (spike S3 and the packaging scripts own them).
- The lane host, sandbox and `tt` (C7), the owner socket and wire protocol (C5), the banner UI and
  its 启动 button (C4, which calls this change's start function).
- Running while the Mac sleeps (a LaunchAgent does not run then; scheduling after wake is C18).

## Guardrails and human review points

- Installing, repairing, updating and uninstalling the LaunchAgent are owner-initiated actions
  (a button or the first launch of the app) except one automatic action: restart after an app
  update when the on-disk core is newer than the running core, at most once per version pair.
  Authorization scope of that automatic action: the core binary shipped inside the running app
  bundle, restarted through the core's own label. Anything else (a core that is newer than the
  app, a label that is not ours, a failed restart) goes to the owner as a banner.
- The installer never touches a label that is not `<bundle-id>.core` or `<bundle-id>.dev.core`
  (reused orphan labels from spikes are rejected, S3b §10.6).
- BTM and `launchctl` output is filtered to our label before it is logged (LESSONS candidate,
  S3b).

## Success criteria

Measured by the scenarios and metrics in `specs/daemon-lifecycle/spec.md`. In short: zero plist
writes on update and restart; one running core per control directory; lanes survive a core stop and
restart; a crashed core is running again without owner action; PATH and proxy reach children only
from validated settings.

## Security considerations

- The settings file is mode 0600 in the control directory, which lanes cannot read (overview §2.6.2).
- Proxy URLs carrying credentials are rejected (SEC S1, AG N2): credentials live in the Keychain.
- The plist carries no secrets and no owner token.
- Logs are redacted by the C3 filter and never contain the owner token (INV-CRED-001).
- The installer writes only inside `~/Library/LaunchAgents/<our label>.plist`, `~/Library/Logs/<app>/`
  and the control directory (SEC S2).

## Risks and dependencies

- R-A4: login-time start and PATH/proxy behaviour under launchd are untested (ADR 0001 R3,
  S3b §10.5). This change turns them into opt-in real-launchd tests and a manual login check; the
  first run of those tests may force changes to the design.
- R-A5: lane survival across a core restart was verified by spike S4
  (`spikes/s4-sandboxed-codex/REPORT.md` "Lane host survival"): with `AbandonProcessGroup = true`
  and `setsid` lane hosts, the lane host and its sandboxed agent survived `launchctl kickstart -k`
  (core 69331→69927) and reconnected; both settings are used. This closes overview §12.1 Q16:
  `KeepAlive = {SuccessfulExit: false}` + `AbandonProcessGroup = true` stays the plist contract.
- A rewritten or touched plist triggers a macOS advisory notification; the update path is built to
  avoid it, but a changed core path (app moved) legitimately produces one.
- Owned paths (overview §11.2): `apps/shell/src-tauri/src/daemon/**`, `apps/core/src/main.ts`,
  `apps/core/src/daemon/**`, and a stub `apps/core/src/modules.ts` that C16 takes over in batch 1.5
  (declared hand-over). Declared exception: one `daemon::register(builder)` line in
  `apps/shell/src-tauri/src/main.rs`, which C4 owns.
- Depends on: C5 (owner socket, `hello`/`welcome`) and C7 `lane-host-sandbox` (batch 1.2:
  `stopAllLaneHosts` for uninstall and the `lane-host` / `tt` entry functions `main.ts` dispatches).
