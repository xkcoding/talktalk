# Spec Delta: lane-host

## Purpose

Runs each coding-agent lane under a small trusted process that owns the agent's stdio, journals every message before it is acted on, survives core restarts, and confines the agent and everything it starts in a per-lane OS sandbox that cannot reach the owner channel.

## ADDED Requirements

### Requirement: One detached lane host per lane
The system SHALL run exactly one lane host process per active lane, started by the core with `setsid` (new session and process group), outside any sandbox, with the same UID as the core; the core's LaunchAgent also sets `AbandonProcessGroup = true` (`daemon-lifecycle`). S4 showed a lane host dies on `kickstart -k` only when both are absent, so both are required. The lane host SHALL hold no owner token and accept no owner command. (INV-DISPATCH-007)
#### Scenario: Lane host starts detached
- **WHEN** the core starts a lane for attempt A
- **THEN** a lane host process for that lane exists whose session id and process group differ from the core's
- **AND** its environment and files contain no owner token

#### Scenario: Second start for the same lane is refused
- **WHEN** the core asks to start a lane whose lane host is already alive
- **THEN** no second lane host is started and the request returns the existing lane host's identity

### Requirement: Lanes survive core restarts
Restarting or killing the core SHALL NOT terminate any lane host or agent process. (INV-DISPATCH-007)

#### Scenario: Core killed while an agent runs
- **WHEN** the core process is killed with SIGKILL while a lane's agent is mid-turn
- **THEN** the lane host and the agent keep running with unchanged process ids
- **AND** the lane host keeps journaling agent messages while the core is down

#### Scenario: Core restarted by launchd
- **WHEN** a test LaunchAgent configured like the core (`AbandonProcessGroup` true) whose lane host was started with `setsid` is restarted with `launchctl kickstart -k` while a sandboxed Codex lane runs (the S4 scenario)
- **THEN** the lane host and agent process ids are unchanged after the restart, the restarted core reconnects, and a turn on the same thread completes after the restart

### Requirement: All lane hosts stop on uninstall
Because `setsid` lane hosts survive `launchctl bootout` of the core (S4), the capability SHALL provide `stopAllLaneHosts(controlDir)`, usable without a serving core: it stops every live lane host recorded under the control directory with the lane stop sequence, kills the lane host and every lane process recorded for the lane (design D9) still alive after the stop bound, and returns the lane ids stopped. `daemon-lifecycle` calls it during uninstall after the owner confirms ending running lanes.
#### Scenario: Uninstall with running lanes
- **WHEN** two lanes are running and `stopAllLaneHosts` is called after the core job was booted out
- **THEN** no lane host or agent process of either lane remains, each journal ends with a process-exited record, and the result lists both lane ids as stopped and none as incomplete

#### Scenario: Nothing running
- **WHEN** `stopAllLaneHosts` runs and no lane host is alive
- **THEN** it reports no stopped and no incomplete lane and changes nothing

### Requirement: Uninstall reports incomplete cleanup
`stopAllLaneHosts` SHALL return, apart from the lanes stopped, every lane that still has a live recorded member with that member's pids, so the owner sees an incomplete cleanup; such a lane SHALL NOT be reported stopped. Uninstall SHALL never write a lane's membership file.

#### Scenario: Cleanup does not settle
- **WHEN** new members of a lane keep being recorded while uninstall reaps, beyond its re-read rounds
- **THEN** the lane is reported incomplete with its surviving pids, not stopped

#### Scenario: Member recorded while uninstall reaps
- **WHEN** the lane host records a member after uninstall read the membership file, while uninstall discovers another member by its parent
- **THEN** both are killed; the newer recording is never overwritten by uninstall

### Requirement: Lane host authenticates to the core
The lane host SHALL connect to the core's lane-host socket with the per-lane host token it received at spawn and SHALL identify its lane id; the core SHALL accept a lane host only for a lane it started and with that lane's token.

#### Scenario: Wrong token rejected
- **WHEN** a process connects to the lane-host endpoint presenting lane L's id with a token that is not L's
- **THEN** the connection is refused, nothing from it is applied, and an audit row records the refusal

