# Tasks

All tests run under the isolation preload (ADR 0003 §2.4) with the injected Clock/Scheduler/IdGen, fake agents and NDJSON replay transcripts from `packages/testkit` and `codex-adapter`; `codex` is blocked. Tests are colocated as `*.test.ts` under `apps/core/src/app/approval/` and name their invariant id in the test title.

## 0. Prerequisites

- [x] 0.1 manual: the owner has approved status gaps G-10 (`approval.superseded` reason `cleared`), G-13 (`approval.sending → superseded` with reasons `cleared`, `task_ended`) and G-18 (entity `question`, command `question.resend`) from design.md D4, and `protocol` carries them; verify with `bun test packages/protocol` and `grep -n '"cleared"\|"question"' design/system/status.json`.
- [x] 0.2 Confirm INV-APPROVAL-001..006 are registered; verify with `grep -E 'INV-APPROVAL-00[1-6]' packages/protocol/invariants.json`.
- [x] 0.3 Confirm `core-store`'s send gate reports which precondition superseded an effect (needed by D6); verify with `bun test apps/core/src/store --test-name-pattern "supersede reason"`.

## 1. Request intake and decision

- [x] 1.1 Implement the `agent_requests` table, item-detail join from `item.started`, and replay-safe intake in `apps/core/src/app/approval/requests/`; verify with `bun test apps/core/src/app/approval/requests` (INV-APPROVAL-001: same id on a new epoch is distinct; replayed record changes nothing; request without a started item keeps request fields only).
- [x] 1.2 Apply the generation fence on intake; verify with `bun test apps/core/src/app/approval/requests --test-name-pattern "INV-DISPATCH-002"`.
- [x] 1.3 Route each request through `authorization`; automatic allow/deny queue `accept`/`decline` with audit row and trace line and no owner item; verify with `bun test apps/core/src/app/approval/decide`.
- [x] 1.4 Owner decisions: one commit creates approval `pending`, one item per `requestKey` (dedupe `approval:<requestKey>`), task `waiting_approval`, expiry timer, notification candidate; card content with options intersected with `availableDecisions` and grant preview; verify with `bun test apps/core/src/app/approval/decide --test-name-pattern "owner"` (tier-3 card has no Allow for task; agent without `accept` offers Deny only; item created in the applying commit).

## 2. Answers, mapping and acknowledgement

- [x] 2.1 Implement `attention.answer` handling with the origin-current check, `pending → sending`, grant append for Allow for task, and the answer effect on the attempt's serial key with send-gate preconditions `{controlVersion, attemptGeneration, mandateVersion, approvalState, requestKey}` (C0 D18) in `apps/core/src/app/approval/answer/`; verify with `bun test apps/core/src/app/approval/answer` (INV-APPROVAL-002: ended attempt → `superseded(task_ended)`; second answer rejected).
- [x] 2.2 Codex decision mapping with the `availableDecisions` check and the never-session rule; verify with `bun test apps/core/src/app/approval/answer --test-name-pattern "INV-ADAPTER-004|mapping"`.
- [x] 2.3 Acknowledgement by journal order (D2): `resolved` after our `out` record → outcome; `item.completed` after our write → outcome; task back to `running` when no approval of the attempt is open; verify with `bun test apps/core/src/app/approval/ack`.
- [x] 2.4 Cleared requests: `pending → superseded(cleared)`, queued answer superseded, `sending → superseded(cleared)` when the clear precedes the write; verify with `bun test apps/core/src/app/approval/ack --test-name-pattern "cleared"`.
- [x] 2.5 Later matching requests after Allow for task are answered automatically with the grant id; Allow once does not carry over; verify with `bun test apps/core/src/app/approval/decide --test-name-pattern "grant"`.

## 3. Failure, recovery, expiry, supersession

