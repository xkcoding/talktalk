# Spec Delta

## Purpose

Connect the owner shell and trusted lane hosts to the core through separate authenticated local channels, delivering committed snapshots and live changes without exposing owner authority to lanes.

## ADDED Requirements

### Requirement: Owner transport uses a protected Unix socket

The owner endpoint SHALL be a Unix socket in the app control directory, with 0700 containing directories and 0600 socket/token permissions owned by the effective owner UID. The WebView SHALL reach it only through Tauri IPC and the Rust host. There SHALL be no TCP or loopback WebSocket listener or fallback. Invariants: INV-TRANSPORT-001, INV-SEC-001.

#### Scenario: Startup and unsafe paths
- **WHEN** the transport binds its configured control path
- **THEN** it verifies ownership/modes and rejects symlinks, foreign-owned entries, regular-file collisions and a socket path of 104 or more UTF-8 bytes before listening
- **AND** an existing live socket is never unlinked; failure produces a typed startup error and opens no alternate listener

### Requirement: Owner handshake verifies peer and token

Owner authentication SHALL require kernel-derived peer UID/PID, a successful non-sandboxed peer check and a valid owner token. Client-declared role/UID/PID SHALL confer no authority. Missing, mismatched or indeterminate evidence SHALL reject before commands or snapshots. Invariants: INV-TRANSPORT-001, INV-SEC-001.

#### Scenario: Rejection matrix
- **WHEN** a peer has another UID, a missing/wrong/expired token, a sandboxed PID, or unavailable peer inspection
- **THEN** the connection receives no application rows and invokes no command handler, even if hello claims to be the owner
- **AND** diagnostics omit token bytes and direct the authenticated shell/startup caller to owner repair rather than relaxing checks
- **AND** a failed native startup self-probe raises typed `unsupported_peer_check` to the startup caller and closes its binding
- **AND** concurrent foreign connections cannot overwrite the self-probe result; the production API cannot replace native peer inspection

### Requirement: Lane-helper ingress is a separate authority

The lane-helper endpoint SHALL be the overview's lane-host socket at run/lanes.sock, distinct from the owner socket and per-lane tt.sock. It SHALL bind a verified peer and per-lane host token to one lane/attempt/generation, admit only the declared lane-host operations, and reject owner commands. Invariants: INV-SEC-001, INV-DISPATCH-002, INV-DISPATCH-009.

#### Scenario: Token confusion and forged lane identity
- **WHEN** a lane host uses an owner token on the helper endpoint, a helper token on the owner endpoint, or another lane's tuple
- **THEN** ingress refuses the operation and emits only a redacted rejection record backed by a rate-limited durable store audit
- **AND** valid helper credentials cannot accept a task, answer owner approvals, widen a mandate or subscribe to another lane's data

### Requirement: Protocol negotiation gates all service

hello SHALL authenticate the connection and negotiate protocol major before welcome, subscribe or command handling. An incompatible major SHALL return a typed version-mismatch error with supported version metadata and close without partial service. Invariant: INV-PROTOCOL-004.

#### Scenario: Version mismatch and premature command
- **WHEN** a client supplies an incompatible major or sends a command before successful hello
- **THEN** no command executes and no snapshot is exposed; the client receives only the applicable safe handshake error

### Requirement: Snapshot and live stream share a committed cut

A subscription SHALL first receive a complete snapshot of its authorized topics with asOf and audit-sequence watermark, then all relevant commits after that cut in order. It SHALL emit no uncommitted or rolled-back rows. Deletes SHALL be represented explicitly. Invariants: INV-TRANSPORT-002, INV-STORE-005; new INV-TRANSPORT-003 (atomic snapshot handoff).

#### Scenario: Commit during snapshot construction
- **WHEN** a transaction changes several subscribed rows or deletes one while a snapshot is being assembled
- **THEN** its complete committed result appears either in the snapshot or in later changes, with no missing row or duplicate logical update
- **AND** a transaction rolled back at the same boundary is absent from both

#### Scenario: Filtered sequence gaps
- **WHEN** audit records for unsubscribed entities cause a jump in sequence numbers
- **THEN** the stream preserves correct ordering without inventing a missing row or treating every nonconsecutive audit number as data loss
- **AND** multiple row changes associated with one commit are not dropped as duplicates of one another