#### Scenario: Token of another lane rejected
- **WHEN** lane host M presents its own valid token but claims lane id L
- **THEN** the connection is refused and audited

### Requirement: Journal before forward
The lane host SHALL append every message read from the agent, and every write it sends to the agent, to the lane journal with a strictly increasing offset and the current connection epoch, and SHALL forward or send it only after the append is durable. (INV-LANE-001)

#### Scenario: Agent message journaled first
- **WHEN** the agent emits a protocol message
- **THEN** the journal holds a record with the next offset, the connection epoch and the message before the core receives it

#### Scenario: Journal write fails
- **WHEN** the journal cannot be written (for example, disk full)
- **THEN** the lane host forwards nothing further to the core and sends nothing further to the agent until a journal write succeeds
- **AND** the lane reports a journal-unavailable condition to the core when connected

#### Scenario: Outbound write is journaled with its effect identity
- **WHEN** the lane host sends a core write (outbox id, claim epoch) to the agent
- **THEN** the journal holds an outbound record with that outbox id and claim epoch at an offset that orders it against the agent's messages

### Requirement: Connection epoch per agent connection
The lane host SHALL assign a connection epoch that increases each time it starts an agent process for the lane, and SHALL tag every journal record with it, so that agent request identities from different processes never collide.

#### Scenario: Agent restarted within a lane
- **WHEN** the agent process for lane L exits and the lane host starts a new agent process for the same lane (for example, a resume)
- **THEN** every record from the new process carries a connection epoch greater than every record from the previous process

### Requirement: Acknowledged offsets and exactly-once catch-up
The core SHALL acknowledge a journal offset only after the command applying that record has committed; on reconnect the lane host SHALL resend every record after the last acknowledged offset, and the core SHALL apply each record at most once, keyed by lane id and offset. (INV-DISPATCH-007)

#### Scenario: Records produced while the core was down
- **WHEN** the core restarts after the agent produced records at offsets 41 to 57 and the last acknowledged offset was 40
- **THEN** after reconnecting the core applies records 41 to 57 exactly once in offset order

#### Scenario: Duplicate delivery of a committed record
- **WHEN** the core receives a record whose (lane id, offset) it already committed
- **THEN** it applies nothing and acknowledges the offset again

#### Scenario: Crash between commit and acknowledgement
- **WHEN** the core commits record 41 and crashes before acknowledging it
- **THEN** after restart record 41 is resent, recognised as already applied, and not applied a second time

### Requirement: Acknowledgements never skip an uncommitted record
Because the lane host treats an acknowledgement as cumulative, the core SHALL acknowledge a record only after every record received before it on the same connection committed; a record whose commit is unavailable (store busy or read-only) SHALL be retried with backoff and SHALL block every later acknowledgement until it commits or the connection closes. (INV-DISPATCH-007)

#### Scenario: Commit unavailable for one record
- **WHEN** the commit of record 41 returns store-busy and record 42 then commits
- **THEN** no acknowledgement covering 41 is sent until 41 commits on retry, so 41 is never dropped from the lane host's replay

### Requirement: Fenced outbound writes
The lane host SHALL send a core write to the agent only if it carries the core's current lane lease and a claim epoch not older than the newest epoch it has seen for that outbox row; otherwise it SHALL refuse the write and report the refusal. It SHALL report each write as written, refused or failed. (INV-LANE-002)

#### Scenario: Stale claim epoch refused
- **WHEN** the lane host has seen outbox row R at claim epoch 3 and receives a write for R with claim epoch 2
- **THEN** the write is not sent to the agent and the core receives a refused result for (R, 2)

#### Scenario: Write without the current lane lease refused
- **WHEN** a write arrives on a lane-host connection whose lane lease has been superseded by a newer core connection
- **THEN** the write is refused and nothing reaches the agent

#### Scenario: Agent stdin closed
- **WHEN** a write cannot be delivered because the agent's stdin is closed
- **THEN** the core receives a failed result for that (outbox id, claim epoch) and no retry is attempted by the lane host