- [x] 3.1 Delivery failure and owner-only resend (`delivery_failed → sending` only on a live connection); verify with `bun test apps/core/src/app/approval/delivery --test-name-pattern "INV-APPROVAL-003"`.
- [x] 3.2 Crash recovery of in-flight answers from the journal (ack after restart, written without ack, never written → `delivery_failed`); verify with `bun test apps/core/src/app/approval/delivery --test-name-pattern "INV-OUTBOX-002"` on a real SQLite file with the core harness killed at each step.
- [x] 3.3 Expiry timers (arm, persist, re-arm on restart, fire once, decline when open, no-op after answer, answer after expiry rejected); verify with `bun test apps/core/src/app/approval/expiry --test-name-pattern "INV-APPROVAL-005"`.
- [x] 3.4 Attempt end supersedes open decisions, cancel supersedes queued answers before `turn/interrupt`, and the consistency query finds nothing open after a terminal attempt; verify with `bun test apps/core/src/app/approval/supersede --test-name-pattern "INV-APPROVAL-006"`.
- [x] 3.5 Newer request for the same item re-points the item without a second notification; re-decision after a mandate change sends exactly one answer; verify with `bun test apps/core/src/app/approval/supersede --test-name-pattern "newer|re-decide"`.
- [x] 3.6 Model-based test with the deterministic scheduler over interleavings of {owner answer, owner cancel, agent clears, agent exit, lane host lost, core restart, timer fire, grant commit}: at most one owner item per key, no write to a cleared request or ended attempt, no automatic resend, no open decision after attempt end; verify with `bun test apps/core/src/app/approval --test-name-pattern "model"`.

## 4. Questions and secrets

- [x] 4.1 Questions from `tt.ask` and `requestUserInput`: one question (G-18 states) and one item per (attempt, normalized question), `blocked(owner_input)`, answer to the same lane and generation with `questionState` preconditions, pickup when no waiter, cleared → `superseded(cleared)`, old generation → `superseded(task_ended)`, lost lane → `delivery_failed(agent_disconnected)`, owner-only `question.resend`; verify with `bun test apps/core/src/app/approval/questions`.
- [x] 4.2 Redact owner answers and notes; block sending when a secret is found and keep the item open with the credential-ref message; verify with `bun test apps/core/src/app/approval/answer --test-name-pattern "secret"`.
- [x] 4.3 Audit rows for every decision with the decider; verify with `bun test apps/core/src/app/approval --test-name-pattern "INV-APPROVAL-004"`.

## 5. Acceptance replay

- [x] 5.1 Build U2 replay fixtures in `apps/core/src/app/approval/acceptance/fixtures/` from the baseline's question and grant classes (27 answered lane questions, 11 grants) as synthetic, redacted fake-Codex transcripts with no data from `scripts/baseline/out/private/`; verify with `bun test apps/core/src/app/approval/acceptance`, which prints the counts from the spec's "Acceptance metrics" requirement with their baseline fields and fails on a miss.
- [x] 5.2 manual: the owner checks that the replay fixtures represent the question and grant classes they recognise from the baseline, and that each owner item in the replay names agent, lane, change and exact action.

  **PASS (2026-12-13).** The owner delegated this review to the lead. The lead read
  `apps/core/src/app/approval/acceptance/fixtures/REVIEW.md` and confirmed that all 38 items
  (27 questions and 11 approvals) name the agent, lane, change and exact action. The six classes
  (`keychain-or-credentials`, `real-network-or-live-service`, `scope-or-design-gap`, `send-message`,
  `ui-or-manual-check`, `other`) match the owner's lane history, including keychain lookups,
  live probes, scope questions and `git push`.

## 6. Integration checks

