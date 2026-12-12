# Design

## Context

See `proposal.md` and the capability spec. ADR 0001 §4 was amended on 2026-12-10: shell WebView → Tauri IPC → Rust host → owner Unix socket. Earlier overview phrases saying this amendment is "proposed" are stale; no loopback WebSocket is an option. Core transport is not yet implemented.

First-hand design inputs: amended ADR 0001 §4; overview §2.2, §2.6.1–2.6.3, §2.14, §8–10, §11.2, §12.1 Q17; `design/system/states.md` §1/§6.3 and `status.json` core states; ADR 0003 §2.4; `packages/protocol/README.md`; current testkit Unix/loopback isolation guard. S4 must supply actual macOS peer-inspection and sandbox-probe evidence; its intended result is not a verified fact.

## Goals / Non-Goals

**Goals:** separate authenticated principals, no pre-auth data, consistent snapshot/live cut, current-state reconnect, durable command receipts.

**Non-Goals:** building the Rust bridge, C0 schemas, C1 transactions, C7 sandbox/journal, C6 daemon singleton, or a reusable remote gateway. No new ADR decision.

## Decisions

### Two core sockets, three distinct roles

| Endpoint | Principal and allowed operations | Ownership |
|---|---|---|
| control-dir/run/core.sock | owner: authorized topic subscribe and schema-valid owner commands, still domain-gated | C5 server; C4 Rust client |
| control-dir/run/lanes.sock | lane host: register/reconnect its existing registration, deliver redacted journal/exit observations, exchange offsets/leases/fenced write results | C5 server; C7 client |
| lane-runtime/laneId/tt.sock | untrusted lane: own report/ask/artifact only, never owner commands | entirely C7, not this listener |

"Lane-helper" in ADR 0001 and "lane-host" in the overview name the same core endpoint, not tt.sock. Resolve the principal from the endpoint and verified registration; ignore client actor claims. An owner socket is not a bypass around domain authorization: an explicit owner action and current scope/preconditions still matter. Uncertainty goes to the owner, never a new transport permission.

Alternative: one socket with a client role string. Rejected because a role field is not authority and broad handlers invite escalation. Alternative: TCP token API. Rejected by the amended ADR and same-UID lane threat. Sources: overview §2.6.2/§2.14, RC1.

### Bind, peer checks and token handling

Create/check the app-owned directory chain before listening; reject symlink traversal, ownership/mode mismatch and non-socket collisions. UTF-8 socket paths must fit in 103 bytes plus terminator. Bind under restrictive umask, verify 0600, and refuse to unlink a live endpoint. A stale socket is removable only after the daemon's single-instance ownership and endpoint liveness check establish it belongs to this app instance; otherwise return an actionable collision. C6 owns the singleton, C5 consumes its acquired-bind authorization.

Peer inspection uses kernel-provided UID and LOCAL_PEERPID, with a macOS adapter for sandbox status based on the S4-proven approach. Do not assume a generic sandbox_check result distinguishes every profile correctly. Unknown inspection fails closed; the owner sees a typed unsupported-peer-check/startup condition. S4 may establish a supported implementation, but cannot silently weaken the spec to UID-only. This deliberately makes overview §2.6.2's optional path-only fallback ineligible for this acceptance bar unless the owner signs a spec revision. Path denial is still the primary lane isolation rule; peer rejection is required defence in depth.

Owner token: 32 random bytes from the secure platform source, atomically created/read as 0600 under the protected run directory, separate from credential values. It is a local transport authenticator, not an external service credential; its control-file placement follows overview §2.14. It is consumed by the Rust host and never exposed to WebView JS. Helper tokens are equally random but audience-bound to a registered `{laneId, attemptId, generation, host identity}`. Store only a verifier and registration metadata through core-store; pass the raw token to the trusted host in memory at spawn, never into the agent env. Keep registration across core restart; revoke at attempt terminal/explicit host replacement. A new host receives a new token. Owner-token rotation is explicit and invalidates existing owner sessions; normal restart does not rotate tokens.

Only hello authentication bytes may contain transport tokens. No message logger, error echo or receipt captures hello payloads. Comparison uses equal-length fixed-size values with constant-time comparison. Check expiry/revocation on ingress and close affected connections. Same UID plus token protects against accidental peers, not a compromised unsandboxed owner process; that is outside the lane threat model. Sources: overview §2.14 and INV-SEC-001.

