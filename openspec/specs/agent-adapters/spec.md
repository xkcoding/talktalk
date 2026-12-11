# agent-adapters Specification

## Purpose

Provide a common structured agent session boundary with explicit capabilities and deterministic substitutes, so dispatch and decision relay can be verified without running real coding agents.

## Requirements

### Requirement: Driver instance and session separation

The adapter contract SHALL separate driver discovery/version support, configured instance readiness, and one session bound to one lane attempt. Operations SHALL expose start, send, respond, interrupt, optional resume, close, and an event stream. A session SHALL NOT accept a different attempt identity. Invariants: INV-DISPATCH-002; new INV-CONTRACT-001 (session identity isolation).

#### Scenario: Two instances of one driver
- **WHEN** two instances of one driver start sessions for different lanes
- **THEN** instance configuration and session handles remain distinct and events carry the originating taskId, attemptId, generation, laneId, instanceId and connection epoch
- **AND** attempting to send through one session with the other's identity yields a typed refusal and no agent write

### Requirement: Honest capability and readiness declarations

Drivers SHALL declare tested versions, resume, cancel, structured questions, approval coverage by action class, own-sandbox support, outer-sandbox compatibility, config-isolation policy and whether tool denial ends a turn. Unsupported or unknown capabilities SHALL NOT be emulated or shown as enforced. Invariants: INV-ADAPTER-002, INV-AUTHZ-008.

#### Scenario: Missing capabilities and untested version
- **WHEN** a driver lacks resume or a detected version is outside its tested set
- **THEN** resume returns unsupported without a write, and version status is untested until a recorded owner opt-in is supplied for that exact version
- **AND** unsupported coverage remains visible at dispatch even after opt-in; uncertain permissions go to the owner through authorization

#### Scenario: Agent not available
- **WHEN** discovery cannot locate the configured executable or the CLI reports no login
- **THEN** the instance reports not_installed or not_logged_in without inspecting the agent's credential files and without starting a task

### Requirement: Typed normalized events

Sessions SHALL emit the event variants in the design's event table with stable origin and source identity. Item, turn, message and request identities SHALL remain distinct. Events SHALL convey observations rather than marking tasks accepted or done. Invariants: INV-DISPATCH-001, INV-DISPATCH-002, INV-DISPATCH-005; new INV-CONTRACT-002 (lossless event identity).

#### Scenario: Normalized lifecycle
- **WHEN** a script emits start, message deltas/completion, item start/completion, a request/resolution, a question, plan, usage, turn completion, session error and process exit
- **THEN** both fake modes expose the corresponding discriminated event variants with matching origins and source order
- **AND** turn completion and item completion stay separate facts, and neither produces task.done

### Requirement: Request keys preserve connection and wire identity

An approval or question SHALL use requestKey scoped to laneId, connEpoch and typed wire requestId, with separate optional itemId, threadId and turnId. Numeric and string IDs SHALL remain distinct. Replayed source records SHALL preserve identities; a new connection SHALL use a new epoch. Invariants: INV-APPROVAL-001, INV-APPROVAL-002, INV-CONTRACT-002.

#### Scenario: Collisions and replay
- **WHEN** requests use numeric 0, string "0", or the same ID in another lane/epoch, including two requests for one item
- **THEN** they have distinct requestKeys while replaying the same journal record preserves its original requestKey and source record identity
- **AND** consumers can deduplicate replay without conflating requests by itemId

### Requirement: Responses carry current authorization context

Respond and send SHALL require attempt identity and the caller's current effect context, including outboxId, claimEpoch, mandate version and request preconditions where applicable. The adapter SHALL encode a supplied decision only; it SHALL NOT create grants or widen scope. Uncertain or incomplete authority SHALL return to authorization and the owner. Invariants: INV-OUTBOX-004, INV-APPROVAL-002, INV-AUTHZ-003.

#### Scenario: Late answer after clear or new generation
- **WHEN** a request is cleared or the caller supplies an old generation, epoch or request state
- **THEN** response delivery is refused without a wire write, preserving the requestKey for a superseded audit result
- **AND** the adapter does not choose a replacement request or silently retry

### Requirement: Interrupt and resume do not imply outcome recovery

