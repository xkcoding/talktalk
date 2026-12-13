# Spec Delta: daemon-lifecycle

## Purpose

Defines how the headless core is installed, started, kept running, updated and stopped as a per-user
LaunchAgent, which settings it owns, and what the shell may do to it, so that the core outlives the
shell and every restart is explicit, bounded and honest.

Invariants: INV-DAEMON-001..005 are added by this change (C0 registers them from here).
Referenced: INV-DISPATCH-007 (C7), INV-TRANSPORT-001 (C5), INV-PROTOCOL-004 (C5), INV-CRED-001 (C3),
INV-OUTBOX-002 (C1), INV-ADAPTER-003 (C8).

## ADDED Requirements

### Requirement: LaunchAgent plist contract
The installer SHALL render the core's plist with exactly these keys: `Label` (`<bundle-id>.core`, dev builds `<bundle-id>.dev.core`), `Program` (absolute path of the core binary inside the running app bundle), `ProgramArguments` (`[Program, "serve"]`), `RunAtLoad` true, `ProcessType` `Standard`, `KeepAlive` `{SuccessfulExit: false}`, `AbandonProcessGroup` true, `ExitTimeOut`, and stdout/stderr paths under `~/Library/Logs/<app>/`. It SHALL NOT set `EnvironmentVariables`.

#### Scenario: Rendered plist matches the contract
- **WHEN** the plist is rendered for label `dev.talktalk.dev.core` and an app at a given path
- **THEN** the parsed plist has exactly the keys above, `Program` equals `<app>/Contents/MacOS/talktalk-core`, `ProcessType` is `Standard`, `KeepAlive` is the dictionary `{SuccessfulExit: false}` and `AbandonProcessGroup` is true
- **AND** it contains no `EnvironmentVariables` key and no secret or owner token

#### Scenario: Rendering is deterministic
- **WHEN** the plist is rendered twice from identical inputs
- **THEN** the two byte strings are identical, so a byte comparison can tell "changed" from "unchanged"

#### Scenario: Process type is never Background
- **WHEN** any code path builds a plist
- **THEN** `ProcessType` is `Standard` (spike S3 §3.5: `Background` runs the core 2 to 4 times slower)

### Requirement: Plist is written only when its bytes change
The installer SHALL write the plist file only when the rendered bytes differ from the installed file. It SHALL write atomically (temporary file, then rename) and SHALL NOT touch the file otherwise (INV-DAEMON-001). Start, restart, update and kickstart paths SHALL NOT write the plist.

#### Scenario: Unchanged plist is left alone
- **WHEN** install-or-repair runs and the rendered bytes equal the installed file and any loaded job points to the same program
- **THEN** the file's inode and modification time are unchanged and no `bootout` is issued

#### Scenario: Update and restart never write the plist
- **WHEN** the core is updated, restarted, or started 20 times in a row with an unchanged app path
- **THEN** the plist write count recorded by the test double and the file's mtime are unchanged

#### Scenario: Changed plist is replaced atomically
- **WHEN** the rendered bytes differ (for example the app moved)
- **THEN** the new file appears under the final name only after it is fully written, the old job is booted out and the job is loaded again from the new file

### Requirement: Install and repair
Install-or-repair SHALL leave the system in this state: plist in sync, job loaded in `gui/<uid>`, core serving. It SHALL write the plist if missing or different, `bootstrap` it if not loaded, and, after a `bootout`, wait until `launchctl print` no longer finds the job (bounded) before `bootstrap`. It SHALL refuse a label that is not this app's own.

#### Scenario: Fresh install
- **WHEN** no plist exists and the owner starts the app for the first time
- **THEN** the plist is written, the job is bootstrapped, `RunAtLoad` starts the core and the shell's `welcome` arrives

#### Scenario: Plist in sync but job not loaded
- **WHEN** the plist is in sync and `launchctl print` does not find the job
- **THEN** only `bootstrap` runs, with no plist write

#### Scenario: Job loaded and plist in sync
- **WHEN** install-or-repair runs in that state and the loaded program matches
- **THEN** no launchctl mutation and no file write happens

#### Scenario: Loaded program is stale
- **WHEN** the installed plist is correct but the loaded job points to an old program
- **THEN** the shell offers repair and on owner confirmation reloads the job without rewriting the plist

#### Scenario: App moved
- **WHEN** the running app's core path differs from `Program` in the installed plist and the owner accepts the repair prompt
- **THEN** the plist is re-pointed once (bytes change), the job is booted out, awaited gone, and bootstrapped, and the state is in sync afterwards