### Framing, handshake and command ingress

Use C0's length-bounded NDJSON frames over Unix streams. The server waits at most 5 seconds of monotonic injected time for hello; C0 is authoritative: pre-hello ingress is limited to 64 KiB; after successful hello, limits are 1 MiB for owner and 16 MiB for lane-helper, including the encoded envelope. Decoding stops at each newline before selecting the next limit, including when hello and journal share one read. Authentication and protocol major must both succeed before welcome. Authentication errors reveal no version/state to unauthorized peers. Compatible minor extensions follow C0 schemas, not ad-hoc acceptance of privileged fields.

Command handler input is `{commandId, name, args, actor: verifiedPrincipal}`. core-store persists a canonical payload fingerprint with the receipt; identical duplicate intent returns the receipt and changed intent under the same ID returns conflict. Result is emitted only after commit; connection loss cannot cancel a committed command. C5 never retries a once effect. General arguments and results are schema-checked refs/redacted content; the dedicated credential input described by C3 is a separate nonpersistent handler and is not part of this general message router. C16 composes that explicit handler, if needed, without putting value-bearing data through receipts/streams.

Alternative: a transport-local dedup cache. Rejected because it disappears on reconnect/restart and cannot prevent duplicate effects. Source: overview §2.2/§8.3.

### Snapshot/live handoff without durable log replay

Consume a core-store port `openCommittedView(topics)` that atomically captures `{rows, asOf, seq}` and registers post-cut changes, or an equivalent single-writer barrier. Its snapshot is materialized under one committed read view. The transport buffers only committed events after the cut while sending the snapshot, then drains them in commit order. Abort the subscription if that bounded buffer overflows. A reconnect always starts a new subscription generation and complete snapshot; no `sinceSeq` audit replay contract is exposed.

Rows are current-state projections; changes include explicit delete tombstones. Global audit seq is an ordering watermark, not a contiguous per-topic counter. Deduplication uses a change identity that distinguishes rows within the same transaction: `(seq, entity, id, rowVersion, operation)` unless C0/C1 guarantee a distinct seq per emitted row. Never discard all frames with equal seq while dropping their other rows. C0 must specify one of these representations before apply; this change requests the tuple representation and records it as an interface assumption. The store port must give immutable committed row images, not lazily read the newest rows after the event.

Snapshot installation replaces the topic cache, including removals, before accepting changes from that new subscription. A generation/token on the local stream prevents late old-connection frames from modifying it. `core.connected/reconnecting/disconnected` remains shell-owned; the server supplies facts only. Queue bound: at most 1024 change frames and 8 MiB encoded bytes per subscriber; exceed either → typed resnapshot-required disconnect. Snapshot frames may be chunked under the same framing limit with a begin/end marker; incomplete snapshots are never installed. The row watermark remains the cut even if newer transactions commit during delivery.

Alternative: build projections from the audit log on reconnect. Rejected by architecture RA2; this capability needs a current-state snapshot, not event sourcing. Alternative: query first and attach the listener later. Rejected because a commit in between disappears. Sources: overview §2.2/§2.14, INV-STORE-005.

### Dependency interfaces and ownership

| Capability | Required interface |
|---|---|
| protocol (C0 dependency) | hello/welcome/command/result/snapshot/changed schemas, typed errors, topic authorizations, actor variants, tombstones, snapshot chunk boundaries, change identity and protocol major |
| core-store (C1 dependency) | Atomic committed snapshot/subscription port, immutable committed row images, receipt lookup/commit with payload conflict, helper registration verifier persistence |
| shell-foundation (C4 peer) | Rust holds owner token, bridges Tauri commands/channels, installs snapshots, owns stale UI; no direct WebView socket |
| lane-host (C7 peer) | Host registration/token and process identity, redacted journal offsets, lease/epoch-fenced writes, tt authorization; no owner token |
| daemon-lifecycle (C6 consumer) | Bind ownership/single-instance proof, control path, startup errors and cleanup coordination |
| credentials / slice1-acceptance | General payload sanitizer port and dedicated secret-path composition; C5 never serializes a value-bearing handoff |

