# Tasks

All tests run under the isolation preload (ADR 0003 §2.4): injected Clock/Scheduler, no wall clock,
no sleeps or polling loops, fake endpoints and fake sessions only. Test titles name their invariant
id. Red first (AGENTS R11): every test task marked "Must fail before" is written and run against
the unchanged code before its implementation task, and the failure is quoted in the commit body
and the PR; tasks 2.4, 3.2 and 5.1 are regression guards that pass before and after. Paths touched: `apps/core/src/adapters/codex/{lane-write-port.ts,lane-write-port.test.ts,
recovery-fixture.test.ts}`, `apps/core/src/app/approval/{answer/mapping.ts,questions/register.ts,
delivery/failure.test.ts,questions/questions.test.ts,testing/fixture.ts}` and this change directory.
`apps/core/src/lanes/**` (C7) and `apps/core/src/dispatch/**` (C11) are not edited.

## 1. Artifacts and dependency

- [x] 1.1 Write proposal, design, the `codex-adapter` and `decision-relay` spec deltas and tasks; after `lane-host-forward-failpoints` merges, confirm that `WriteOutcome` exports the unknown variant with the properties of design D1 and adapt the literal in design D2 and the tests if it differs. Verify: `openspec validate approval-unknown-write-outcome --strict && grep -nE "written: \"unknown\"" apps/core/src/lanes/endpoint/endpoint.ts`
- [x] 1.2 Decision on `LaneEndpoint.deliver` (proposal, "Decisions recorded"). manual: decided 2026-12-14 by the lead under the owner-approved unknown-outcome scope (same root cause, C7-owned): `lane-host-forward-failpoints` also returns a distinct unknown outcome from `deliver`; task group 4 stays.

## 2. C8: write port over the lane endpoint

- [x] 2.1 Red tests for the mapping (spec "Lane write outcomes keep their meaning at the write port", all five scenarios): `lane-write-port.test.ts` drives a table over a fake `Pick<LaneEndpoint, "write">` that records each call: written, `no_lane_host`, `stale_epoch`, `lane_closed`, `unavailable`, unknown, and a rejecting endpoint; it asserts the receipt or the rejection and the recorded lane id, outbox id, claim epoch and line without the trailing line feed. Must fail before 2.2 (the module does not exist). Verify: `bun test apps/core/src/adapters/codex/lane-write-port.test.ts --test-name-pattern "INV-ADAPTER-005"`
- [x] 2.2 Implement `apps/core/src/adapters/codex/lane-write-port.ts` (design D2): strip one trailing line feed, call `endpoint.write(ctx.laneId, …)`, switch on `written` with a `never` default, reject on unknown and on endpoint rejection. Verify: `bun test apps/core/src/adapters/codex/lane-write-port.test.ts --test-name-pattern "INV-ADAPTER-005" && bunx tsc -p apps/core/tsconfig.json --noEmit`
- [x] 2.3 Composed session tests (spec "An unknown response write is never reopened or resent", all four scenarios, and the critical-error negative control): give `recoveryFixture` in `recovery-fixture.test.ts` an optional write-port override backed by `RecordingWritePort` by default. Every recoveryFixture call now uses the production `responseWriter`, which intentionally throws on `transport_lost` even without an override. With `laneWritePort` over a fake endpoint that resolves unknown, `respond` for request 41 returns `transport_lost` / `response_write_unknown`, the fake recorded one line, the request map never shows 41 as `open`, a second `respond` (decline) records nothing, and a journaled `serverRequest/resolved` classifies 41 `ambiguous`; with `no_lane_host`, 41 is `open` again and a decline is recorded once; a test-local port that maps unknown to `lane_closed` makes the first assertion fail. Must fail before 2.2 (import of the missing module). Verify: `bun test apps/core/src/adapters/codex/lane-write-port.test.ts --test-name-pattern "INV-OUTBOX-002"`
- [x] 2.4 C8 suites unchanged. Verify: `bun test apps/core/src/adapters/codex`

## 3. C13: answer executor routes unknown to the owner