Interrupt SHALL target the active turn and distinguish submission from terminal observation. Resume SHALL require an explicit caller instruction and advertised support. Neither close, EOF nor resume SHALL imply a successful interrupted or unknown turn. Invariants: INV-OUTBOX-002, INV-DISPATCH-003.

#### Scenario: Disconnect after send
- **WHEN** the transport closes after a once-class turn or answer may have been sent
- **THEN** the session reports loss with its last known lifecycle state and does not resend
- **AND** only the owner/recovery policy decides the unknown outcome; explicit resume cannot reuse an old request epoch

### Requirement: Lane control port
The contract SHALL define the lane control port every session receives from its lane: `agentRealPath` (the agent executable's real path pinned at lane start) and `killCommandTree()` (terminate the processes the agent started for commands, leaving the agent process and its stdio alive, and report what was killed). Adapters SHALL use only this port to reach the lane's processes; capability `lane-host` implements it and the fakes provide a scripted implementation.

#### Scenario: Cancel fallback through the port
- **WHEN** an adapter's cancel sequence still sees a command process after its own interrupt and clean steps
- **THEN** it calls `killCommandTree()` on the session's lane control port, receives the killed process count, and the agent session stays open

#### Scenario: Pinned path is read-only
- **WHEN** an adapter reads `agentRealPath` twice during one session while the executable on PATH changed in between
- **THEN** both reads return the path pinned at lane start

### Requirement: In-process and stdio fake parity

The testkit SHALL offer scripted in-process sessions and stdio fake processes with equivalent observable events, replies and failures. Both SHALL support controlled approval, delay, disconnect, malformed input, duplicate source delivery and exit. Defaults SHALL invoke no real agent, Keychain or nonlocal network. New invariant: INV-FAKEAGENT-001 (isolated deterministic fakes).

#### Scenario: Reordered reply and exit
- **WHEN** the same script schedules an approval, a withheld response, interrupt and EOF through injected scheduling in each mode
- **THEN** both runs produce the same normalized trace and write expectations without wall-clock sleeps or polling
- **AND** a real-agent spawn attempt fails the isolation gate even if its error is caught

### Requirement: Versioned replay is strict and offline by default

NDJSON replay SHALL consume versioned, ordered fixtures with declared CLI/schema versions, directions and expected outcomes. Missing fixtures, mismatched outbound messages, malformed records and secret-bearing recording input SHALL fail. Recording SHALL require an explicit separate mode and never occur in CI or as fallback. New invariant: INV-FAKEAGENT-002 (no implicit recording).

#### Scenario: Missing fixture and unsafe recording
- **WHEN** a replay names a missing fixture or a record-mode input fails the injected pattern/exact-value scanner
- **THEN** the run fails with a redacted error and creates no fixture, launches no real agent and makes no network request

#### Scenario: Transport chunking differs
- **WHEN** an NDJSON frame is split across UTF-8 bytes or several frames arrive in one read
- **THEN** stdio replay preserves complete frame order and checks the same expectations as in-process replay

### Requirement: Critical errors

The contract suite MUST catch cross-lane answers, lost request identity, unsupported-mode emulation, agent self-report acceptance, implicit real I/O, leaked fixture secrets and automatic resend of an unknown once effect. Any such violation SHALL fail acceptance. Invariants: INV-CONTRACT-001/002, INV-FAKEAGENT-001/002, INV-OUTBOX-002, INV-CRED-001.

#### Scenario: Negative controls
- **WHEN** a test deliberately substitutes another epoch's request, enables unsupported resume, omits a fixture or repeats an uncertain send
- **THEN** a concrete assertion fails for each substitution; swallowing an isolation error cannot make the suite green

### Requirement: Acceptance metrics

Acceptance SHALL report passed/total cases for both fake modes, event coverage, identity collisions, capability refusals and isolation failures. Targets SHALL be 100% required cases passing and zero critical errors. Historical baseline fields SHALL be reported separately from protocol results. Invariants: INV-CONTRACT-001/002, INV-FAKEAGENT-001/002.

#### Scenario: Contract acceptance report
- **WHEN** the suite runs randomized with each changed test repeated 10 times
- **THEN** it reports 15/15 event variants exercised per mode, all declared refusal cases passing, zero unexpected writes and zero real-I/O calls
- **AND** it cites baseline statusPolls.manualPolls = 55, statusPolls.scheduledStatusCommands = 637 and relays.decisionRelays = 42 without claiming those workflow counts have already improved
