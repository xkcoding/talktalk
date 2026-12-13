# Design: core-daemon-lifecycle (C6)

Sources: `docs/architecture/overview.md` §1 (process facts), §2.14, §8.2, §11.2 (C6 row), §12.1 Q16;
`spikes/s4-sandboxed-codex/REPORT.md` ("Lane host survival", finding 7);
ADR 0001 §4 and R3; `spikes/s3-core-packaging/REPORT.md` §3.4, §3.5, §10.3, §10.5, §10.7;
`launchd.plist(5)` and `launchctl(1)` as shipped with macOS (read locally on this machine, Darwin 25.6);
`docs/agents/LESSONS.md` (S3b candidates). Spec: `specs/daemon-lifecycle/spec.md`.

## Context

- The core is a compiled Bun binary inside the app bundle at `<App>.app/Contents/MacOS/talktalk-core`.
  No Team ID during development (ADR 0001 §4), so `SMAppService` is not usable: it fails to launch
  after every rebuild (S3 §3.4) while a classic plist keeps working (S3b).
- A job started by launchd inherits a minimal environment (no owner PATH, no proxy; ADR 0001 R3).
- Per `launchd.plist(5)`, launchd kills remaining processes of the job's process group when the job
  dies unless `AbandonProcessGroup` is true (RA6, overview §1).
- `KeepAlive` with a `SuccessfulExit` dictionary key restarts the job when the exit status is
  non-zero (value false) and implies `RunAtLoad` (`launchd.plist(5)`).
- New or re-touched plists make macOS post an advisory background-item notification; `kickstart -k`
  and `bootout`/`bootstrap` of an untouched plist do not (S3b §10.3).
- Today `apps/core/src/main.ts` exports only `CORE_VERSION`; the shell is a skeleton.

## Goals / Non-Goals

**Goals:** a core that is always one process, restarts after a crash, never ends lanes by being
stopped, picks up PATH and proxy from explicit settings, and reports its version.
**Non-Goals:** `SMAppService`, Team ID, notarization, login-item UI, anything inside lanes,
the wire protocol, UI.

## Decisions

### D1. Classic LaunchAgent, not SMAppService and not a sidecar
- Chosen: plist in `~/Library/LaunchAgents/<label>.plist`, absolute `Program` inside the app.
- Alternatives: `SMAppService.agent` (breaks after each rebuild without a Team ID, S3 §3.4; switch at
  distribution, ADR 0001 §4); a Tauri sidecar (killed when the shell quits, ADR 0001); one launchd
  job per lane (each new plist posts a notification, S3b §10.3, overview §2.6.1).
- A `LaunchMechanism` port hides the choice so the later switch is one adapter.

### D2. Settings live outside the plist
- PATH and proxy are in `<control dir>/settings.json` (0600), read at start; the plist has no
  `EnvironmentVariables`.
- Alternative: put them in the plist. Rejected: every settings change would rewrite the plist and
  raise a background-item notification (S3b §10.3), and a plist is world-readable by default.
- Trade-off: a settings change reaches only children started afterwards; running lanes keep their
  environment, which is also the safer behaviour.

### D3. Update is stop, then start; `kickstart -k` is the fallback
- A staged update verifies both signatures with codesign before reading versions. Identity-signed
  builds enforce the installed designated requirement. Ad-hoc development builds have no stable
  signer identity (ADR 0001 §4). With an ad-hoc installed build, an ad-hoc signed candidate can
  pass signature verification. This checks integrity only and cannot authenticate a publisher.
  The owner must initiate promotion. Require a newer semantic version and a compatible protocol major.
- Keep the old inode under a non-overwriting rollback link and leave the candidate in place
  until launchctl reports the bundled program running. A failed transition restores the old path.
  Under the mutation lock, redundant rollback and swap links can be recognized by device and
  inode. If the candidate already occupies the live path, revalidate it against the retained
  original and resume the restart. Preserve superseded backup bytes as `.rollback.saved` with
  a numeric suffix on collision. Never follow a leftover symbolic link.
  Only the opt-in harness repeats a byte-identical signed probe to measure restart cycles.
- ADR 0001 §4 names `kickstart -k` as the update step, verified in S3b to serve the new build.
  `launchctl(1)` documents `-k` only as "kill the running instance before restarting" and does not
  name the signal. A kill that does not run the core's shutdown path would leave `once` effects
  `in_flight`, which recovery turns into unknown outcomes (INV-OUTBOX-002). Avoidable unknowns are
  worth one extra step.