#### Scenario: Bootout does not finish
- **WHEN** the job still exists after the bounded wait following `bootout`
- **THEN** no `bootstrap` is attempted, the result is a typed error `bootout_timeout` with the filtered `launchctl print` excerpt, and the shell shows a banner with a retry action

#### Scenario: Foreign label refused
- **WHEN** install-or-repair is asked to act on a label other than this app's `.core` or `.dev.core` label
- **THEN** it refuses with `label_not_owned` and changes nothing

### Requirement: Update replaces the binary and restarts gracefully
Update SHALL replace the core binary atomically, then stop the running core with a graceful signal, wait for it to exit within the drain bound and start it with `launchctl kickstart`. If the core does not exit within the bound, update SHALL fall back to `launchctl kickstart -k`. Update SHALL NOT write the plist.

#### Scenario: Both builds already installed
- **WHEN** a sibling plist exists and the current job's plist and program match the running bundle
- **THEN** the shell allows a verified staged update or the bounded automatic restart under the shared lock without changing either plist

#### Scenario: Stage validation
- **WHEN** the owner chooses a staged update
- **THEN** the shell verifies the code signature before executing the candidate and requires a newer semantic version with the same protocol major. Failure leaves the service and files untouched.

#### Scenario: Interrupted promotion
- **WHEN** a staged update resumes after interruption with a rollback or swap link left behind
- **THEN** the shell revalidates the transition, cleans redundant links or resumes the restart with rollback available, preserves unrelated backup data and refuses unsafe paths

#### Scenario: Staged restart fails
- **WHEN** signaling, restart or confirmation of the running program fails after promotion
- **THEN** the shell restores the old file, retains the candidate for diagnosis, attempts to restart a previously running service observed stopped, and reports failure

#### Scenario: Graceful update
- **WHEN** a new core binary is in place and the running core exits on SIGTERM within the bound
- **THEN** the job is started again from the new binary, `welcome` reports the new `coreVersion`, and the plist is untouched

#### Scenario: Core ignores the signal
- **WHEN** the running core is still alive when the drain bound ends
- **THEN** `kickstart -k` is used and the result records `forced: true` so the shell can tell the owner

#### Scenario: Update while lanes run
- **WHEN** three lanes are running and the core is updated
- **THEN** all three lane host processes are still running afterwards (INV-DAEMON-004)

### Requirement: Uninstall
Uninstall SHALL list running lanes and, if any, require the owner's confirmation to end them; then `bootout` the job, wait until it is gone, stop every lane host explicitly with `talktalk-core lanes stop-all` (C7's `stopAllLaneHosts`, because `setsid` lane hosts survive `bootout`, S4), and remove the plist file. It SHALL leave the control directory, logs and settings in place, and SHALL tell the owner that macOS keeps a background-item record.

#### Scenario: Uninstall
- **WHEN** the owner chooses uninstall
- **THEN** the job is gone from `launchctl print`, the plist file is removed, the control directory is intact, and the result carries a note about the remaining background-item record

#### Scenario: Uninstall with a sibling plist
- **WHEN** both builds are installed and the owner uninstalls one
- **THEN** the shared lock still serializes the operation and the sibling plist neither blocks removal nor gets removed

#### Scenario: Uninstall with running lanes
- **WHEN** the owner chooses uninstall while two lanes are running
- **THEN** the owner is asked to confirm ending both lanes; after confirmation the job is booted out, `lanes stop-all` reports both lane ids stopped, no lane host or agent process remains, and the plist is removed
- **AND** if the owner declines, nothing is booted out, stopped or removed

#### Scenario: Incomplete lane cleanup
- **WHEN** stop-all exits with a structured incomplete report
- **THEN** the shell shows each surviving lane ID and its PIDs and keeps the plist for a manual retry

#### Scenario: Uninstall when nothing is installed
- **WHEN** uninstall runs and neither the plist nor the job exists
- **THEN** it succeeds without error and changes nothing

### Requirement: Crash restart and clean stop
A core that exits with a non-zero status or by signal SHALL be started again by launchd without owner action. A core that exits with status 0 (a requested stop) SHALL NOT be restarted. The shell SHALL show `core.disconnected` with a start action while the core is down and SHALL report the last exit status.

#### Scenario: Crash is repaired
- **WHEN** the core process is killed with SIGKILL while launchd manages it
- **THEN** launchd starts it again, the shell reconnects with a fresh snapshot, and no owner action was needed