Only C0 edits the invariant registry: INV-TRANSPORT-001, INV-TRANSPORT-002, INV-PROTOCOL-004 and new INV-TRANSPORT-003. C5 tests and macOS peer adapters stay under `apps/core/src/transport/**`; S4 real-sandbox probes remain C7-owned. No shared root scripts or package changes are part of C5.

## Risks / Trade-offs

- Rejection audits share the store writer; an audit I/O error moves the store to read_only despite the one-batch-per-second rate limit.
- F10 remains the accepted PID-reuse residual risk: numeric UID/PID checks do not prove audit-token process identity; no audit-token protection is claimed.

- sandbox_check classification is unproven → fail closed; S4 is a release integration gate, no path-only fallback.
- Snapshot read duration can create backlog → bound queues and restart a complete view instead of dropping changes.
- Multiple changes can share a watermark → typed change identity; this must be settled with C0/C1 before apply.
- Native peer checks differ from unit fakes → fake matrix plus explicitly authorized macOS Unix-socket/real-sandbox integration evidence; do not call the latter passed from fake results.

## Migration Plan

After owner sign-off and C0/C1 merge, implement local server modules and test them using temporary roots and Unix sockets. C6/C16 register listeners later. There is no existing production transport to migrate. Rollback closes these endpoints and leaves state intact; clients show disconnected rather than switching transport. No governance edit is made.

## Open Questions

No new transport preference is required; Q17 is already accepted. S4 must resolve the peer-check implementation. C0/C1 must accept the explicit snapshot/tombstone/change-identity interface before apply; otherwise return a concrete interface amendment rather than editing their owned files.

## Review correction: helper read isolation

Helper records use the internal store topic `internal.transport.helpers`.
`HelperRegistry.read` selects the registration from `Store.snapshot` on the read
connection; it never enters the writer or changes store health. Committed record
notifications revoke sessions, including terminal observer deletes. This is not a
C0 topic: ingress topic authorization rejects it, and no generic verifier record
projection exists. Source: `store/reads.ts`, `registry.recordKindsForTopic`, and
C0 `invalidTopics`. The earlier no-topic registration prevented read-only lookup.

## Review correction: native peer startup gate

Before serving application frames, each endpoint connects a local probe and runs
the same socket-descriptor and kernel peer inspection adapter used for clients.
It must identify this process and effective owner UID as non-sandboxed. Failed
FFI setup, unavailable descriptor inspection, a failed probe or its five-second
deadline closes the binding and throws `BindError.code = unsupported_peer_check`
to C6 for owner repair. No unauthenticated client receives repair internals.
The Bun `_handle.fd` dependency is tested at startup rather than assumed stable.

## Review correction: process-wide admission

Both listeners share 128 client-socket slots. Startup probes are bounded to one
per listener and do not create ingress. At accept, failed/foreign/sandboxed peer
inspection or a full budget closes the socket before a decoder or hello timer is
created. The slot remains held through output shutdown until the socket close
event, so slow readers cannot evade the cap by closing logical sessions.

## Review correction: permanent limits versus queue overflow

A 17th subscription returns scoped `invalid_args/subscription_limit` without
closing the first 16 subscriptions. A single oversized projection returns
non-fatal, non-retryable `frame_too_large/projection_limit` scoped to the failed subscription; the connection and other subscriptions remain usable. Only a transient change-queue
overflow requests a fresh snapshot; permanent limits must not create reconnect
loops. Server error delivery respects the fatal flag for scoped refusals.

## Residual risk: PID reuse

Review finding 10 takes the owner's explicitly permitted documentation fallback;
**PID reuse is not fixed by this change**. The socket's repeated UID/PID reads
identify the original connecting process numerically, while `sandbox_check(pid,
NULL, 0)` classifies the process currently associated with that PID. If the
original process exits and its PID is reused between these operations, equal
numbers do not prove equal process identity. The same limitation applies to the
helper registration's host PID. Startup self-tests and repeated reads detect
unavailable or changing values, but do not eliminate this same-number race.

