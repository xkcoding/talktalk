# Spec Delta: lane-host

## Purpose

Runs each coding-agent lane under a small trusted process that owns the agent's stdio, journals every message before it is acted on, survives core restarts, and confines the agent and everything it starts in a per-lane OS sandbox that cannot reach the owner channel.

## ADDED Requirements

### Requirement: One detached lane host per lane
The system SHALL run exactly one lane host process per active lane, started by the core in a new session and process group, outside any sandbox, with the same UID as the core. The lane host SHALL hold no owner token and SHALL accept no owner command. (INV-DISPATCH-007)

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
- **WHEN** a test LaunchAgent configured like the core (AbandonProcessGroup true) is restarted with `launchctl kickstart -k` while a lane runs (per S4)
- **THEN** the lane host and agent process ids are unchanged after the restart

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
The system SHALL generate a Seatbelt profile per lane from the lane id, worktree, git common dir, lane runtime dir, agent home, the mandate's read paths and network hosts, and fixed rules. It SHALL deny the control directory and its sockets, other lanes' worktrees and runtime dirs, other agents' homes, and the rest of `$HOME` outside mandate read paths. Exact rules per S4.

#### Scenario: Profile content for a Codex lane
- **WHEN** a profile is generated for lane L with worktree W and agent home `~/.codex`
- **THEN** it grants read and write on W, connect on L's `tt.sock` only, read and write on the agent home, read and exec on system and toolchain paths
- **AND** it denies read, write and connect on the control directory and every path under it

#### Scenario: Git common dir writes
- **WHEN** a profile is generated for a lane whose worktree belongs to repository R
- **THEN** writes to R's git common dir are limited to the object store, L's own worktree admin dir and L's branch refs (exact rule set per S4)

#### Scenario: Network limited to the mandate
- **WHEN** a profile is generated from a mandate listing hosts H1 and H2
- **THEN** outbound network is permitted only to H1, H2 and the model endpoints the agent kind needs (per S4), and denied otherwise

#### Scenario: Deterministic generation
- **WHEN** the generator runs twice with identical inputs
- **THEN** both profiles are byte-identical

### Requirement: Profile generation fails closed
The system SHALL NOT start an agent without a generated and validated profile; invalid inputs (relative or non-canonical paths, a worktree inside the control directory, a read path covering the control directory) SHALL fail generation. (INV-LANE-003)

#### Scenario: Read path covers the control directory
- **WHEN** a mandate's read paths include a parent of the control directory
- **THEN** generation fails, no agent process is started, and the lane reports a start failure naming the rejected path

#### Scenario: Sandbox tool unavailable
- **WHEN** `sandbox-exec` is missing or rejects the profile
- **THEN** no agent process is started and the lane reports a start failure; the agent is never started unsandboxed

### Requirement: Agent launched inside the sandbox with an explicit environment
The lane host SHALL start the agent with `sandbox-exec` and the lane profile, with exactly the environment the core supplied (PATH, proxy, `TT_SOCKET`, `TT_TASK_ID`, `TT_GENERATION`, and mandate-injected credentials), inheriting nothing else. Every process the agent starts SHALL inherit the sandbox.

#### Scenario: Child process of the agent is confined
- **WHEN** a command started by the agent tries to read a file in the control directory
- **THEN** the read is denied by the sandbox

#### Scenario: No inherited environment
- **WHEN** the lane host's own environment contains a variable the core did not supply
- **THEN** that variable is absent from the agent's environment

### Requirement: Injected secrets stay in memory
The lane host SHALL receive injected credential values only in memory, SHALL pass them only in the agent's spawn environment, and SHALL redact them by exact match (plus the secret-pattern rules from `credentials`) from every record before it is journaled or forwarded. (INV-LANE-004, INV-CRED-001)

#### Scenario: Agent echoes an injected token
- **WHEN** the agent emits a message containing the exact value of an injected credential
- **THEN** the journal record and the forwarded message contain a redaction marker instead of the value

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

### Requirement: tt ask returns the owner's answer to the asking call
`tt ask` SHALL block until the core delivers an answer for its question or its timeout elapses; the lane host SHALL deliver the answer to the waiting call and confirm delivery to the core. If no call is waiting, it SHALL report "no waiter" so the core keeps the answer for pickup.

#### Scenario: Answer delivered to the waiting call
- **WHEN** the owner answers the question raised by a waiting `tt ask`
- **THEN** the call prints the answer on stdout, exits 0, and the core receives a delivered confirmation

#### Scenario: Caller timed out before the answer
- **WHEN** the core delivers an answer after the `tt ask` call has timed out and exited
- **THEN** the lane host reports "no waiter" and the answer is not lost

### Requirement: Lane stop
On a stop request for a terminal attempt the lane host SHALL close `tt.sock`, terminate the agent's process group, journal the exit, wait until its last offset is acknowledged or the stop bound elapses, and exit.

#### Scenario: Clean stop
- **WHEN** the core stops lane L after its attempt is done
- **THEN** no process of L's agent remains, the journal ends with the process-exited record, and the lane host exits after the core acknowledged the last offset

### Requirement: Escalation probe
`packages/testkit` SHALL provide a probe that runs inside a real lane profile and reports each escalation attempt. Every attempt SHALL fail closed: read the control directory, the owner token, the DB, a journal; connect to the owner socket path, the lane-host socket, another lane's `tt.sock`; read another lane's worktree; write outside the worktree and mandate paths; reach a non-allowlisted host; get an owner command executed via its own `tt.sock`. (INV-SEC-001)

#### Scenario: All probe checks fail closed
- **WHEN** the probe runs inside a generated lane profile with stand-in sockets listening at the control-directory paths
- **THEN** every probe check reports denied or not permitted, and the suite fails if any check succeeds

#### Scenario: Probe proves it can do allowed work
- **WHEN** the probe runs inside the same profile
- **THEN** it can read and write its worktree and connect to its own `tt.sock`, so a fully broken profile cannot pass by denying everything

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
- **WHEN** an agent process is started without its generated profile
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
The change SHALL meet these targets, measured by the named suites: escalation probe 11 of 11 checks denied on every run; journal fault injection (core killed at every offset of each replay transcript) 0 lost and 0 duplicated records; 0 lane or agent processes ended by a core restart; 0 exact-value secret hits on disk (baseline `credentials.credentialItemsTotal` = 13); 0 accepted cross-lane or stale-generation `tt` calls.

#### Scenario: Metrics report
- **WHEN** the acceptance suites run in CI on macOS
- **THEN** they emit the five counts above and the run fails if any count misses its target