- [x] 3.1 Red tests (spec "An answer with an unknown write outcome goes to the owner, never back to the agent" and "An unknown answer reaches the owner once and is never resent automatically", all six scenarios): in `delivery/failure.test.ts`, a fixture connection whose `respond` returns `transport_lost` / `response_write_unknown` and counts calls; after `ask`, `choose` and a worker drain, assert the `relay.answer` row is `unknown` with reason `ambiguous`, approval `delivery_failed` with audit decider `code:relay.unknown`, one pending notification candidate, `effects(h)` length 1 and one `respond` call; drain again and reopen the fixture on the same path with recovery, assert nothing changed; apply `lost(ctx, origin)` before, and in a second case after, the drain and assert one candidate; attempt resend while request 41 is still listed open, assert refusal without a second effect and confirm the original write through the journal (6.1); repeat for an automatic `accept` (escalation options `allow_once`, `deny`) and for a Codex question (question `delivery_failed`, decider `code:relay.unknown`). Must fail before 3.3 (the row is `failed` and the decider `code:relay.write_failed`). Verify: `bun test apps/core/src/app/approval/delivery/failure.test.ts --test-name-pattern "INV-OUTBOX-002"`
- [x] 3.2 Not-sent tests (spec "Answers that were not sent keep the failure path", both scenarios): `invalid_origin` / `host_response_refused` and `transport_lost` / `connection_closed` keep the row `failed` and decider `code:relay.write_failed`; the owner resend on a live connection moves to `sending` with one new effect. These pass before and after 3.3. Verify: `bun test apps/core/src/app/approval/delivery/failure.test.ts --test-name-pattern "INV-APPROVAL-003"`
- [x] 3.3 Implement design D3 in `answer/mapping.ts`: `transport_lost` with reason `response_write_unknown` or `write_outcome_unknown` (6.3) returns `{ kind: "ambiguous" }`; every other result is unchanged. Verify: `bun test apps/core/src/app/approval/delivery/failure.test.ts apps/core/src/app/approval/answer/mapping.test.ts`
- [x] 3.4 Negative control (spec "Critical errors for unknown answer outcomes"): with the 3.3 mapping temporarily reverted locally, 3.1 fails on the row status and decider; the reverted run's failure output is pasted in the PR and the revert is not committed. manual: the reviewer checks the pasted failure names `failed` and `code:relay.write_failed`.

## 4. C13: tt unknown delivery (only if 1.2 is yes)

- [x] 4.1 Red tests (spec "A tt answer with an unknown delivery is a distinct, final failure", both scenarios): in `questions/questions.test.ts`, the fixture endpoint's `deliver` returns `"outcome_unknown"` and counts calls; after the owner answers a `tt ask` question and the worker drains twice, the `relay.tt` row is `failed` with error `outcome_unknown`, the question is `delivery_failed` with decider `code:relay.tt_unknown`, `deliver` was called once and one candidate is pending; with `no_lane_host` the decider stays `code:relay.tt_failed`. Must fail before 4.2 (observed `done` with `code:relay.tt` for the unknown result). Verify: `bun test apps/core/src/app/approval/questions/questions.test.ts --test-name-pattern "INV-OUTBOX-002"`
- [x] 4.2 Implement design D4 in `questions/register.ts`: the executor maps `"outcome_unknown"` to `{ kind: "failed", error: "outcome_unknown" }`; `onResult` passes `tt_unknown` to `failQuestions` for that error and `tt_failed` otherwise; `testing/fixture.ts` accepts the widened `deliver` type. Verify: `bun test apps/core/src/app/approval/questions/questions.test.ts && bunx tsc -p apps/core/tsconfig.json --noEmit`

## 5. Review and gates

- [x] 5.1 Determinism and unchanged suites. Verify: `bun test apps/core/src/adapters/codex/lane-write-port.test.ts apps/core/src/app/approval/delivery/failure.test.ts --rerun-each 10 && bun test apps/core/src/app/approval apps/core/src/adapters/codex`
- [x] 5.2 Consumer confirmation. manual: the lead confirms that C16 binds Codex sessions to lanes through `laneWritePort` for journey 4.3 and that the journey's two forward windows yield `delivery_failed` with 0 and 1 agent receipts; the answer is recorded under this task. Deferred (lead, 2026-12-15): C16 does not exist on main yet, so this is checked when slice1-closed-loop-e2e 4.3 runs (`bunx playwright test -c e2e/slice1/playwright.config.ts unknown-outcome`); the lead records the answer there and links it here.
- [x] 5.3 Final gate. Verify: `openspec validate --all --strict` and `bun run check:fast` both exit 0; paste both outputs in the PR (AGENTS R6, R9).

<details>
<summary>5.3 local gate output at bb6f4fe4</summary>

Both commands exited 0. The lead authorized running `bun run check:fast` directly outside
the sandbox so the existing tests could create and remove their own fixtures under `/tmp`
and `/private/tmp`. The lead will verify task 5.2 during the C16 run.