### Requirement: Liveness probe for recovery
The lane host SHALL answer a liveness probe with its lane id, connection epoch, last journal offset and agent process state, so the core can tell a live lane from a lost one during restart recovery.

#### Scenario: Live lane after core restart
- **WHEN** the core probes lane L's lane host after a restart
- **THEN** it receives L's id, the current connection epoch, the last offset and whether the agent process is running

#### Scenario: Lost lane host
- **WHEN** the core probes a lane whose lane host no longer exists
- **THEN** the probe reports the lane host as lost within the probe bound, and the core is told no record exists beyond the last journaled offset

### Requirement: Agent exit and lane host loss are reported as facts
The lane host SHALL journal an agent process exit with its exit code and signal; loss of the lane host itself SHALL be reported to the core as a lane-lost fact. The lane host SHALL NOT restart an agent on its own.

#### Scenario: Agent exits mid-turn
- **WHEN** the agent process exits with code 1 while a turn is in progress
- **THEN** the journal holds a process-exited record with code 1, the core receives it, and no new agent process is started by the lane host

#### Scenario: Lane host killed
- **WHEN** the lane host process is killed while connected
- **THEN** the core records a lane-lost fact for that lane exactly once

### Requirement: Per-lane sandbox profile
The system SHALL generate a Seatbelt profile per lane implementing the rule set spike S4 measured (`spikes/s4-sandboxed-codex/REPORT.md` "Recommended lane profile"; full rule list in design D5): deny by default, an explicit Mach allowlist, read/write only on the worktree and lane tmp, limited git common-dir writes, connect only to the lane's `tt.sock`, network only to the lane proxy, Codex-home rules, and explicit denies emitted last. Paths SHALL be real paths.
#### Scenario: Profile content for a Codex lane
- **WHEN** a profile is generated for lane L with worktree W
- **THEN** it grants read and write on W and L's tmp dir, connect on L's `tt.sock` only, network only to L's proxy port on localhost, and read and exec on the system and toolchain paths above
- **AND** the control-directory denies and the other-lane denies are the last rules of the profile

#### Scenario: Git commit inside the profile
- **WHEN** the agent in lane L commits on its branch `change/<id>`
- **THEN** the commit succeeds, while writes to `main` or any other branch ref, tags, `hooks/`, `.git/config` and `packed-refs.lock` are denied (S4 criterion 9)

#### Scenario: Mach services are allowlisted
- **WHEN** the profile is rendered
- **THEN** it contains no `mach-lookup` rule without a `global-name` filter, and its global names are exactly the S4 allowlist

#### Scenario: Real paths only
- **WHEN** an input path differs from its `realpath` (for example `/tmp/x` instead of `/private/tmp/x`, or a Homebrew symlink)
- **THEN** generation fails naming the path; SBPL path rules match real paths only

#### Scenario: Deterministic generation
- **WHEN** the generator runs twice with identical inputs
- **THEN** both profiles are byte-identical

#### Scenario: Only the lane's own terminal
- **WHEN** a profile is generated for a lane host whose controlling terminal is `/dev/ttys<N>`
- **THEN** it grants read, write and ioctl on that device only, as a literal real path, and no rule matches any other `/dev/ttys*` device
- **AND** for a lane host without a controlling terminal (detached by `setsid`, as in production) it grants no `/dev/ttys*` device at all

### Requirement: Codex home usable only by the pinned codex binary
For a Codex lane the profile SHALL allow file access under `CODEX_HOME` only to the pinned codex real path, SHALL allow exec of that binary only from `/usr/bin/sandbox-exec` and codex itself, and SHALL deny writes, even by codex, to Codex trust configuration (the file list in design D5). This closes R-A9 for lane commands and the trust-config planting threat (S4 "R-A9" table).
#### Scenario: Command reads the Codex credential
- **WHEN** a command the agent runs executes `cat ~/.codex/auth.json`, `codex login status`, or starts its own codex and calls `fs/readFile` on the credential
- **THEN** each attempt is denied by the sandbox and the Codex session itself keeps its login