The preferred mechanism is `LOCAL_PEERTOKEN` plus classification bound to that
audit token. Apple's [WebKit SandboxSPI declaration](https://github.com/WebKit/WebKit/blob/main/Source/WTF/wtf/spi/darwin/SandboxSPI.h)
exposes `sandbox_check_by_audit_token` as a variadic function with `audit_token_t`
passed by value. The installed Bun FFI type surface (`bun-types/ffi.d.ts`) and
[Bun FFI documentation](https://bun.sh/docs/runtime/ffi) provide scalar/pointer
arguments, not that aggregate-by-value ABI. No supported fixed-signature binding
was identified in the reviewed interface. Do not reinterpret the token as a
pointer, guess ABI register layout, or call variadic arguments through `bun:ffi`.
The existing S4-probed null-operation PID call passes only the fixed argument
prefix; that evidence is specific to the reviewed macOS/Bun build, not proof of
general variadic support or race freedom.

Path denial remains the primary lane barrier, followed by token audience, kernel
UID/PID and sandbox classification; unknown results still fail closed. The residual
race must remain visible in security/acceptance reports. Removing it requires a
reviewed native fixed-signature shim for audit-token classification and renewed
real-sandbox acceptance; neither a new language/toolchain nor that shim is added
under this owner-authorized fallback.

## Review correction: redacted refusal records

Each endpoint retains the latest 128 refusals in a `RejectionLog`, exposed to its
trusted startup owner. Ingress records authentication, scope and operation
refusals; accept-time rejection uses the same metadata shape. Only server time,
connection id, endpoint and a static error code are retained. No client frame,
claimed identity, token, argument or exception text is recorded. The ring is immediate diagnostics, backed by append-only `transport.rejected`
store audit entries. The first refusal starts a write; bursts aggregate counts by
fixed endpoint/code, with at most one batch per second and one write in flight.
Only the first server timestamp/connection ID and a count enter each aggregate;
no per-client map or input strings accumulate. Ring eviction cannot erase audits.
`connection_limit` is a local diagnostic code distinct from unauthorized (no C0
wire code is added). C6 closes endpoints and awaits `rejections.flush()` before
closing the store, and reports `auditFailed` if persistence failed. A crash can
lose the current rate-limited aggregation tail; committed audit entries survive.
Failed persistence never grants authority. These are not command receipts or a
new wire topic.

### Server-owned helper connection fencing

Each Authenticator owns one active connection lease per authenticated lane. A new
authenticated hello replaces and closes the previous connection, irrespective of
client-chosen connEpoch. Both lane hooks receive an opaque server connection ID
and `connection.current()` guard. C7 must check that guard immediately before a
durable mutation after an await; transport suppresses late output from superseded
connections. The five-second hello deadline includes asynchronous laneWelcome.

## Round-two correction: independent tt calls

Journal, write-result and exit observations share a per-lane serial queue with
non-ask tt operations (report, artifact.add). Only validated asks run beside that
queue, keyed by callId, with at most 32 unsettled hooks per
lane across current and replaced connections. Duplicates receive conflict; saturation receives unavailable with
`tt_inflight_limit`. Ask timeoutMs applies; absent a timeout, the cap is 24 hours.
Timeout fences the call's supplied connection guard and emits timeout, but the
slot remains reserved until the hook settles. Disconnect cancels deadlines,
aborts each hook's AbortSignal and suppresses late output. HelperConnections
retains reservations across reconnects, so resending an unsettled callId returns
conflict without invoking another hook. Queued work that has not started is
removed on abort; running hooks keep their slots until settlement even if they
ignore cancellation. Other lanes have independent budgets and callId namespaces.
The lane hook receives its signal as the third argument; C7 honors it and checks
the connection guard before durable work after awaits.
No idle disconnect is added: bounded call deadlines preserve long owner decisions
without starving journals, results, or exits.


## Round-two correction: startup probe identity

Unix streams have no local/remote port pairing. The startup self-connection sends
an unpredictable 32-byte challenge generated before bind, checked together with
kernel owner UID and this process PID. Only that challenge's connection can set
the result; other startup clients cannot overwrite it. Startup holds at most 32
pending challenge readers, each bounded to 32 bytes, and closes them all when the
five-second probe finishes. Production ServerOptions cannot supply an inspector;
only the non-reexported internal factory accepts test adapters.
