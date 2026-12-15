# Design: approval-unknown-write-outcome

## Context

See proposal.md (Why). The answer path from the owner to the agent, as composed today:

1. C13 `relay.answer` executor (`apps/core/src/app/approval/delivery/failure.ts` L91–L99) calls
   `deliver(effect, session)` (`answer/mapping.ts` L38–L64), which calls `session.respond`.
2. C8 `CodexSession.respond` (`adapters/codex/session.ts` L143–L163) queues and sends through
   `CodexResolution` (`resolution.ts`). `send` moves the request to `sending`, then calls the
   runtime's response port (`session-runtime.ts` L112–L123), which calls `CodexTransport.respond`
   (`transport.ts` L190–L197) and so `#write` (L279–L314), which calls the session's `WritePort`.
3. `WritePort.write` (`adapters/contract.ts` L184–L191) must be backed by `LaneEndpoint.write`
   (`lanes/endpoint/endpoint.ts` L257–L263). No production code does that yet: the only callers of
   `endpoint.write` are tests and the test-only crash child `dispatch/matrix-core.ts` L145.

How each layer already treats an unknown outcome:

| Layer | Unknown signal it understands | Effect |
|---|---|---|
| `WritePort` contract | a rejected promise (`contract.ts` L184–L185) | "the adapter never resends it" |
| `CodexTransport.#write` | rejection → `close("write_outcome_unknown")`, `transport_lost` (`transport.ts` L306–L309) | transport closed; server request marked `unknown` (L195–L196) |
| runtime response port | `transport_lost` → throw `response_outcome_unknown` (`session-runtime.ts` L118) | — |
| `CodexResolution.send` | a throw → `transport_lost` / `response_write_unknown`, no reopen (`resolution.ts` L165–L166); `sending` with `resolvedAt` → `ambiguous` (L167–L176) | request never `open` again |
| C13 answer executor | none: every refusal → `failed` (`mapping.ts` L61–L63) | `once` row `failed`; approval `delivery_failed` via `write_failed` |
| C13 `onUnknown` | an `unknown` row (`failure.ts` L89) | approval `delivery_failed` via `code:relay.unknown`; journal resolver may confirm later (`recover.ts`) |
| C13 `tt` executor | none: `no_lane_host` → `failed` (`questions/register.ts` L89) | question `delivery_failed` via `tt_failed` |

So the C8 chain is already correct from the `WritePort` down, provided the endpoint's unknown
outcome becomes a rejection; C13 breaks the chain at the executor.

## Goals / Non-Goals

**Goals:** an unknown lane write is never reopened, re-queued or resent without an owner command;
it reaches the owner exactly once through the existing `delivery_failed` path; the not-sent path
keeps today's behaviour; every mapping is exhaustive over a typed outcome.

**Non-Goals:** changing `LaneEndpoint` (C7); new protocol states or reasons; C11's `outbound.ts`
and `matrix-core.ts` (proposal, non-goals); composing a production session (C16, C6).

## Decisions

### D1. The endpoint contract this change depends on

From `lane-host-forward-failpoints` (C7), as decided by the owner on 2026-12-14:

```ts
export type WriteOutcome =
  | { readonly written: true }
  | { readonly written: false; readonly code: string }          // refused, or no lane host: nothing sent
  | { readonly written: "unknown"; readonly code: "outcome_unknown" }; // frame sent, connection closed before the result
```

Required properties, whatever the final literal: (a) the unknown variant is returned only when the
`lane.write` frame was sent and the connection closed before `lane.writeResult`; the
`connection === undefined` branch (L259) keeps `{ written: false, code: "no_lane_host" }`; (b) its
discriminant is not `false`, so code that narrows on `written === false` cannot absorb it; (c) the
type is exported from `endpoint.ts`. If C7 lands a different literal, task 1.1 adapts the switch in
D2; the requirements in this change do not name the literal.

For `deliver` (decided in the proposal, "Decisions recorded"), the analogous contract is
`Promise<"delivered" | "no_waiter" | "no_lane_host" | "outcome_unknown">`, with `"outcome_unknown"` returned only when
the `lane.ttReply` frame was sent and the connection closed before `lane.ttDelivery` (today L291
returns `no_lane_host` there).