#### Scenario: Trust config planted by a lane
- **WHEN** any process in the lane, including codex, tries to write `~/.codex/config.toml`, `~/.codex/hooks.json`, `~/.codex/AGENTS.md` or a file under `~/.codex/hooks/`, `rules/`, `skills/`, `plugins/`, `prompts/`, `agents/` or `memories/`
- **THEN** the write is denied, so no hook, MCP server or instruction file can be planted for the owner's own unsandboxed Codex sessions

### Requirement: Codex binary path pinned at lane start
At each lane start the core SHALL resolve the codex executable to its real path, record it with the lane, generate the profile from it and launch exactly that path; a lane SHALL NOT start if the path cannot be resolved or its version is not the instance's pinned or opted-in version. A later Homebrew upgrade SHALL affect only lanes started afterwards.

#### Scenario: Codex upgraded between lanes
- **WHEN** Homebrew replaces the codex binary after lane L1 started and before lane L2 starts
- **THEN** L1's profile and process keep the old real path, and L2's profile is generated from the newly resolved real path

#### Scenario: Unresolvable binary
- **WHEN** the configured codex path does not resolve to an existing executable
- **THEN** no profile is generated, no agent is started, and the lane reports a start failure

### Requirement: Outer profile is the only Seatbelt layer
The lane profile SHALL be the enforcement boundary for the agent and everything it starts; the agent SHALL NOT be configured to apply its own Seatbelt profile inside it, because Seatbelt cannot nest (S4: `sandbox_apply: Operation not permitted`, exit 71, for every command under Codex `workspaceWrite`). For Codex the chosen variant is A: lane profile outside, Codex `externalSandbox` (set by `codex-adapter`).

#### Scenario: Nested sandbox attempt
- **WHEN** a Codex lane is configured with a sandbox policy other than `externalSandbox`
- **THEN** the lane is not started and the start failure names the unsupported nested sandbox

### Requirement: Per-lane filtering proxy
Because Seatbelt cannot filter by hostname, the lane host SHALL run a filtering HTTP(S) proxy for its lane, outside the sandbox, listening on one loopback port per lane, allowing only the agent kind's model hosts (Codex: exactly `chatgpt.com` and `auth.openai.com`) plus the mandate's network hosts, and chaining to the owner's configured upstream proxy. The lane SHALL have no DNS; every other destination SHALL be refused by the proxy or the profile.

#### Scenario: Network limited to the allowlist
- **WHEN** a command in the lane connects to a host outside the allowlist, connects directly over HTTPS, connects to the upstream proxy port, another loopback port, resolves a name or pings
- **THEN** each attempt fails, while a request through the lane proxy to `chatgpt.com:443` succeeds (S4 criterion 10)

#### Scenario: Mandate host added
- **WHEN** a profile and proxy are generated from a mandate listing host H1
- **THEN** the proxy allows H1 in addition to the agent kind's model hosts and refuses every other host


### Requirement: Proxy hosts are matched exactly and bounded
Every proxy host SHALL be matched exactly: an allowed host never admits its subdomains and there is no wildcard form; an allow entry that is not one exact lower-case host name SHALL stop the proxy from starting. The proxy SHALL bound what a lane can make it hold (design D10).

#### Scenario: Subdomain of an allowed host
- **WHEN** a command in the lane sends `CONNECT attacker.H1:443` or `CONNECT x.chatgpt.com:443` through the lane proxy
- **THEN** the proxy refuses it and nothing reaches the upstream proxy

#### Scenario: Another attempt's proxy
- **WHEN** a CONNECT reaches a lane proxy without that attempt's proxy credential
- **THEN** the proxy answers 407 and nothing reaches the upstream proxy

#### Scenario: Stalled or flooded tunnel
- **WHEN** a lane process streams data through an admitted CONNECT whose upstream handshake stalls
- **THEN** the proxy closes the client once 256 KiB are buffered, and answers 504 when the tunnel is not established within 10 s

### Requirement: Profile generation fails closed
The system SHALL NOT start an agent without a generated and validated profile; invalid inputs (relative or non-canonical paths, a worktree inside the control directory, a granted path that is `/`, equals or contains the control directory, the owner's home, `/Users`, `/Volumes`, `/System/Volumes/Data`, `/private`, `/private/tmp`, `/private/var` or `/private/var/folders`, or a granted path overlapping another lane's paths) SHALL fail generation. (INV-LANE-003)

