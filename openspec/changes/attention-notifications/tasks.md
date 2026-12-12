# Tasks: attention-notifications (C10)

Tests follow ADR 0003 §2.4: sans-IO unit tests of the item and candidate reducers, property tests with
fast-check, integration on a real SQLite file through C1's store with fake origins and a fake
`NotificationPoster`, shell tests with a fake Tauri bridge and a fake `NotifierRequestPort`. No wall clock; leases and expiry use the injected Clock.

## 1. Core domain (`apps/core/src/attention/**`)

- [x] 1.1 Item model, states and reducer (open, answered, superseded; reopen only via the delivery-failure path), kinds with answerable or navigational flag, code-enumerated options per kind and tier, question items driven by the `question` entity (G-18). Verify: `bun test apps/core/src/attention/item.test.ts` (table-driven; property test that the reducer emits only listed transitions).
- [x] 1.2 Dedupe keys and the one-open-per-key rule, including the re-ask-after-answer link. Verify: `bun test apps/core/src/attention/dedupe.test.ts` with INV-ATTN-002 in titles, covering replay, concurrent creation (CAS) and the different-lane case.
- [x] 1.3 Transition observer for state/reason changes: derive items and candidates from registry data for every `(entity, state)`; fallback item for unclassifiable origins; named `notifyWhen` predicates with unknown-notifies. Verify: `bun test apps/core/src/attention/observer.test.ts`, including the registry-driven completeness test over every `notify: true` state and a synthetic `job.*` set, `question.pending`/`question.delivery_failed`, and the conditional rules (`blocked` reasons `owner_input`/`merge_conflict`/`remote_diverged`; `awaiting_merge` `ci_green` or `ci_failed`) (INV-NOTIFY-001, INV-NOTIFY-003, INV-ATTN-003).
- [x] 1.3a CI first turns green while `awaiting_merge`: uses merged `Transition.fieldsChanged` (PR #18, `990ef98`). Verify: `bun test apps/core/src/attention/field-observer.test.ts` and `bun apps/core/src/attention/testing/ci-first-green.ts` exit 0. Real store commits produce one candidate and one post; a second changed green PR and a no-op green update do not renotify. Unrelated fields and `FieldPatch` removal stay silent, and re-adding green after removal is a new outcome event (review #2 supersedes the earlier episode-only rule), tracked via `ctx.record` without previous field values. Red-first evidence: the standalone command exited 1 before rebase (0 candidates, expected 1).
- [x] 1.4 Atomicity: fault injection at every statement of an item-creating transition. Verify: `bun test apps/core/src/attention/atomic.test.ts` (INV-ATTN-003, INV-STORE-001).
- [x] 1.5 Redaction of stored question text and of notification content; code templates only for bodies. Verify: `bun test apps/core/src/attention/content.test.ts` over 100 randomized fixtures containing secret patterns and agent text (INV-NOTIFY-002, INV-NOTIFY-006).

## 2. Answer path and count (`apps/core/src/attention/**`)

- [x] 2.1 `attention.answer` handler with the `OriginResolver` port, option validation, receipts, `stale_origin` and `invalid_args` errors, for approval and question items. Verify: `bun test apps/core/src/attention/answer.test.ts` with fake resolvers: current, stale generation, cleared request, unknown option, duplicate commandId, two simultaneous answers, question `delivery_failed` reopen (INV-ATTN-004).
- [x] 2.2 Model-based test of interleavings: answer, agent clear, cancel, restart, reopen on delivery failure. Verify: `bun test apps/core/src/attention/interleave.test.ts` with the deterministic scheduler (INV-ATTN-004, INV-APPROVAL-002 interplay).
- [x] 2.3 Needs-you query, topic and cap rule. Verify: `bun test apps/core/src/attention/count.test.ts` including a randomized event-sequence test that the topic always equals the number of open items (INV-ATTN-001).
- [x] 2.4 Candidate table, notification worker (claim CAS with lease, `NotificationPoster` port and in-memory fake, result recording, attempt bound, permission-pending rule), expiry when the entity leaves the state. Verify: `bun test apps/core/src/attention/candidate.test.ts` (two workers race, handled before claim, lease lapse, three failures, denied → authorized re-post once; INV-NOTIFY-004, INV-NOTIFY-005) and an assertion on the store's statement counter that the observer adds at most a fixed number of statements per observed transition (the number is set in the test).
- [x] 2.5 Replay 27 **synthetic fake-agent transcripts derived from committed aggregates only** in `scripts/baseline/out/baseline.json` (`B:evalInventory.U2`, per owner direction 2026-12-11); no historical/private transcripts are used. Verify: `bun test apps/core/src/attention/u2-replay.test.ts` reports 27 of 27 items opened in the same commit, 0 duplicates, 0 stale deliveries, 27 of 27 with agent, lane and change named. Covers current, stale-before-answer and stale-before-send schedules; corpus assertions preserve repository counts and the published notice-delay distribution summaries. Individual messages and correlations are invented and labeled synthetic.

## 3. Suppression and shell part (`apps/core/src/attention/**`, `apps/shell/src/notifications/**`)

- [x] 3.1 Core suppression from `presence`: latest frame per connected shell, dropped on disconnect, rule of `states.md` §3. Verify: `bun test apps/core/src/attention/suppress.test.ts` (unfocused, focused and visible, focused elsewhere, no shell connected, disconnect mid-sequence) and the 100-sequence randomized test of the acceptance metrics.
- [x] 3.2 Shell part: `presence` reporting on focus and visibility changes read from C4's visible subjects registry, permission banner from `settings.notificationPermission`, onboarding step calling the injected `NotifierRequestPort`, dock badge that does not clear on disconnect; no posting code. Verify: `bun test apps/shell/src/notifications` using a fake Tauri bridge and a fake port (presence frames sent, banner for `denied` and `not_determined`, one port call per onboarding action, badge kept on disconnect) and `rg -n "plugin-notification|sendNotification" apps/shell/src` prints nothing.
- [x] 3.3 Wording catalogue for every `notify: true` state in Simplified Chinese, taken from registry labels and code templates. manual: the owner reads the title and body of every state printed by `bun apps/core/src/attention/print-catalogue.ts` and approves or edits the wording. Catalogue prepared in `apps/core/src/attention/wording-catalogue.md`; completeness verified with `bun test apps/core/src/attention/catalogue.test.ts`. owner approved 2026-12-11, as-is.

## 4. Integration and gates

- [x] 4.1 Golden check with the Slice 1 fake journey: every approval, question, review and merge state produces an item or candidate and the journey needs 0 owner progress asks. Verify: `bun test apps/core/src/attention/journey.test.ts`. Includes shared-request and atomic re-ask regressions in both write orders; CI is already green at merge entry, with first-green field delivery verified separately in 1.3a.
- [x] 4.2 Register INV-ATTN-001..004 and INV-NOTIFY-001..006 ids in test titles. Verify: `bun test packages/protocol/test/invariant-registry.test.ts` (after C0 registers them from this spec).
- [x] 4.3 Final gates. Verify: `bun install --cwd=design --frozen-lockfile`, `openspec validate --all --strict`, `bun run check` (including `design:verify`), `bun run check:fast`, `bun test apps/core/src/attention apps/shell/src/notifications --rerun-each 10` and `committed --config committed.toml origin/main..HEAD` all exit 0. Cross-review gate results are recorded in `verification.md`; round-two gates passed, including design and ten repeats of all 19 attention/shell notification test files. Task 5.6 remains deferred and unticked independently of these gates.

## 5. Cross-review corrections (2026-12-11)

- [x] 5.1 One approval request produces one item candidate and post, independent of mirror order. Verify: `bun test apps/core/src/attention/journey.test.ts apps/core/src/attention/u2-replay.test.ts`.
- [x] 5.2 Notify each CI outcome change within an episode; dedupe identical repeats. Verify: `bun test apps/core/src/attention/field-observer.test.ts`.
- [x] 5.3 Permission observations survive source restart. Verify: `bun test apps/core/src/attention/candidate.test.ts`.
- [x] 5.4 Bound presence freshness, retry failed sends, and re-evaluate provisional suppression. Verify: `bun test apps/core/src/attention/suppress.test.ts apps/shell/src/notifications`.
- [x] 5.5 Measure U2 and journey candidates, posts, duplicates and events to notice. Verify: `bun test apps/core/src/attention/u2-replay.test.ts apps/core/src/attention/journey.test.ts`.
- [ ] 5.6 deferred: Bound relevant observer reads without full-table decoding. Lead decision 2026-12-11: retain this as a known performance limitation; do not change the store in C10. `ReadContext` lacks bounded/indexed transactional lookups, so the diagnostic reads 7 rows with 1 prior question and 202 with 40 (8 calls in both cases). Follow-up: a separate store change adds bounded/indexed transactional lookups, then C10 switches peer/item/candidate reads to that API. Verify after the follow-up: `bun test apps/core/src/attention/observer-cost.test.ts` with bounded-read assertions; the current diagnostic is not bounded-read acceptance.
- [x] 5.7 Recheck notification predicates before posting. Verify: `bun test apps/core/src/attention/field-observer.test.ts`.
- [x] 5.8 Distinguish same-millisecond re-entry using a durable monotonic sequence. Verified with accepted `failed → queued → failed` transitions; reverting the sequence yields 1 post instead of 2. Verify: `bun test apps/core/src/attention/field-observer.test.ts`.
- [x] 5.9 Exponential poster-unavailable backoff and visible exhausted delivery state. Verify: `bun test apps/core/src/attention/candidate.test.ts`.
- [x] 5.10 Assign notification activation and oldest-item selection to C15/C16 explicitly, with acceptance tasks. Verify: `bun test apps/core/src/attention/scope.test.ts` and `openspec validate --all --strict`.
- [x] 5.11 Exclude agent text from notification titles as well as bodies. Verify: `bun test apps/core/src/attention/content.test.ts`.

Round-one and round-two corrections and final gates are verified. Task 5.6 remains
unticked under the lead-authorized performance deferral. No draft PR or publication is authorized.

- [x] 5.6a Filter registry-unrelated transitions before reading attention data. Verify: `bun test apps/core/src/attention/observer-cost.test.ts` asserts zero reads (red: 4 calls / 80 rows; green: 0 / 0). The relevant-state read-volume diagnostic is informational; 5.6 remains unticked.

- [x] 5.1a Reuse the item candidate when an approval mirror arrives in a later commit. Verify: `bun test apps/core/src/attention/journey.test.ts` (red: one item but two candidates).

- [x] 5.7a Record synchronous poster exceptions after the immediate pre-post check. Verify: `bun test apps/core/src/attention/candidate.test.ts` (red: expected a resolved worker iteration, received a rejected promise).

- [x] 5.2a Track non-notifying CI outcomes so green after pending/unknown creates a fresh event. Verify: `bun test apps/core/src/attention/field-observer.test.ts` (red: expected 2 posts, received 1).

## 6. Round-two rework (2026-12-11)

- [x] 6.1 Final suppression after fresh confirmed visibility; no timer-driven durable rewrites (N1/N2). Supersedes 5.4's provisional rechecking of already-seen items. Verify: `bun test apps/core/src/attention/suppress.test.ts`.
- [x] 6.2 Adopt the explicit approval subject across commits; answer/sending/delivery-failed and suppression identity in all three orderings (N3). The shell registers both task and approval subject ids. Verify: `bun test apps/core/src/attention/approval-order.test.ts apps/shell/src/notifications`.
- [x] 6.3 No phantom successor when an approval settles while its task mirror waits. Verify: `bun test apps/core/src/attention/approval-settled.test.ts`.
- [x] 6.4 Serialize poster availability recovery under the drain guard so idle waits for in-flight posting (N5). Verify: `bun test apps/core/src/attention/candidate.test.ts`.

- [x] 6.4a Strengthen the deterministic N5 negative control and correct commit 0564839 evidence: the first transaction-barrier variant also passed before the fix; two serialized barriers expose `expected posted, received claimed` with the old worker. Verify: `bun test apps/core/src/attention/candidate.test.ts` (15 pass); the same regression with the pre-fix worker exits 1.

- [x] 6.5 Correct test-fixture typing exposed by the full gate and shorten the suppression requirement while retaining its scenarios. Verify: `bun run typecheck`, `bun test apps/core/src/attention/approval-settled.test.ts apps/shell/src/notifications`, and `openspec validate --all --strict`.