- Chosen: `launchctl kill SIGTERM <target>`, wait (bounded) for exit status 0, then
  `launchctl kickstart <target>`; on timeout `kickstart -k` with `forced: true` reported.
- Why `kickstart` after a clean exit is needed: `SuccessfulExit: false` does not restart a status-0
  exit, which is exactly what makes "owner stopped the core" stay stopped.
- In `daemon/plist.rs` and `daemon/ops.rs`, the 15-second `ExitTimeOut` sets the shell poll budget
  to 13 seconds. This leaves five seconds after the eight-second core drain for database and socket
  close, and reserves two seconds before launchd's own SIGKILL. Waiting exactly eight seconds
  risked forcing a healthy shutdown during its final checkpoint.
- Open detail checked by the real-launchd test: that `kill SIGTERM` reaches the core on this macOS.

### D4. `KeepAlive = {SuccessfulExit: false}`
- Accepted recommendation of overview §12.1 Q16, verified on the lane side by S4 (lane host survived
  `kickstart -k` of a LaunchAgent with `AbandonProcessGroup = true`). Alternatives: `true` (the owner's stop would be
  undone), none (a crash stays down until the owner notices, which is the failure P1 forbids).
- A requested stop lasts for the current login session unless the owner explicitly starts the
  service. Bootout during crash backoff leaves the plist installed. At the next login, launchd
  loads the plist again and `RunAtLoad` starts the core. Task 3.2 remains a follow-up for the
  owner's next login under the 2026-12-13 decision.
- Default `ThrottleInterval` (10 s, `launchd.plist(5)`) is kept; it bounds a crash loop. Crash
  relaunch is untested in S3b §10.5, so it has an opt-in real-launchd test (task 3.1).

### D5. `AbandonProcessGroup = true`, lane hosts in their own sessions
- The core's shutdown never signals children. The lane side (detached `setsid`, journals) is C7;
  this change supplies the plist key and proves with a stand-in detached child that the key and the
  shutdown path are enough (INV-DAEMON-004).
- S4 measured both settings against `launchctl kickstart -k`: setsid + Abandon → alive; setsid only →
  alive; Abandon only → alive; neither → killed. Both are used, so either one alone still protects
  lanes if the other regresses.

### D5a. Uninstall stops lane hosts explicitly
- Install and repair take the shared LaunchAgents directory lock and refuse a sibling plist.
  If both plists already exist, each build must still be able to remove its own job. Uninstall,
  staged update and the once-per-version restart take the same lock without the sibling check.
  Updates create no new registration and still require an in-sync plist and the loaded program
  from the current bundle. This keeps a sibling plist from consuming the sole restart attempt.
- S4: `bootout` of the core leaves `setsid` lane hosts running, so uninstall would leave orphaned
  lanes (and sandboxed agents) with no core to reconnect to.