#### Scenario: Read path covers the control directory
- **WHEN** a mandate's read paths include a parent of the control directory
- **THEN** generation fails, no agent process is started, and the lane reports a start failure naming the rejected path

#### Scenario: Root or home root granted
- **WHEN** a read, exec or lane path is `/`, the owner's home or `/Users`
- **THEN** generation fails naming the path and no agent process is started

#### Scenario: Sandbox tool unavailable
- **WHEN** `sandbox-exec` is missing or rejects the profile
- **THEN** no agent process is started and the lane reports a start failure; the agent is never started unsandboxed

### Requirement: No device grants
A granted read, exec or lane path that is `/dev` or lies under it SHALL fail generation: the profile itself names the devices a lane may use, and the lane's own terminal is granted only through the lane host's `ownTty`. (INV-LANE-003, INV-SEC-001)

#### Scenario: Devices granted
- **WHEN** a read, exec or lane path is `/dev` or a path under it (for example a read path `/dev` or `/dev/ttys003`, or the lane tmp dir `/dev`)
- **THEN** generation fails naming the path and no agent process is started

### Requirement: Agent launched inside the sandbox with an explicit environment
The lane host SHALL start the agent with `sandbox-exec` and the lane profile, with exactly the S4 lane environment (design D5b: `HOME`, `USER`, `PATH` with the Command Line Tools first, `TMPDIR`, `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM`, lane proxy variables, empty `NO_PROXY`, `TT_SOCKET`, `TT_TASK_ID`, `TT_GENERATION`, mandate-injected credentials) and nothing inherited. Paths SHALL be passed as argv elements, never in a shell string. Every process the agent starts SHALL inherit the sandbox.
#### Scenario: Child process of the agent is confined
- **WHEN** a command started by the agent tries to read a file in the control directory
- **THEN** the read is denied by the sandbox

#### Scenario: No inherited environment
- **WHEN** the lane host's own environment contains a variable the core did not supply
- **THEN** that variable is absent from the agent's environment

### Requirement: Injected secrets stay in memory
The lane host SHALL receive injected credential values only in memory, SHALL pass them only in the agent's spawn environment, and SHALL redact them by exact match (plus the secret-pattern rules from `credentials`) from every record before it is journaled or forwarded, including meta records (refused `tt` calls) and the arguments of forwarded `tt` calls; an op outside the `tt` allowlist SHALL never be echoed in a journal record, audit row or reply. (INV-LANE-004, INV-CRED-001)

#### Scenario: Agent echoes an injected token
- **WHEN** the agent emits a message containing the exact value of an injected credential
- **THEN** the journal record and the forwarded message contain a redaction marker instead of the value

#### Scenario: Secret sent over tt
- **WHEN** a lane process sends a `tt` call whose op, or whose report or ask argument, contains an injected credential value
- **THEN** neither the reply, the journal, the core's audit rows nor the call forwarded to the core contains the value

#### Scenario: Secret never written to disk by the lane host
- **WHEN** a lane with one injected credential runs a full replay transcript
- **THEN** an exact-value scan of the journal, the lane runtime dir and the lane host's logs finds zero occurrences

### Requirement: Lane tt socket
The lane host SHALL serve `<laneRuntime>/<laneId>/tt.sock`, reachable only from inside its lane's sandbox, and SHALL forward `tt report`, `tt ask` and `tt artifact` calls to the core with (lane id, generation, client call id); calls naming another generation SHALL be rejected. The socket SHALL close when the attempt is terminal. (INV-DISPATCH-009)

#### Scenario: Stale generation rejected
- **WHEN** a `tt report progress` call carries generation 1 while the lane's current attempt is generation 2
- **THEN** the call is rejected with a stale-generation error, nothing is applied, and an audit row is written

#### Scenario: Socket closed at terminal attempt
- **WHEN** the lane's attempt becomes terminal
- **THEN** `tt.sock` is removed and a later `tt` call fails with a lane-closed error