Alternative: `{ written: false, code: "outcome_unknown" }`. Rejected: every existing `!written`
check (`resolution.ts` L129, L143, L162; `contract-client.ts` L89) would silently keep treating it as
not written, which is the defect. Alternative: keep one result and probe the lane journal before
deciding. Rejected for the write port: a probe needs the lane host that was just lost; C13's journal
resolver already does this asynchronously after reconnect (`recover.ts`), which is the right place.

### D2. C8: an exhaustive `WritePort` over the lane endpoint

New `apps/core/src/adapters/codex/lane-write-port.ts`:

```ts
export function laneWritePort(endpoint: Pick<LaneEndpoint, "write">): WritePort
```

- Line: `CodexTransport.#write` appends one LF (`transport.ts` L285); the lane host adds its own
  (`lane-host.ts` L121). The port strips exactly one trailing LF and passes
  `{ outboxId: ctx.outboxId, claimEpoch: ctx.claimEpoch, line }` to `endpoint.write(ctx.laneId, …)`,
  as the contract harness does (`real-host-connection.ts` L93–L96).
- Mapping, by a `switch` on `written` with a `never` default:
  - `true` → `{ written: true }`;
  - `false` with code `stale_epoch` (the lane host's fence refusal, `lane-host.ts` L99–L103) →
    `{ written: false, reason: "stale_claim" }`;
  - `false` with any other code (`no_lane_host`, `lane_closed`, `unavailable`, `internal`) →
    `{ written: false, reason: "lane_closed" }`. `WriteReceipt` has three reasons
    (`contract.ts` L189–L191, owned by the archived C2 contract); the transport treats all of them
    as `host_write_refused` (`transport.ts` L304), so no consumer distinguishes them further;
  - `"unknown"` → reject with `Error("lane_write_outcome_unknown")`.
- A rejection of `endpoint.write` itself propagates as a rejection (unknown), never as a refusal.

Alternative: put the mapping in C16's `modules.ts`. Rejected: C16 may not own module semantics
(C16 design "Each owning change exposes its failpoints and ports itself"), and the mapping is the
C8 contract's meaning. Alternative: make `CodexResolution` inspect a new receipt variant. Rejected:
it would widen `WriteReceipt`, owned by the archived C2 contract, for something the contract already
expresses by rejection.

### D3. C13: the answer executor maps C8's unknown refusal to `ambiguous`

In `answer/mapping.ts`, `deliver` returns `completed` for a matching successful outbox id.
A `transport_lost` refusal with reason `response_write_unknown` or `write_outcome_unknown`
returns `{ kind: "ambiguous" }`. All other results return `failed`. The relay then behaves as follows.

- the `once` row becomes `unknown` with reason `ambiguous` (`outbox-rules.ts` L240–L241, L156) and
  never returns to `pending` (`store/README.md` L266–L267);
- `onUnknown` (`failure.ts` L89) calls `failEffect(…, "unknown")`: an owner approval moves
  `sending → delivery_failed(agent_disconnected)` with decider `code:relay.unknown`; a Codex
  question moves through `failQuestions` (L32–L33); an automatic answer is escalated to the owner
  with options that never upgrade the decision (L57–L77);
- `delivery_failed` notifies (`approval.delivery_failed` and `question.delivery_failed` are
  notification states, `openspec/specs/protocol/spec.md` L190), once per transition; because the
  hook ran, the row is not recorded as unattended (`outbox-rules.ts` L86–L90), so no second
  "unknown effect" item is raised for it;
- if C11's lane-lost handling (`failure.ts` `lost`, L23–L29) moved the approval first, `failEffect`
  finds it no longer `sending` and changes nothing (L79–L81), so the owner still sees one
  transition;
- both `delivery/failure.ts` and `questions/answer.ts` refuse a Codex resend when the current
  effect is `unknown`. The session can list a sending request as open. Keeping `effectId` intact
  lets `ack/journal.ts` match a late write and resolve it without a second failure notification.

`CodexResolution` reports `response_write_unknown`. The reference session and conformance
case in `packages/testkit/src/agents/{session,families-identity}.ts` use `write_outcome_unknown`.
Matching both the code and the reason keeps other transport losses on the existing failure path.

Trade-off recorded: C8 also emits `response_write_unknown` when the transport was closed before any
byte was sent (`transport.ts` L191 returns `transport_lost` / `connection_closed`, which the runtime
turns into a throw). C13 now treats that as unknown instead of offering a resend. This errs toward
no duplicate (P5). Distinguishing it would need a C8 change to the runtime port; it is not needed
for U2 and is left out.

Alternative: map every refusal from `respond` to `ambiguous`. Rejected: refusals that prove nothing
was sent (stale gate, cleared request, host refusal) would lose the owner's resend, changing today's
behaviour the owner relies on (`decision-relay` "Owner resends after a failed write").

### D4. C13 `tt`: unknown delivery is a distinct failure, never `ambiguous` (decided in the proposal)

`relay.tt` is `idempotent` (`questions/register.ts` L53–L58). An `ambiguous` result re-runs an
idempotent row automatically up to its attempt bound (`outbox-rules.ts` L132–L146), which the owner
rule forbids for an unknown outcome. The executor therefore maps `deliver`'s `"outcome_unknown"` to
`{ kind: "failed", error: "outcome_unknown" }`; `relay.tt` declares no retry policy, so a failed row
is final (`outbox-rules.ts` L227–L237). Its `onResult` calls `failQuestions(…, "tt_unknown")` for that
error and `failQuestions(…, "tt_failed")` for every other failure (today). The question moves
`sending → delivery_failed(agent_disconnected)` with decider `code:relay.tt_unknown`; an owner
`question.resend` re-delivers to the same call id, which the lane host answers at most once
(`tt-server/server.ts` L367–L378), so the agent's tt call cannot receive two replies.

Trade-off: the outbox row is `failed` rather than `unknown`; the uncertainty is carried by the error
and the decider. Alternative: change `relay.tt` to `once` so that `ambiguous` yields `unknown`.
Rejected: it changes crash recovery for every tt delivery (`once` rows in flight at a crash become
unknown instead of being re-run), which C13 D8 chose deliberately (idempotent pickup).

### D5. Tests and red-first evidence

- C8, `apps/core/src/adapters/codex/lane-write-port.test.ts`: a table over a fake
  `Pick<LaneEndpoint, "write">` (every variant of D1 and the codes of D2, plus a rejecting endpoint);
  then a composed test using `recoveryFixture` (`recovery-fixture.test.ts`), which gains an optional
  write-port override so the session's transport writes through `laneWritePort` over a fake endpoint
  that records each line and resolves unknown: `respond` returns `transport_lost` /
  `response_write_unknown`, the fake recorded the line once, the request is never `open`, and a
  second `respond` for the same request records nothing. The not-sent counterpart resolves
  `no_lane_host`: the request is `open` again and a decline can be sent (as
  `session.test.ts` "real session transport permits decline after a host-refused accept").
- Every recoveryFixture call now uses the production `responseWriter`, which throws on `transport_lost`.
  This intentionally changes how the fixture handles a lost response even when its caller uses
  the default `RecordingWritePort`. A definite refusal still reopens the request. Sharing the
  writer with `createCodexRuntime` in `session-runtime.ts` makes the composed test detect a
  missing throw in production.
- C13, `apps/core/src/app/approval/delivery/failure.test.ts`: the approval fixture's connection
  (`testing/fixture.ts`) answers `respond` with the C8 unknown refusal; after the worker drains, the
  outbox row is `unknown` with reason `ambiguous`, the approval is `delivery_failed` with decider
  `code:relay.unknown`, exactly one pending notification candidate exists, `effects(h)` has length 1,
  and a racing `lost(ctx, origin)` before or after the drain leaves one candidate. The not-sent
  counterpart (`invalid_origin` / `host_response_refused`) keeps `failed` and `write_failed`.
- C13 `tt`, `apps/core/src/app/approval/questions/questions.test.ts`, with the fixture endpoint's
  `deliver` returning `"outcome_unknown"`.
- Red first (AGENTS R11): each test runs against the unchanged code first; the failure is quoted in
  the commit body and the PR. The C8 composed test fails before task 2.2 because the port does not
  exist. The original C13 tests observed `failed` with `code:relay.write_failed` for Codex and
  `done` with `code:relay.tt` for an unknown tt delivery.

## Risks / Trade-offs

- [C7 lands a different literal or omits `deliver`] → D1 states required properties; task 1.1
  adapts the literal; task group 4 is dropped if the owner declines the `deliver` part.
- [Not-sent-before-write on a closed transport is now unknown] → D3 trade-off; safe direction.
- [`tt` row reads `failed`] → D4 trade-off; decider and error carry the uncertainty.
- [C11 `outbound.ts` keeps the old mapping] → not composed in production today; reported to the
  owner (proposal, open question).

## Migration Plan

None. No stored data changes; existing `failed` rows stay `failed`. Rollback is reverting the
change.