### Requirement: Reconnect replaces stale state with a fresh snapshot

Every reconnect or subscription reset SHALL obtain a fresh complete snapshot and replace the subscribed cache before applying live changes. The transport SHALL not require durable audit replay. Old connection frames SHALL not contaminate the new subscription. Invariants: INV-TRANSPORT-002, INV-TRANSPORT-003, INV-PROTOCOL-002.

#### Scenario: Disconnected client misses updates and deletes
- **WHEN** a client disconnects, rows change or disappear, and it reconnects
- **THEN** its new snapshot matches current committed rows and removes stale deleted rows
- **AND** shell connection state remains shell-owned; actions requiring fresh data stay inactive until snapshot installation, and reconnect itself sends no business command

### Requirement: Command ingress preserves durable receipts and authority

Authenticated commands SHALL carry commandId and schema-valid arguments into core-store with a server-derived actor. A result SHALL follow commit; replaying the same ID and payload SHALL return its original receipt. ID reuse with different intent SHALL fail. Authorization remains domain-owned; uncertainty SHALL go to the owner without a transport-granted scope expansion. Invariants: INV-STORE-001, INV-AUTHZ-003, INV-OUTBOX-002.

#### Scenario: Result lost after commit
- **WHEN** a connection closes after command commit but before the result arrives and the client resubmits the identical commandId/payload
- **THEN** the original receipt is returned and no second effect is created
- **AND** submitting that ID with another payload returns conflict; an unknown external effect is not re-executed by reconnect logic

### Requirement: Token lifecycle stays outside ordinary data flow

Owner and helper tokens SHALL have separate audiences, be unguessable, compare without value-dependent early exits, and never enter URLs, argv, WebView state, journals or general logs. Helper tokens SHALL be scoped/revoked by lane lifetime. Invalidated authentication SHALL close affected connections. Invariants: INV-TRANSPORT-001, INV-CRED-001.

#### Scenario: Revoked helper or rotated owner token
- **WHEN** a helper registration is revoked or the owner token is deliberately rotated
- **THEN** affected active connections lose authority and old tokens cannot reconnect
- **AND** another lane's valid registration remains independent; a core restart alone does not rotate helper tokens or kill running lanes

### Requirement: Presence frames are delivered per connection
The transport SHALL accept `presence` frames only from `shell` clients in `full` mode (others get non-fatal `not_permitted`), SHALL write no receipt or audit row for them, and SHALL deliver each one with its connection id to a registered presence sink, followed by a disconnect notice when that connection closes. The sink is wired at module registration (capability `slice1-acceptance`); this change does not depend on capability `attention`.

#### Scenario: Presence then disconnect
- **WHEN** an authenticated shell sends `presence{focused: true, visible: [{entity: "approval", id: A}]}` and later its connection closes
- **THEN** the sink receives that frame with the connection id and then a disconnect notice for the same id, and no command result is sent

### Requirement: Bounded ingress and subscription failure

The transport SHALL bound frame size, handshake duration and subscription queues. Malformed/oversized input SHALL fail safely. Queue overflow SHALL disconnect with a resnapshot-required condition instead of silently dropping lifecycle or approval changes. General wire payloads SHALL be redacted/refs-only. Invariants: INV-CRED-001, INV-TRANSPORT-003.

#### Scenario: Slow consumer and malformed frame
- **WHEN** a peer exceeds the pre-hello 64 KiB limit or the post-hello C0 frame limit (owner 1 MiB, lane-helper 16 MiB, including the encoded envelope), fails hello within 5 seconds of injected monotonic time, or exceeds a 1024-frame/8 MiB change queue
- **THEN** that connection closes with the applicable typed error, no raw payload is logged, and other clients continue
- **AND** the slow client can recover only through a new full snapshot, not an incomplete continuation

#### Scenario: Owner decision waits while lane observations continue
- **WHEN** a validated lane.tt ask waits for an owner response
- **THEN** following journal, write-result and exit observations remain deliverable in order, including journal acknowledgements
- **AND** at most 32 unsettled calls per lane are tracked by callId across reconnects; duplicate active IDs receive conflict and excess calls receive unavailable with tt_inflight_limit
- **AND** ask timeoutMs, or a 24-hour default, fences late work and replies; timing out does not free a still-unsettled hook slot

