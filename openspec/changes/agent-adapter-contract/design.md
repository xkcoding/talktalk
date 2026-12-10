# Design

## Context

See `proposal.md` for motivation and `specs/agent-adapters/spec.md` for acceptance. The repository currently contains a core skeleton, protocol scaffold and isolation preload, not product adapters. S1 has a narrow Codex stdio client, not a reusable production contract. This design fixes C2's boundary without importing same-batch C1 kernel/store implementations.

First-hand inputs: `docs/architecture/overview.md` §2.5, §2.5.1, §2.6.1–2.6.4, §8.3–8.4, §10–11; ADR 0001 §4; ADR 0003 §2.4; `spikes/s1-core-runtime/src/codex-client.ts`; `packages/testkit/src/preload.ts` and `src/isolation/{env,spawn-guard}.ts`; `packages/protocol/README.md`. Architecture policy takes precedence over permissive spike shortcuts.

## Goals / Non-Goals

**Goals:** a small TypeScript interface that preserves observable facts; reusable fake/replay conformance; no implicit I/O or authorization.

**Non-Goals:** public wire-schema ownership, concrete CLI spawning, store migrations, concrete authorization or redaction imports, or a general workflow engine. No new stack decision: ADR 0001 already applies.

## Decisions

### Driver, instance and bound session

Use one driver per dialect; instance data records executable path, detected/tested version, model/options and declared isolation/coverage. A session captures immutable `{taskId, attemptId, generation, laneId, instanceId, connEpoch}` and optional vendor thread identity. Discovery returns readiness facts rather than mutating tasks.

The callable contract is `discover`, `capabilities`, `start`, then `send`, `respond`, `interrupt`, `resume?`, `close` and an ordered async event stream. `send` is a new-turn operation; active-turn steering is not exposed. Typed results distinguish unsupported, invalid_origin, not_ready, busy, transport_lost and protocol_error. Local write acceptance is not remote acknowledgement. `close` stops the transport; it is not task cancel or proof of successful work.

Alternative: one generic Execute returning terminal text. Rejected because it erases pending requests and resume/interrupt evidence. Alternative: exposing raw vendor RPC in dispatch. Rejected because C11/C13 would acquire dialect-specific identity rules. Source: overview §2.5 and S1 client direction routing.

### Event envelope and fifteen variants

All events have origin, an injected-clock observation timestamp, and source identity. Journal-backed records retain `(laneId, journalOffset, connEpoch)`; an in-process fake uses a deterministic script-record identity. Do not manufacture new source IDs during replay. Redacted vendor detail can accompany an event but cannot drive authorization without a typed action.

| Variant | Required payload beyond origin/source |
|---|---|
| session.started | sessionId, threadId when supplied, readiness/capabilities |
| session.resumed | sessionId, threadId, new connection epoch |
| turn.started | threadId when supplied, turnId |
| message.delta | message/item identity, turnId, delta |
| message.completed | message/item identity, turnId, complete safe content |
| item.started | itemId, turnId, kind, known detail |
| item.completed | itemId, turnId, status, known outcome |
| request.opened | requestKey, method, kind, action, itemId/threadId/turnId when available, optional availableDecisions |
| request.resolved | requestKey, resolution answered/cleared/ambiguous, delivery evidence reference |
| question.asked | requestKey, question IDs/options, itemId/turnId when available |
| plan.updated | turnId, ordered steps and statuses |
| usage | turn/thread identity, counters with unknown fields absent rather than fabricated zero |
| turn.completed | turnId, completed/failed/interrupted status, safe error if supplied |
| session.error | typed code, affected identity, safe detail, recoverability fact |
| process.exited | exit code or signal, last known active turn/open items |

The two additions to overview's thirteen variants, session.resumed and turn.started, expose lifecycle observations already required by its session contract; C0 receives their shared type needs before apply. Item statuses stay a tagged vendor/normalized value rather than converting declined to successful. Question events do not also create an approval for the same request. Resume history is marked historical, not emitted as new turn-start or request-open work.

### Durable request identity and write fencing

`requestKey` is a structured tuple, never naive delimiter concatenation: `{laneId, connEpoch, requestId: {type: number|string, value}}`. Vendor itemId and approvalId are separate metadata. The transport supplies the epoch; the adapter cannot infer it from a thread ID. Numeric IDs must be safely representable; otherwise reject rather than round them into another request.