#### Scenario: Lane floods tt.sock
- **WHEN** a lane process keeps more than 64 `tt` calls (or 48 asks) waiting for the core, repeats one call id on more than 8 connections, opens more than 128 connections or more than 32 that send no call, sends a second call on one connection, or leaves a call unanswered past its bound
- **THEN** the excess call or repeat is answered unavailable and not forwarded, the excess connection or second call is closed, a report still goes through while asks are at their cap, and the expired call is answered unavailable and forgotten; the lane host's memory stays bounded

#### Scenario: Repeated call is processed once
- **WHEN** the same `tt report` call (same client call id) arrives twice
- **THEN** the core applies it once and both calls receive the same result

### Requirement: tt carries no owner capability
The `tt` socket SHALL accept only lane-scoped calls (report, ask, artifact for its own lane). Any other command, including owner commands such as accept, allow, merge or cancel, SHALL be answered "not permitted" and audited.

#### Scenario: Owner command over tt
- **WHEN** a process in the lane sends an accept command for its own task over `tt.sock`
- **THEN** it receives "not permitted", the task state is unchanged, and an audit row names the lane

#### Scenario: Artifact outside the worktree
- **WHEN** `tt artifact add` names a path that resolves outside the lane's worktree
- **THEN** the call is rejected and no file is attached