#### Scenario: Reconnect during unfinished tt calls
- **WHEN** a helper connection closes or is replaced while tt hooks are unfinished
- **THEN** each hook's AbortSignal is aborted and late old-connection replies are suppressed
- **AND** running hooks retain their lane reservations until settlement, so reconnect cannot obtain a new 32-call budget and a resent in-flight callId never invokes a second hook
- **AND** queued work from the closed connection is cancelled before invocation; another lane retains an independent budget

#### Scenario: Reports precede lane completion
- **WHEN** report(progress), report(ready) or artifact.add, and lane.exited arrive in that order
- **THEN** non-ask operations complete in arrival order before exited is delivered, even when later work could finish first
- **AND** an ask runs beside that per-lane serial queue without waiting for non-ask completion

### Requirement: Critical errors

Acceptance MUST fail for owner impersonation, cross-lane ingress, an insecure fallback listener, leaked tokens/secrets, uncommitted state exposure, a missed snapshot-boundary change, or duplicate effects caused by command reconnect. Invariants: INV-SEC-001, INV-TRANSPORT-001, INV-TRANSPORT-002, INV-TRANSPORT-003, INV-STORE-001, INV-CRED-001.

#### Scenario: Security and handoff negative controls
- **WHEN** peer checks are bypassed, an actor is taken from client payload, or a commit is deliberately omitted at the snapshot boundary
- **THEN** the relevant test fails with a concrete assertion; a successful ordinary connect cannot substitute for the negative matrix or the S4 real-sandbox integration gate

### Requirement: Acceptance metrics

Acceptance SHALL report passed/total auth, handshake, reconnect, receipt and snapshot-interleaving cases. Targets SHALL be zero unauthorized deliveries, zero missing/rolled-back rows, zero duplicate effects and 100% declared scenarios passing. Invariants: INV-TRANSPORT-001 through INV-TRANSPORT-003, INV-PROTOCOL-004.

#### Scenario: Transport report with concurrent lanes
- **WHEN** randomized deterministic tests exercise all boundary cases with 15 concurrent synthetic lane identities and repeated reconnects
- **THEN** every identity remains isolated, every recovered topic equals the store snapshot, and changed tests pass 10 repetitions
- **AND** the report cites baseline parallel.allAgentSessions.maxPerDay = 15, statusPolls.manualPolls = 55 and statusPolls.scheduledStatusCommands = 637, without equating those sessions to a measured lane concurrency limit or claiming achieved workflow savings

### Requirement: Helper validation is read-only

Helper authentication and per-frame revalidation SHALL use committed read-only snapshots, not writer transactions.

#### Scenario: Store write failure
- **WHEN** the store enters read_only mode while an unchanged helper registration remains committed
- **THEN** the helper remains authenticated and may reconnect without acquiring a write transaction
- **AND** the internal verifier topic cannot be subscribed to through the wire protocol

### Requirement: Native admission is bounded before hello

Owner and helper listeners SHALL share a process-wide maximum of 128 client sockets, including unauthenticated and closing sockets. Failed kernel peer inspection SHALL reject at accept before creating ingress state or a hello timer.

#### Scenario: Connection saturation and unknown peer
- **WHEN** a 129th client connects across the two endpoints or kernel peer inspection fails
- **THEN** the accepted socket closes without application frames and without allocating an ingress session
- **AND** a slot is released only when its socket closes
- **AND** cap rejection is audited as connection_limit, distinct from unauthorized; ring eviction does not erase committed rejection audits

#### Scenario: Permanent subscription and row limits
- **WHEN** a connection requests a 17th subscription or a projected row exceeds the owner frame limit
- **THEN** the extra subscription receives non-fatal, non-retryable `invalid_args` with `subscription_limit`, while the existing subscriptions remain active
- **AND** an oversized row fails only its subscription with non-fatal, non-retryable `frame_too_large`; the connection and other subscriptions remain active, and neither permanent limit advertises resnapshotRequired
