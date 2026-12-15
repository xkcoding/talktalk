# Proposal: approval-unknown-write-outcome (joint follow-up to C8 `adapter-codex` and C13 `u2-decision-relay`)

- **Stage:** 06 (build), `docs/process/stages.md`. Slice 1 follow-up in the owning modules.
- **Owners:** C8 `adapter-codex` (`apps/core/src/adapters/codex/**`) and C13 `u2-decision-relay`
  (`apps/core/src/app/approval/**`), as one owner-approved exception (owner decision 2026-12-14):
  the defect crosses the C8 write port and the C13 answer effect, and splitting it would leave an
  intermediate state in which one side still turns an uncertain write into a resendable failure.
- **Depends on:** C7 follow-up `lane-host-forward-failpoints` (owner decision 2026-12-14), which
  adds a distinct "sent, outcome unknown" outcome to `LaneEndpoint.write`
  (`apps/core/src/lanes/endpoint/endpoint.ts`). The contract this change needs is stated in
  design D1; see "Open question for the owner" for `LaneEndpoint.deliver`.
- **Consumer:** C16 `slice1-closed-loop-e2e`, task 4.3 (journey `unknown-outcome`, scenario "Lane
  host lost while an answer is in flight",
  `openspec/changes/slice1-closed-loop-e2e/specs/slice1-acceptance/spec.md`).
- **Serves** `docs/product/vision.md`: §5 U2 ("each question reaches the user once, in context; the
  answer flows back to the right lane", so an answer must never be written twice), §4 P5 (honest
  durability: "an unknown outcome never authorizes an automatic retry"), P1 (the owner is asked
  once, only when only the owner can decide) and P8 (quality by mechanism: the outcome is a typed
  variant that every consumer must handle, not a string code).

## Why

`LaneEndpoint.write` returns `{ written: false, code: "no_lane_host" }` in two different situations
(`apps/core/src/lanes/endpoint/endpoint.ts` L257–L263): when no lane host is connected and nothing
was sent (L259), and when the `lane.write` frame was sent but the connection closed before
`lane.writeResult` arrived (L261–L262, the pending wait settles `undefined`). In the second case the
lane host may already have journaled and forwarded the line to the agent
(`apps/core/src/lanes/host/lane-host.ts` L111–L127). `LaneEndpoint.deliver` has the same shape for
`tt` answers (L286–L291). The sibling C7 follow-up shows the two windows concretely: a lane host
lost before the forward leaves 0 receipts at the agent, one lost after it leaves exactly 1, and
the core sees the same result for both (`openspec/changes/lane-host-forward-failpoints/specs/lane-host/spec.md`).

The consumers read that result as "not written":