#### Scenario: Requested stop stays stopped
- **WHEN** the owner stops the core through the app (SIGTERM, graceful exit with status 0)
- **THEN** launchd does not restart it, the shell shows `core.disconnected` with 启动, and pressing 启动 starts it with `launchctl kickstart`

#### Scenario: Stop during crash backoff
- **WHEN** the owner stops a loaded job while launchd is waiting to spawn the core
- **THEN** the shell boots the job out, waits for absence and leaves the plist intact. Explicit start bootstraps it again.

#### Scenario: Status report
- **WHEN** the shell asks for daemon status
- **THEN** it receives `installed`, `loaded`, `running`, `pid`, `lastExitStatus`, `runs`, `programPath` and `plistInSync`, parsed from output filtered to this app's label

### Requirement: Stopping the core does not stop lanes
The plist SHALL set `AbandonProcessGroup` true, and the core's shutdown path SHALL NOT signal, wait for, or close any lane host or agent process (INV-DAEMON-004). A restart of the core SHALL leave lane host processes running; reconnecting to them belongs to C7 and C11.

#### Scenario: Detached children survive stop, update and crash
- **WHEN** a core run under launchd has started a detached child in its own session, and the core is then stopped gracefully, updated, or killed with SIGKILL
- **THEN** the child is still running in each case (real-launchd contract test)

#### Scenario: Shutdown touches only core resources
- **WHEN** the core receives SIGTERM with lane host processes registered
- **THEN** the shutdown sequence sends no signal to any process other than its own tasks

### Requirement: Single instance per control directory
A second `serve` for the same control directory SHALL exit before it opens the database, creates the socket or deletes any file, and SHALL log which instance is running (INV-DAEMON-002). It SHALL exit 0 only for a confirmed launchd holder and non-zero otherwise. The exclusive lock SHALL be held by the process, so a crashed instance leaves no stale lock.

#### Scenario: Two cores started together
- **WHEN** two `serve` processes start at the same moment on one control directory
- **THEN** exactly one keeps running and the other exits without having touched the database or the socket path

#### Scenario: Manual run beside the agent
- **WHEN** the owner runs `talktalk-core serve` while the LaunchAgent core is running
- **THEN** the manual process exits 0 with a message naming the running pid, and the running core is unaffected

#### Scenario: Agent loses the lock to a manual process
- **WHEN** the lock holder is manual or cannot be matched to an app-owned launchd PID
- **THEN** the contender exits non-zero so launchd can retry after the lock is released. Contention does not increment the startup failure counter.

#### Scenario: Crashed instance
- **WHEN** a core was killed with SIGKILL and left a socket file behind
- **THEN** the next `serve` takes the lock, removes the stale socket, and serves

### Requirement: Graceful shutdown
On SIGTERM or SIGINT the core SHALL reject new commands with protocol error `unavailable` (retryable; message "shutting down"), stop claiming outbox rows, wait for in-flight effects up to the drain bound, close the socket, checkpoint and close the database, and exit with status 0. Effects still in flight at the bound SHALL be left for recovery to resolve by their class (INV-OUTBOX-002).

#### Scenario: Stop during startup
- **WHEN** SIGTERM or SIGINT arrives during startup or draining fails after a requested stop
- **THEN** the core closes acquired resources where possible and exits 0 without requesting crash recovery

#### Scenario: Startup completes after a stop request
- **WHEN** a startup stop timer is pending and the worker hands off to graceful shutdown
- **THEN** the core cancels the startup timer before draining so it cannot exit before checkpoint and close

#### Scenario: Drain completes
- **WHEN** SIGTERM arrives with one idempotent effect in flight that finishes within the bound
- **THEN** the effect result is committed, the process exits 0, and no row remains `in_flight`

#### Scenario: Drain bound reached
- **WHEN** a `once` effect is still in flight at the bound
- **THEN** the process exits 0, the row stays `in_flight`, and recovery on the next start marks it unknown and never re-executes it

#### Scenario: Command during shutdown
- **WHEN** an owner command arrives after SIGTERM
- **THEN** it receives `unavailable` and no state changes

### Requirement: Core settings own PATH and proxy
The core SHALL keep PATH and proxy in a settings file (mode 0600, in the control directory), read at start. The environment the core hands to any child SHALL be built only from validated settings, never inherited from launchd or the shell (INV-DAEMON-003, with INV-ADAPTER-003). Settings changes SHALL apply to children started afterwards, not to running lanes.