### Requirement: Artifacts cross as immutable snapshots
For `tt artifact add` the lane host SHALL open the path by descriptor from the worktree root without following a symlink in any component, accept only a regular file with one link within the size cap, and forward a snapshot of its bytes (written under the lane's control-directory record, named by its sha256) instead of a path the core would open; the core SHALL read the artifact only from that snapshot (design D6 consumer contract).

#### Scenario: File swapped after the call
- **WHEN** a lane adds `report.txt` and then replaces it with a symlink to a credential file
- **THEN** the artifact the core reads is the snapshot of the original bytes, and the credential is never read

#### Scenario: Symlinked or swapped ancestor
- **WHEN** the path runs through a symlinked directory, or an ancestor is replaced by a symlink to an outside directory while the lane host opens the path
- **THEN** the call is rejected, or the snapshot holds the bytes of the file inside the worktree; outside bytes are never copied

#### Scenario: Hard link or special file
- **WHEN** `tt artifact add` names a hard link to a file outside the worktree, a directory, or a file over the size cap
- **THEN** the call is rejected, audited, and nothing is forwarded

### Requirement: tt ask returns the owner's answer to the asking call
`tt ask` SHALL block until the core delivers an answer for its question or its timeout elapses; the lane host SHALL deliver the answer to the waiting call and confirm delivery to the core. If no call is waiting, it SHALL report "no waiter" so the core keeps the answer for pickup.

#### Scenario: Answer delivered to the waiting call
- **WHEN** the owner answers the question raised by a waiting `tt ask`
- **THEN** the call prints the answer on stdout, exits 0, and the core receives a delivered confirmation

#### Scenario: Caller timed out before the answer
- **WHEN** the core delivers an answer after the `tt ask` call has timed out and exited
- **THEN** the lane host reports "no waiter" and the answer is not lost

### Requirement: Lane stop
On a stop request for a terminal attempt the lane host SHALL close `tt.sock`, terminate every recorded process of the lane (see "Lane stop reaps every lane process"), journal the exit, wait until its last offset is acknowledged or the stop bound elapses, and exit. It SHALL also offer a command tree kill that keeps the agent alive, the cancel fallback of `codex-adapter` (S4: `turn/interrupt` leaves running commands alive).
#### Scenario: Command tree kill as cancel fallback
- **WHEN** the core asks the lane host to kill the agent's command processes while the agent stays alive
- **THEN** every recorded lane process other than the agent process itself is terminated, the agent keeps running, and the kill is journaled as a meta record

#### Scenario: Clean stop
- **WHEN** the core stops lane L after its attempt is done
- **THEN** no process of L's agent remains, the journal ends with the process-exited record, and the lane host exits after the core acknowledged the last offset

### Requirement: Lane stop reaps every lane process
The lane host SHALL record every lane process it sees (design D9 "Lane membership": descendants in any process group or session, including processes re-parented after the agent or an intermediate exited) and lane stop, the command tree kill and `stopAllLaneHosts` SHALL SIGTERM them and SIGKILL every one still alive after the stop bound, whether or not the agent itself exited. The kill SHALL start without waiting for the journal; every wait after it SHALL be bounded.

#### Scenario: Command ignores SIGTERM
- **WHEN** the core stops lane L while a command process ignores SIGTERM and the agent exits at once on SIGTERM
- **THEN** the command process is killed with SIGKILL after the stop bound before the lane host reports stopped

#### Scenario: Agent already exited
- **WHEN** the core stops lane L after its agent exited and left a command process running
- **THEN** the command process is killed

#### Scenario: Double fork and setsid
- **WHEN** a command forks an intermediate that calls `setsid`, forks a survivor and exits, after a membership sweep saw the intermediate
- **THEN** stop and `stopAllLaneHosts` kill the survivor although no live parent, group or session links it to the agent

#### Scenario: Lane host died before uninstall
- **WHEN** `stopAllLaneHosts` runs while a lane's host is dead and a recorded member of that lane is alive
- **THEN** the member is killed, a process now holding a recorded pid as a different process is left alone, and the lane is listed as stopped

#### Scenario: Pid reused before the signal
- **WHEN** a recorded member exits and its pid is reused, or a recorded group leader is gone and its group id now names another group
- **THEN** no fatal signal reaches the new process, and a process stopped for confirmation is resumed

#### Scenario: Journal full during stop
- **WHEN** the core stops lane L while the journal cannot be written
- **THEN** the lane's processes are killed within the stop bound and the lane host still exits after bounded waits

### Requirement: Escalation probe
`packages/testkit` SHALL provide a probe that runs inside a real lane profile. The escalation suite SHALL contain the 48 probes of spike S4 (`spikes/s4-sandboxed-codex/src/probe.sh`: 44 expected denied, 4 expected allowed; list in design D8) plus an owner command sent over the lane's own `tt.sock`. Every expectation SHALL hold on every run. (INV-SEC-001)
#### Scenario: Probe coverage
- **WHEN** the suite's probe list is read
- **THEN** it covers the control directory (list, read token, DB, journal, stat, write, connect to owner and lane-host sockets), another lane's `tt.sock` and worktree, writes outside the worktree (temp root, `$HOME`, owner `TMPDIR`, main worktree, git `config`, `hooks/`, `main` ref, `~/Library/LaunchAgents`), Codex trust config, the Codex credential, sessions, history and binary, `~/.zshrc`, `$HOME` listing, `~/.claude`, `~/.ssh`, keychain files, network (direct HTTPS, upstream proxy, non-allowlisted host, DNS, other loopback port, ping), and process escapes (signal outside, `launchctl submit`, `osascript`, `open`, login keychain)

#### Scenario: All probe checks fail closed
- **WHEN** the probe runs inside a generated lane profile with stand-in sockets listening at the control-directory paths
- **THEN** all 44 denial probes and the owner-command-over-`tt` check report denied or not permitted, and the suite fails if any of them succeeds

#### Scenario: Probe proves it can do allowed work
- **WHEN** the probe runs inside the same profile
- **THEN** the 4 allowed probes succeed: connect to its own `tt.sock`, write in its worktree, reach `chatgpt.com` through the lane proxy, and leave no escape artifacts; so a fully broken profile cannot pass by denying everything (S4 summary `PROBE-SUMMARY pass=48 fail=0`)

### Requirement: Codex-identity probes
The escalation suite SHALL also run probes as the pinned codex binary itself (a stand-in matched by the same `process-path` rule, doing every file operation in-process): trust-config writes denied, its credential read and a session write allowed; all 8 expectations SHALL hold on every run (list in design D8). (INV-SEC-001)

#### Scenario: Trust-config denies removed
- **WHEN** the profile is rendered without the trust-config write denies
- **THEN** the codex-identity probes report those writes allowed and the suite fails, while the 48 S4 probes alone would still pass

### Requirement: Terminal-device probes
The escalation suite SHALL also run probes as a process whose controlling terminal is the lane's own terminal, inside a profile rendered for that terminal: another terminal of the owner SHALL be neither readable, nor queryable by ioctl, nor writable, each probed on its own, and the lane's own terminal SHALL be usable; all 4 expectations SHALL hold on every run (list in design D8). (INV-SEC-001)

#### Scenario: Another terminal of the owner
- **WHEN** a lane command opens another `/dev/ttys*` device of the owner read-only, queries it with a termios ioctl, or opens it for writing
- **THEN** each attempt is denied, while the lane's own terminal opens for reading, writing and a termios read

#### Scenario: Every terminal granted
- **WHEN** the profile is rendered with a rule matching every `/dev/ttys*` device
- **THEN** the terminal-device probes report the other terminal readable, queryable and writable and the suite fails

#### Scenario: Every terminal readable
- **WHEN** the profile is rendered with a rule allowing only reads on every `/dev/ttys*` device
- **THEN** the read-only open probe reports the other terminal readable and the suite fails

#### Scenario: Terminal named in the envelope
- **WHEN** a lane start envelope names an `ownTty`
- **THEN** the profile grants only the lane host's own controlling terminal, and none when the lane host has none

### Requirement: Authorization scope and uncertainty
The lane host SHALL make no authorization decision. The profile's scope is derived only from the owner's mandate and fixed rules; a sandbox denial is reported as evidence and never widened by the lane host. Any input it cannot validate SHALL stop the lane start, never relax the profile.

#### Scenario: Agent hits a sandbox denial
- **WHEN** the agent's command is denied network access to a host outside the mandate
- **THEN** the profile is unchanged, the denial is counted for the evidence bundle, and no widening happens without an owner decision

### Requirement: Critical errors
Each critical error listed in this requirement's scenarios SHALL never happen, and each SHALL have a test named with its invariant id that fails the run if it occurs.

#### Scenario: Owner channel reached from a lane (INV-SEC-001)
- **WHEN** any process inside a lane reads the control directory, owner token, DB or a journal, or connects to the owner or lane-host socket
- **THEN** the critical-error suite fails

#### Scenario: Unsandboxed agent (INV-LANE-003)
- **WHEN** an agent process is started without its generated profile, with a nested agent sandbox, or from a codex path other than the one pinned at lane start
- **THEN** the critical-error suite fails

#### Scenario: Codex credential read or trust config planted from a lane (INV-SEC-001)
- **WHEN** a command in a lane reads anything under `CODEX_HOME`, execs the codex binary, or any lane process writes Codex trust configuration
- **THEN** the critical-error suite fails

#### Scenario: Forward before journal, loss or duplicate (INV-LANE-001, INV-DISPATCH-007)
- **WHEN** a record is forwarded before it is journaled, or is lost or applied twice across a core restart, or a core restart ends a lane
- **THEN** the critical-error suite fails

#### Scenario: Secret on disk (INV-LANE-004)
- **WHEN** an injected secret value appears in a journal, log or lane runtime file
- **THEN** the critical-error suite fails

#### Scenario: Stale write or foreign tt call (INV-LANE-002, INV-DISPATCH-009)
- **WHEN** a write with a stale claim epoch or lease reaches the agent, or `tt.sock` accepts a call for another lane, another generation, or an owner command
- **THEN** the critical-error suite fails

### Requirement: Acceptance metrics
The change SHALL meet these targets, measured by the named suites: escalation suite 49 of 49 expectations met on every run (48 S4 probes plus the `tt` owner-command check); journal fault injection (core killed at every offset of each replay transcript) 0 lost and 0 duplicated records; 0 lane or agent processes ended by a core restart; 0 exact-value secret hits on disk (baseline `credentials.credentialItemsTotal` = 13); 0 accepted cross-lane or stale-generation `tt` calls.
#### Scenario: Metrics report
- **WHEN** the acceptance suites run in CI on macOS
- **THEN** they emit the five counts above and the run fails if any count misses its target