- C8: nothing in production maps the endpoint result onto the adapter's `WritePort`
  (`apps/core/src/adapters/contract.ts` L184–L191, whose contract is "a rejected promise means the
  outcome is unknown; the adapter never resends it"). A mapping of `no_lane_host` to a
  `written: false` receipt flows through `CodexTransport.#write`
  (`apps/core/src/adapters/codex/transport.ts` L297–L303, `host_write_refused`) and the runtime's
  response port (`session-runtime.ts` L116–L119, `{ written: false }`) into
  `CodexResolution.send`, which reopens the request on any `!receipt.written`
  (`resolution.ts` L143–L146). A reopened request can be queued and written again.
- C13: the answer executor maps every refused `respond` to `failed`
  (`apps/core/src/app/approval/answer/mapping.ts` L60–L63), including C8's unknown refusal
  `transport_lost` / `response_write_unknown` (`resolution.ts` L165–L166). The `relay.answer`
  effect is `once` (`delivery/failure.ts` L84–L90); `failed` marks the outbox row as not done and
  moves the approval to `delivery_failed` through `failEffect(…, "write_failed")`, offering the
  owner a resend of an answer the agent may already hold. The `tt` executor maps `no_lane_host` to
  `failed` (`questions/register.ts` L89).

This violates U2 and INV-OUTBOX-002 (`docs/architecture/overview.md` L1121: a `once` effect whose
outcome is unknown is never re-executed automatically and is resolved only by the owner or by a
confirmed fact). C16 journey 4.3 cannot pass while an unknown write is reported as a failure.

## Current workflow and evidence

- C8's own test fixtures already treat a rejected write as unknown: the testkit's
  `RecordingWritePort.queue("throw")` rejects with "lane host connection lost mid-write"
  (`packages/testkit/src/agents/ports.ts` L104–L116), and `resolution.test.ts` "write uncertainty
  plus resolved stays ambiguous with no resend" (L76) passes. The gap is that no endpoint outcome
  ever produces that rejection.
- C8's contract harness maps a closed channel after a journaled `out` record to an unknown
  (`real-host-connection.ts` L129–L134, `contract_write_unknown`), the same rule this change makes
  available to production.
- C13's `once` answer effect already has an unknown path: an `ambiguous` result makes the row
  `unknown` (`apps/core/src/store/outbox-rules.ts` L240–L241, L156) and runs `onUnknown`, which
  moves the approval to `delivery_failed` with decider `code:relay.unknown`
  (`delivery/failure.ts` L89). The relay recovery hook resolves such rows from the lane journal
  (`delivery/recover.ts` L12–L59). Nothing reaches that path from a lost lane host today.

## What Changes

- C8: a `WritePort` implementation over the lane endpoint,
  `apps/core/src/adapters/codex/lane-write-port.ts`, used by whichever composition root binds a
  Codex session to a lane. It maps the endpoint outcome exhaustively: written → `{ written: true }`;
  a refusal or "no lane host, nothing sent" → a `written: false` receipt (today's behaviour);
  "sent, outcome unknown" → a rejected promise, the contract's unknown channel. No code in
  `resolution.ts`, `transport.ts` or `session-runtime.ts` changes: their existing unknown handling
  then applies (no reopen, `transport_lost` / `response_write_unknown`).
- C13: the answer executor returns `ambiguous` instead of `failed` for C8's unknown refusal
  (`transport_lost` / `response_write_unknown`), so the `once` row becomes `unknown`, `onUnknown`
  routes it to the owner exactly once, and nothing is queued again without an owner command.
- C13 (`tt`, see open question): the `tt` executor maps an unknown delivery to `failed` with error
  `outcome_unknown` and decider `code:relay.tt_unknown`, never `ambiguous` (the `relay.tt` effect is
  `idempotent`, and `ambiguous` would re-run it automatically, `outbox-rules.ts` L132–L146).
- Tests for both owners, red first, including the two forward windows of the C7 follow-up.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `codex-adapter` (introduced by C8 `adapter-codex`, not yet archived): adds how lane endpoint write
  outcomes reach the write port and that an unknown response write is never reopened or resent.
- `decision-relay` (introduced by C13 `u2-decision-relay`, not yet archived): adds the unknown answer
  outcome, the unchanged not-sent path, the `tt` unknown delivery and their critical errors.

## Scope and non-goals

In scope: `apps/core/src/adapters/codex/lane-write-port.ts` and its test, a write-port override in
C8's test fixture `recovery-fixture.test.ts`; `apps/core/src/app/approval/answer/mapping.ts`,
`apps/core/src/app/approval/questions/register.ts` and their tests under
`apps/core/src/app/approval/**`; this change directory.

Non-goals:

- `LaneEndpoint` itself and the outcome type (C7, `lane-host-forward-failpoints`).
- C11 consumers found by the search (`rg -n "\.write\(|WriteOutcome|no_lane_host|written" apps/core/src`):
  `apps/core/src/dispatch/outbound.ts` L130–L142 (`agent.answer` maps `deliver`'s `no_lane_host` to
  `failed`, and maps only the reason `write_outcome_unknown` to `ambiguous`, so C8's
  `response_write_unknown` becomes `failed`) and the test-only crash child
  `apps/core/src/dispatch/matrix-core.ts` L145 (checks `.written`). Neither is registered by a
  production composition today (`registerOutbound` is called only from `send-campaign.ts` and
  `matrix-core.ts`). They are reported to the owner below, not edited.
- Composing a production Codex session or lane (C16 `modules.ts`, C6 assembly): this change only
  provides the mapping they bind.
- New approval or question states or reasons: the protocol registry is unchanged; the owner-facing
  state stays `delivery_failed(agent_disconnected)` (`packages/protocol/src/states.ts`,
  `openspec/specs/protocol/spec.md` L85–L100).
- Owner-approved external checks (not in Slice 1).

## Guardrails and human review points

- The not-sent path is unchanged: `no_lane_host` before any frame was sent, and every lane-host
  refusal, still reopen the C8 request and still make the approval `delivery_failed` with an owner
  resend. Existing suites `resolution.test.ts`, `session.test.ts`, `failure.test.ts` and
  `questions.test.ts` run unmodified.
- The write port uses an exhaustive switch with a `never` check, so a future endpoint variant fails
  type checking instead of defaulting to "not written".
- Review point: the `deliver` contract is fixed in "Decisions recorded"; task 1.1 confirms the literal after C7 merges.

## Success criteria

- An unknown lane write during an owner answer produces exactly one write attempt, a C8 request that
  is never `open` again, a `relay.answer` outbox row in `unknown` (never `failed`, never `pending`),
  an approval in `delivery_failed` with decider `code:relay.unknown`, and exactly one pending
  notification candidate; a later owner resend writes no bytes.
- Both C7 forward windows (0 and 1 receipts at the agent) yield the same core result, and the
  agent's receipt count never rises without an owner command.
- `openspec validate --all --strict` and `bun run check:fast` exit 0.

## Security considerations

No new input surface. The write port forwards the line it is given to `LaneEndpoint.write` and
logs nothing; the line can carry an answer the owner typed, so neither the port nor the new tests
print it. The unknown path routes to the owner and never upgrades a decision: `failEffect` already
refuses to generate an `accept` for an automatic answer that may have escaped
(`delivery/failure.ts` L57–L60).

## Risks and dependencies

- Dependency: `lane-host-forward-failpoints` must land the unknown write variant of design D1. Its
  worktree (`/Users/yangkai.shen/code/xkcoding/talktalk.lanes/lane-host-forward-failpoints`, read
  2026-12-14) does not change `endpoint.ts` yet; task 1.1 confirms the landed shape and adapts the
  literal if it differs.
- Risk: C8 also reports `transport_lost` / `response_write_unknown` when its transport was already
  closed before any byte was sent (`transport.ts` L190–L191 → `session-runtime.ts` L118). C13 will
  now route that case to the owner as unknown instead of offering a resend. This errs toward no
  duplicate, which U2 and P5 require; design D3 records it.
- Risk: a lane host that reconnects after an unknown write replays its journal; the existing relay
  resolver may then confirm the write and move the approval out of `delivery_failed`
  (`u2-decision-relay/design.md` D4). That is the intended confirmation path, not a resend.

## Decisions recorded

- `LaneEndpoint.deliver` (2026-12-14, lead decision within the owner-approved unknown-outcome
  scope): `questions/register.ts` L89 consumes `deliver`, which has the same ambiguity as `write`
  (`endpoint.ts` L291). `lane-host-forward-failpoints` also returns a distinct unknown outcome
  from `deliver` when the `lane.ttReply` frame was sent and the connection closed before
  `lane.ttDelivery` (design D1), so task group 4 stays. There is no duplicate risk for `tt` (the
  lane host answers each call id at most once, `apps/core/src/lanes/tt-server/server.ts`
  L367–L378); without this a possibly answered question would read as a failed delivery.

## Open question for the owner

The C11 consumers in the non-goals (`dispatch/outbound.ts`, test-only `dispatch/matrix-core.ts`)
need a C11 follow-up if the owner wants them aligned before `registerOutbound` is composed.