#### Scenario: Child environment comes from settings
- **WHEN** the core started by launchd (minimal inherited PATH) spawns a child with settings PATH `[/opt/homebrew/bin, /usr/bin]`
- **THEN** the child's `PATH` is exactly `/opt/homebrew/bin:/usr/bin` and the inherited value is absent

#### Scenario: A saved directory disappears
- **WHEN** a directory disappears after a successful update
- **THEN** the core logs the skipped entry, serves owner commands and excludes it from new child environments
- **AND** if none remain it uses the safe default `/usr/bin:/bin`. Replaying a receipt must preserve a manual file repair.

#### Scenario: Invalid PATH entry
- **WHEN** a settings update lists a relative entry, an entry with `..`, a non-directory, or a world-writable directory
- **THEN** the update is rejected with a typed error naming the entry and the file is unchanged

#### Scenario: Proxy carries credentials
- **WHEN** a settings update sets a proxy URL with user information such as `http://user:pass@host:8080`
- **THEN** it is rejected with protocol error `invalid_args` naming field `proxy` (proxy URLs without userinfo, C0 D13), the value is not stored or logged, and the message points to the Keychain

#### Scenario: Proxy variables
- **WHEN** a valid proxy and no-proxy list are set
- **THEN** children receive `HTTP_PROXY`, `HTTPS_PROXY`, `http_proxy`, `https_proxy`, `NO_PROXY` and `no_proxy` with those values, and none when unset

#### Scenario: Running lane keeps its environment
- **WHEN** settings change while a lane runs
- **THEN** the lane's environment is unchanged and the next lane uses the new settings

### Requirement: PATH detection is proposed, never applied silently
The shell host SHALL be able to propose a PATH from the owner's login shell (bounded run, killed on timeout) and SHALL apply it only after the owner confirms the exact list.

#### Scenario: Detect from the login shell
- **WHEN** the owner asks to detect tools
- **THEN** the host returns candidate directories that exist and are not world-writable, with the tools found in each (`git`, `gh`, `codex`, `bun`, `openspec`), and changes no setting

#### Scenario: Hanging shell startup
- **WHEN** the login shell does not finish within the bound
- **THEN** it is killed, the result is `detect_timeout`, and the owner can enter the list by hand

### Requirement: Startup sequence and readiness
`serve` SHALL run in this order: acquire the instance lock, load and validate settings, open the store and check its integrity, run `recovery.run` with a boot id, register modules, open the owner socket. The socket SHALL accept connections only after recovery has finished.

#### Scenario: Normal start
- **WHEN** `serve` starts on a healthy control directory
- **THEN** the steps run in the stated order and the first `welcome` is sent after `recovery.run` completed

#### Scenario: Corrupt database
- **WHEN** the integrity check fails
- **THEN** the first attempt exits non-zero with `store_integrity_failed`, opens no socket, and the shell banner shows the reason

#### Scenario: Empty module list
- **WHEN** no module is registered (before the slice-exit change registers them)
- **THEN** the core still serves `hello`, `welcome` and the version handshake

### Requirement: Bounded startup retries
A startup failure SHALL log its typed reason and store only the code and consecutive count beside the log. The first two identical failures SHALL exit non-zero. On the third, the core SHALL exit 0 to stop the automatic launchd loop. If the counter cannot be safely persisted, it SHALL stop automatic retries immediately.

#### Scenario: Repeated failure
- **WHEN** three successive attempts fail for the same reason
- **THEN** the main window shows the reason and offers manual start, even if the control directory could not be opened
- **AND** a different failure resets the count to one and readiness clears the record

### Requirement: Version handshake and bounded restart
After connecting, the shell SHALL compare the running core's `coreVersion` and protocol major with the version of the core binary in its own bundle. If the bundled core is newer, the shell SHALL run update automatically at most once per pair (app version, running core version) (INV-DAEMON-005). Any other mismatch SHALL produce a banner and no automatic action.

#### Scenario: App updated, old core running
- **WHEN** the app contains core 0.3.0 and the running core reports 0.2.0
- **THEN** update runs once and the shell reconnects to 0.3.0

#### Scenario: Restart did not help
- **WHEN** after the automatic update the running core still reports an older version
- **THEN** no second automatic update runs for that pair and a banner names both versions with a manual action

#### Scenario: Running core is newer than the app
- **WHEN** the running core reports a version newer than the bundled one
- **THEN** nothing is restarted and the banner says the app is older than the core