Outbound context includes outboxId, claimEpoch, attempt identity, task/mandate versions, and requestKey/current request version for responses. A caller-injected send port performs the final check and serializes writes; the adapter also rejects obvious origin mismatches. C2 defines the obligation, not a second outbox or policy engine. C8 persists/reconstructs its mapping through supplied ports; C13 determines owner-visible approval states. Source: overview §2.2, §2.5.1, §2.6.3. Alternative: itemId as request key or a callback closure. Rejected because neither survives reconnect and both conflate multiple callbacks for one item.

### Fake and NDJSON contract

Put scripts, tests, fake process entrypoint and replay code under `packages/testkit/src/agents/**`. Use existing Bun/testkit facilities; add no dependency. Clocks, scheduling, IDs and byte chunks are injected structurally through ports, avoiding a dependency on C1's kernel implementation.

Fixture name: `<agent>-<scenario>-<cliVersion>.ndjson`. First line: formatVersion, agent, cliVersion, protocol fingerprint, scenario, provenance (`synthetic` or `recorded`) and redaction rule revision. Following records have strictly increasing ordinal, direction (`client-to-agent`, `agent-to-client`, or control), connection epoch, optional relative logical time, and one envelope/control observation. Expected normalized events are explicit records or a paired expectation file; transport byte chunks are a replay option, not a mutation of recorded protocol values.

Replay checks all outbound envelopes, all expected events and end-of-script exhaustion. Only declared volatile fields can be normalized, with a bijection preserving identity relations; never wildcard request IDs, decisions or action scope. In-process mode bypasses byte I/O; stdio mode uses a local Bun fake child with an explicit scrubbed env. A scheduler-controlled handshake drives it, not sleeps or polling. EOF, partial frames and malformed JSON are deliberate script controls.

Record mode is a distinct explicit entrypoint; CI refuses it. It receives an injected scanner, refuses unsafe captures, and writes only sanitized fixtures through a confined sink. C2 supplies a synthetic scanner for harness tests; C3's production scanner is wired later by the consumer. It cannot silently claim a no-op scanner as credential-safe. Missing fixtures always fail, even if a real CLI exists on PATH. Source: ADR 0003 §2.4; testkit isolation guards.

### Interfaces and ownership

| Capability | Contract expected or offered |
|---|---|
| protocol (dependency) | Typed IDs, errors and state vocabulary; shared event-origin/request-key types and new invariant registrations supplied through C0 |
| codex-adapter (consumer) | Implements the dialect, pin and request mapping; receives injected journal/read/write ports and the lane control port (`agentRealPath`, `killCommandTree()`) |
| lane-host (integration peer) | Redacted frames with stable offsets/epochs, exit observations, fenced write receipts; implements the lane control port defined here (C7 depends on C2, both earlier than or equal to batch 1.2); no direct C2 import of C7 implementation |
| dispatch / decision-relay (consumers) | Current-attempt and outbox preconditions; completion verification and approval state decisions remain theirs |
| credentials (later composition) | Required scanner/redactor port; fakes use synthetic values only |

New invariants, registered by C0 (`protocol-states-and-wire` design D9) under these ids (format `INV-<AREA>-NNN`): INV-CONTRACT-001, INV-CONTRACT-002, INV-FAKEAGENT-001, INV-FAKEAGENT-002. Existing IDs are cited in the spec, not redefined here. C0 alone edits the registry; C2 tests live within its owned paths.

## Risks / Trade-offs

- A generic contract can conceal dialect gaps → explicit coverage flags and typed unknowns; never emulate an absent permission mode.
- Recording can touch private histories → explicit opt-in only, no default real agent, temporary test homes and no foreign-directory reads.
- Duplicate events can be legitimate observations → deduplicate logical effects by source/request identity in consumers, not by dropping all repeated method names.
- Scripted tests are not real-task evals → report protocol counts separately; C16 and step 07 own the real-task cohort and held-out set.

## Migration Plan

After step-05 sign-off and C0 merge, add the interface and fakes within owned paths; validate consumers against the conformance suite. There is no deployed data migration. Rollback removes registration/use by a later integration change; never silently switch a real session to a fake. No governance change is requested.

## Open Questions

None for the owner beyond acceptance sign-off. The lead must coordinate the listed C0 types/registry entries before apply; an incompatible C0 interface is a prerequisite failure, not permission to edit shared files from this change.