- Chosen: uninstall lists running lanes (lane records in the control directory), asks the owner to
  confirm ending them, boots the job out, then runs `talktalk-core lanes stop-all` (argv in
  `main.ts`, implementation C7's `stopAllLaneHosts`), then removes the plist.
- Alternative: leave lanes running after uninstall. Rejected: unsupervised agents keep running with
  no owner channel. Alternative: stop lanes from inside the core before bootout. Rejected: works only
  while the core is serving; `stop-all` works either way.

### D6. Single instance by exclusive file lock
- `flock(LOCK_EX | LOCK_NB)` on `<control dir>/run/core.lock`, held for the process lifetime; the
  kernel releases it on any death, so no stale lock exists.
- Alternatives: a pid file (stale after a crash, race on start), probing the socket (a race between
  probe and bind, and a manual run beside launchd would pass it), relying on launchd (it guards one
  job per label, not a manual run).
- Lead decision (2026-12-13). The loser exits 0 only if the recorded lock PID matches a top-level
  PID reported by launchctl for this user's release or dev service. A manual holder, missing PID
  or inconclusive lookup gives exit 1. Otherwise a launchd contender would stay down permanently
  after the manual process exits. The lock remains authoritative for admission. The PID only
  determines the loser's exit status. No launchctl output is logged.
- The winner removes a stale socket only after it holds the lock.

### D7. Version handshake compares bundled vs. running core
- `talktalk-core --version` prints one JSON line `{"coreVersion","protocolMajor"}`. The shell reads
  it from the bundled binary, compares it with `welcome` (C5), and may run update once per
  (appVersion, runningCoreVersion), recorded in a shell-owned file next to the settings.
- Alternative: always restart on every shell start. Rejected: it would end approval waits and
  interrupt `once` effects without need.

### D8. Own log rotation
- Ancestors of the private log directory can be aliases such as macOS `/var`. Resolve the
  parent and check the app directory and `launchd.log` themselves without following links.
  Keep the directory owner-only (0700) and output file single-linked and owner-only (0600).
  The control directory and socket retain their independent path restrictions.
- launchd does not rotate `StandardOutPath`. The core writes `core.log` with size rotation and a total
  cap. Before opening that log, a lock loser emits only the typed diagnostic and PID. If the
  next write would exceed the launchd cap, trim the inherited stderr only after confirming
  it is the owner's single-link launchd.log. The winner also trims oversized output at start.
- Alternative: `newsyslog`. Rejected: a system config outside the app (SEC S2).

### D9. Ports and test layers (ADR 0003 §2.4)
- Rust: `LaunchctlPort` (run `/bin/launchctl` by absolute path, output filtered to our label) with an
  in-memory fake; plist rendering and the install/repair state machine are pure and tested with the
  fake; real `launchctl` runs only in the opt-in `TT_REAL_LAUNCHD=1` contract test.
- TypeScript: lock, settings, shutdown and startup ordering are tested with injected Clock, store,
  recovery and transport ports (no wall clock, no sleeps).
- The opt-in test registers a background item with macOS (an orphaned BTM record remains after
  uninstall, S3b §10.6), so it is not part of `check:fast` and is run by the owner on purpose.

## Interfaces consumed

| From | Needs |
|---|---|
| C5 `core-transport` | `hello` / `welcome{coreVersion, protocolVersion}`; typed protocol-major error; `listen(path)` with 0600 mode; command ingress for `settings.update` |
| C1 `core-store-outbox` | `openStore()` with integrity check; `recovery.run(bootId)`; outbox drain API (`stopClaiming()`, `awaitInFlight(bound)`) |
| C3 `credentials` | `redact(text)` filter |
| C4 `shell-foundation` | `core.*` state, banner component, owner-channel bridge; calls `daemon::start()` from the 启动 button |
| C0 `protocol` | `INV-DAEMON-001..005` registered from this spec; owner-channel errors `unavailable` (shutting down) and `invalid_args` (proxy with userinfo); `bootout_timeout` and `label_not_owned` are results of the shell's Rust daemon commands, not protocol codes |

Also consumed: C7 `lane-host-sandbox` — `stopAllLaneHosts(controlDir)` and the `lane-host` / `tt`
entry functions wired into `main.ts` argv.

Provided: Rust `daemon` module (`install_or_repair`, `update`, `start`, `stop`, `uninstall`, `status`,
`detect_path`, `version_check`); core `CoreModule` port, `childEnv(settings)`, `startCore({modules})`.

## Risks / Trade-offs

- [Login-time start unverified, S3b §10.5] → manual login check (task 3.2); if it fails the design
  adds a login-launch step in the shell, not a different mechanism.
- [`kill SIGTERM` does not reach the core as expected] → the update falls back to `kickstart -k`;
  the real test reports which path ran.
- [An app move produces one advisory notification] → expected and rare; the banner says so.
- [Manual holder outlives launchd retries] → launchd throttles contention until the lock is free.
  Contention never changes the startup failure counter of the active process.
- [PATH detection runs the owner's rc files] → bounded, killed on timeout, result is only a proposal.

## Open Questions

Recorded in overview §11.2 (no longer open): C6 owns `apps/core/src/daemon/**` and a stub
`apps/core/src/modules.ts` (empty list) that passes to C16 in batch 1.5; C6's only edit to the
C4-owned `apps/shell/src-tauri/src/main.rs` is the one-line `daemon::register(builder)` call
(declared exception).

1. Per-file and total log caps and the drain bound are set as constants in this change
   (defaults: 5 MB, 25 MB, 8 s) and recorded in the acceptance report; they can change without a
   spec change.