#### Scenario: Protocol major differs
- **WHEN** `hello` fails with the protocol-major typed error from C5
- **THEN** the shell uses the permanent protocol mismatch disconnect to show a manual-update banner and sends no command to the core. No compatible welcome is available for a version comparison.

### Requirement: Logs are bounded and redacted
The core SHALL write structured logs to `~/Library/Logs/<app>/core.log` with size-based rotation and a fixed total cap, and SHALL pass free-text fields through the credential redaction filter. Log lines SHALL NOT contain the owner token or any credential value (INV-CRED-001). Launchd's own stdout/stderr file SHALL be capped at start.

#### Scenario: Private launchd logs
- **WHEN** the shell installs, repairs or starts the job
- **THEN** the owner log directory has mode 0700 and launchd.log has mode 0600 before launch. Existing contents are preserved and unsafe paths refused.

#### Scenario: Symlinked log ancestor
- **WHEN** a parent of the app's log directory is a symbolic link, as with macOS `/var`
- **THEN** the shell and core accept the resolved parent, reject a symlink at the app log directory or `launchd.log` itself and preserve owner and permission checks

#### Scenario: Rotation
- **WHEN** the log reaches the per-file cap
- **THEN** it rotates and the total size of the log files stays under the total cap

#### Scenario: Secret in an error message
- **WHEN** an exception message contains a string matching a secret pattern
- **THEN** the line written to the log has it redacted

#### Scenario: Repeated contention
- **WHEN** the LaunchAgent repeatedly loses the lock to a manual core
- **THEN** each contender caps its launchd diagnostic at the configured file limit without opening or rotating the holder's core log

#### Scenario: Oversized launchd file
- **WHEN** the launchd stdout/stderr file exceeds its cap at start
- **THEN** it is truncated before the core logs anything else

### Requirement: Automatic actions and their authorization scope
The only action this capability takes without an owner click is the restart after an app update (previous requirement) and the launchd crash restart. Their scope SHALL be: this app's own label, the core binary inside the running app bundle, and the control directory. Anything outside that scope, or any failure, SHALL be shown to the owner as a banner and SHALL NOT be retried automatically.

#### Scenario: Restart fails
- **WHEN** the automatic update restart returns an error
- **THEN** a banner shows the error and the recorded attempt, and no further attempt is made for that version pair

#### Scenario: Foreign binary
- **WHEN** the on-disk `Program` points outside the running app bundle's `Contents/MacOS`
- **THEN** no automatic action runs and the banner offers repair, which re-points the plist after the owner clicks it

### Requirement: Critical errors
The listed failures SHALL never happen and SHALL be caught by tests if they do. Each is a scenario below.

#### Scenario: Plist rewritten without a change
- **WHEN** any lifecycle operation runs with unchanged rendered bytes
- **THEN** the plist is not written (INV-DAEMON-001)

#### Scenario: Two serving cores
- **WHEN** a second `serve` starts for a control directory that has a running core
- **THEN** it never serves (INV-DAEMON-002)

#### Scenario: Lane ended by a core operation
- **WHEN** the core is stopped, updated or crashes
- **THEN** no lane host or agent process is ended by that operation (INV-DAEMON-004)

#### Scenario: Foreign environment or credential
- **WHEN** a child is spawned
- **THEN** every environment key came from settings or its adapter, and no credential appears in settings, plist, logs or status output (INV-DAEMON-003, INV-CRED-001)

#### Scenario: Hidden unknown or restart loop
- **WHEN** the core restarts with an effect that was in flight
- **THEN** the outcome is reported as unknown, never hidden, and no automatic restart repeats for one version pair (INV-OUTBOX-002, INV-DAEMON-005)

#### Scenario: Registry-driven check
- **WHEN** the test suite runs
- **THEN** each of INV-DAEMON-001..005 is named in at least one test title and the meta-test finds no unregistered id

### Requirement: Acceptance metrics
Acceptance SHALL be measured as counts and rates, never as human time. The baseline for context is in `design.md`: spike S3b raised one advisory notification per rewritten or touched plist, and 637 scheduled status wakeups plus 55 manual polls exist because nothing supervises lanes when the coordinating session ends (`B:statusPolls`).

#### Scenario: Targets
- **WHEN** the acceptance run completes
- **THEN** it reports: plist writes 0 of 40 cycles; serving processes exactly 1 in 20 of 20 trials; lane stand-ins alive 3 of 3 in 4 of 4 trials; SIGKILL repairs 5 of 5 without owner action; foreign environment keys 0; automatic updates at most 1 per pair in 10 of 10 mismatch trials