- [x] 6.1 Run the module suite with `--rerun-each 10`; verify with `bun test apps/core/src/app/approval --rerun-each 10`.
- [x] 6.2 Verify: `openspec validate --all --strict` and `bun run check:fast`. Both must exit 0. Record the results here as directed by the owner.

  **Post-review PASS at `568a2a82`.** The lead ran both gates outside the lane sandbox.
  `openspec validate --all --strict` exited 0 (18/18). `bun run check:fast` exited 0
  with `check:fast: all green`.

  | Check | Result | Scope |
  |---|---|---|
  | Format | PASS | 63 files |
  | Lint | PASS | 55 files |
  | CSS motion | SKIP | |
  | Typecheck | PASS | 5 projects |
  | Tests | PASS | 119.6s across `@talktalk/core`, shell, protocol and testkit |
  | Tests `--rerun-each 10` | PASS | 44.6s across 23 files |
  | `design:status:check` | PASS | |

  An earlier run at the same HEAD failed only in `apps/shell/test/release-routes.test.ts`.
  Under load it took 5296 ms against a 5 s timeout. This change leaves `apps/shell`
  untouched. The file passed 3/3 in isolation.

  Re-review confirmed that `59ef13a3` closed the `effectId` gap. All four new tests
  failed on `afcccf41`, and all 83 approval tests passed with the fix.

  **Earlier sandbox run at `4f0b6594`.** The strict OpenSpec checks passed (18/18).
  `bun run check:fast` exited 1 with writes restricted to the worktree. The affected
  package suite passed 3310 tests and failed the same 101 tests as the restricted run
  before review. The lane harness uses `/private/tmp/ttl-*` and fails with `EPERM` under
  this restriction. Format, lint, typecheck, the ten reruns of 22 changed test files
  and design status passed. CSS motion was skipped.

  **Pre-review PASS (2026-12-13).** The owner delegated verification to the lead, who ran both gates
  outside the lane sandbox at worktree HEAD `d8b5d226`. The owner requested this local record
  and prohibited opening a PR.

  - `openspec validate --all --strict` exited 0.
  - `bun run check:fast` exited 0 with `check:fast: all green`. Format passed (49 files),
    lint passed (45 files), CSS motion was skipped and typecheck passed. The `@talktalk/core`
    tests passed in 150.0s. The `--rerun-each 10` step passed in 42.5s across 18 files.

  The lead's earlier run had one timeout in `apps/core/src/lanes/tt-server/bounds.test.ts`.
  “A repeat is judged by the stored call” took 5153 ms against a 5 s limit while a real
  launchd test was running. This change left the file untouched. All eight tests in that
  file passed in each of three isolated runs.

## 7. Adversarial review follow-up

- [x] 7.1 Restrict deduplication to pending questions and timed-out tt pickup. Verify with `bun test apps/core/src/app/approval/questions`.
- [x] 7.2 Escalate failed automatic deliveries to the owner under “Authorization scope and uncertainty”. Verify with `bun test apps/core/src/app/approval/delivery`.
- [x] 7.3 Reconcile late journal proof with failed delivery and unknown effects. Verify with `bun test apps/core/src/app/approval/ack packages/protocol`.
- [x] 7.4 Preserve rule, grant, owner and timer provenance through Codex delivery (INV-APPROVAL-004). Verify with `bun test apps/core/src/app/approval/answer apps/core/src/adapters/codex/decisions.test.ts`.
- [x] 7.5 Explain the control fence, same-item replacement, network release and pending peers in design D10. Show the destination warning on owner cards. Verify with `bun test apps/core/src/app/approval/decide apps/core/src/app/approval/supersede`.
- [x] 7.6 Preserve both delivery failures when a disconnect affects repeated questions in the same transaction (INV-APPROVAL-001). Verify with `bun test apps/core/src/app/approval/questions`.
- [x] 7.7 Verify the reviewed code with `bun test apps/core/src/app/approval --rerun-each 10` and `openspec validate --all --strict`. Record the post-review gate result under 6.2.

  At `4f0b6594`, the module suite passed 79/79 and 790/790 over ten runs.
  `openspec validate u2-decision-relay --strict`, `openspec validate --all --strict`
  and `bun run ratchet` passed. The design registry and protocol agreed on all 146 transitions.

## 8. Late automatic reply after an owner choice

- [x] 8.1 Match the original automatic effect after an owner answer replaces it. Verify live acknowledgement and restart with `bun test apps/core/src/app/approval` and `openspec validate u2-decision-relay --strict` (INV-OUTBOX-002).

  Before the fix, all four cases in `ack/automatic.test.ts` failed. Late accept and
  restart reported `Expected: "done"` and `Received: "unknown"`. Owner write and
  clear reported `Expected: "failed"` and `Received: "unknown"`.
  After the fix, 83/83 approval tests passed. Strict validation passed for the change
  and for all 18 OpenSpec items. The owner card warns that denying cannot undo a
  delivered accept and shows the actual outcome. The approval retains the owner's
  choice separately.

- [x] 8.2 manual: Record the owner's D4 sign-off for the additional approval and question transitions from `delivery_failed` in `7407239c`.

  On 2026-12-13 the owner approved these transitions in chat with the lead. Design D4
  and the protocol delta record the scope and the journal proof required for delivery.