```text
$ openspec validate --all --strict
✓ change/adapter-codex
✓ spec/agent-adapters
✓ change/approval-unknown-write-outcome
✓ change/attention-notifications
✓ change/authz-mandates
✓ change/core-daemon-lifecycle
✓ change/core-daemon-module-assembly
✓ change/core-repo-onboarding
✓ spec/core-store
✓ change/core-transport
✓ change/core-transport-test-socket-root
✓ spec/credentials
✓ change/lane-host-forward-failpoints
✓ change/lane-host-sandbox
✓ change/notify-activation-signal
✓ change/notify-when-shell-closed
✓ spec/protocol
✓ change/shell-dispatch-and-activation
✓ spec/shell-foundation
✓ change/shell-frame-navigation-badge
✓ change/shell-lanes-approvals
✓ change/slice1-closed-loop-e2e
✓ change/store-observer-field-updates
✓ change/u1-dispatch-lanes
✓ change/u1-verify-finalize
✓ change/u2-decision-relay
✓ change/verify-finalize-failpoints
Totals: 27 passed, 0 failed (27 items)
  ℹ [INFO] closed-shell-notifications/spec.md: Archive would refuse this delta: closed-shell-notifications: target spec does not exist; only ADDED requirements are allowed for new specs. MODIFIED and RENAMED operations require an existing spec.
  ℹ [INFO] work-surfaces/spec.md: Archive would refuse this delta: work-surfaces: target spec does not exist; only ADDED requirements are allowed for new specs. MODIFIED and RENAMED operations require an existing spec.

$ bun run check:fast
$ scripts/gate
check:fast: 6 step(s)
  skip css-motion
  ok   format
  ok   typecheck
  ok   lint
  ok   tests --rerun-each 10
  ok   tests

check:fast

| step                  | status | time   | note
| --------------------- | ------ | ------ | ----
| format                | PASS   | 0.3s   | 13 changed file(s)
| lint                  | PASS   | 4.5s   | 7 file(s)
| css-motion            | SKIP   | 0.0s   | no changed CSS
| typecheck             | PASS   | 3.5s   | 1 project(s)
| tests                 | PASS   | 736.8s | @talktalk/core
| tests --rerun-each 10 | PASS   | 28.9s  | 4 new/changed test file(s)

check:fast: all green
```

</details>

## 6. Independent review follow-up

- [x] 6.1 MED-1. Refuse an owner resend while the current Codex answer is unknown, preserving the original approval or question effect for journal confirmation. Verify: `bun test apps/core/src/app/approval/delivery/failure.test.ts --test-name-pattern 'journal confirmation'`
- [x] 6.2 MED-2. Exercise the production response writer in the composed session test. Removing its transport-loss throw must reopen request 41 and fail the test. Restore the throw before committing. Verify: `bun test apps/core/src/adapters/codex/lane-write-port.test.ts --test-name-pattern INV-OUTBOX-002`
- [x] 6.3 LOW-1. Treat both `transport_lost` reasons `response_write_unknown` and `write_outcome_unknown` as ambiguous. Keep other codes and reasons on their existing paths. Verify: `bun test apps/core/src/app/approval/delivery/failure.test.ts apps/core/src/app/approval/answer/mapping.test.ts`
- [x] 6.4 LOW-6. Document the intentional transport-loss behavior for every recovery fixture, including callers without an override. Verify: `grep -n 'Every recoveryFixture call' openspec/changes/approval-unknown-write-outcome/design.md && grep -n '^- .* 2[.]3 Composed.*Every recoveryFixture call.*transport_lost' openspec/changes/approval-unknown-write-outcome/tasks.md`. Run `openspec validate --all --strict`, `bun test apps/core/src/adapters/codex apps/core/src/app/approval` and `bun run check:fast`.

### Review verification

Strict OpenSpec validation passed all 27 items. The Codex and approval suites passed
851 tests across 74 files (seed 3545701293). Task 5.2 remains with the lead for C16.

```text
$ bun run check:fast
$ scripts/gate
check:fast: 6 step(s)
  skip css-motion
  ok   format
  ok   typecheck
  ok   lint
  ok   tests --rerun-each 10
  ok   tests

check:fast

| step                  | status | time   | note
| --------------------- | ------ | ------ | ----
| format                | PASS   | 1.1s   | 17 changed file(s)
| lint                  | PASS   | 4.4s   | 11 file(s)
| css-motion            | SKIP   | 0.0s   | no changed CSS
| typecheck             | PASS   | 3.7s   | 1 project(s)
| tests                 | PASS   | 646.8s | @talktalk/core
| tests --rerun-each 10 | PASS   | 47.7s  | 4 new/changed test file(s)

check:fast: all green
```
