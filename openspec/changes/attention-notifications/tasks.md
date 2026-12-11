# Tasks: attention-notifications (C10)

Tests follow ADR 0003 §2.4: sans-IO unit tests of the item and candidate reducers, property tests with
fast-check, integration on a real SQLite file through C1's store with fake origins and a fake
`NotificationPoster`, shell tests with a fake Tauri bridge and a fake `NotifierRequestPort`. No wall clock; leases and expiry use the injected Clock.

## 1. Core domain (`apps/core/src/attention/**`)

- [x] 1.1 Item model, states and reducer (open, answered, superseded; reopen only via the delivery-failure path), kinds with answerable or navigational flag, code-enumerated options per kind and tier, question items driven by the `question` entity (G-18). Verify: `bun test apps/core/src/attention/item.test.ts` (table-driven; property test that the reducer emits only listed transitions).
- [x] 1.2 Dedupe keys and the one-open-per-key rule, including the re-ask-after-answer link. Verify: `bun test apps/core/src/attention/dedupe.test.ts` with INV-ATTN-002 in titles, covering replay, concurrent creation (CAS) and the different-lane case.
- [x] 1.3 Transition observer for state/reason changes: derive items and candidates from registry data for every `(entity, state)`; fallback item for unclassifiable origins; named `notifyWhen` predicates with unknown-notifies. Verify: `bun test apps/core/src/attention/observer.test.ts`, including the registry-driven completeness test over every `notify: true` state and a synthetic `job.*` set, `question.pending`/`question.delivery_failed`, and the conditional rules (`blocked` reasons `owner_input`/`merge_conflict`/`remote_diverged`; `awaiting_merge` `ci_green` or `ci_failed`) (INV-NOTIFY-001, INV-NOTIFY-003, INV-ATTN-003).
- [ ] 1.3a CI first turns green while `awaiting_merge`: depends on `store-observer-field-updates`. Observer accepts `fieldsChanged: readonly string[]` (temporarily optional for the merged store); real field-only delivery is not yet verified. Verify: `bun apps/core/src/attention/testing/ci-first-green.ts` exits 0. Current result: assertion fails, expected one candidate, actual zero. The anticipated callback contract is covered by `bun test apps/core/src/attention/field-observer.test.ts`; that passing test does not verify store delivery.
- [x] 1.4 Atomicity: fault injection at every statement of an item-creating transition. Verify: `bun test apps/core/src/attention/atomic.test.ts` (INV-ATTN-003, INV-STORE-001).
- [x] 1.5 Redaction of stored question text and of notification content; code templates only for bodies. Verify: `bun test apps/core/src/attention/content.test.ts` over 100 randomized fixtures containing secret patterns and agent text (INV-NOTIFY-002, INV-NOTIFY-006).

## 2. Answer path and count (`apps/core/src/attention/**`)

- [x] 2.1 `attention.answer` handler with the `OriginResolver` port, option validation, receipts, `stale_origin` and `invalid_args` errors, for approval and question items. Verify: `bun test apps/core/src/attention/answer.test.ts` with fake resolvers: current, stale generation, cleared request, unknown option, duplicate commandId, two simultaneous answers, question `delivery_failed` reopen (INV-ATTN-004).
- [x] 2.2 Model-based test of interleavings: answer, agent clear, cancel, restart, reopen on delivery failure. Verify: `bun test apps/core/src/attention/interleave.test.ts` with the deterministic scheduler (INV-ATTN-004, INV-APPROVAL-002 interplay).
- [x] 2.3 Needs-you query, topic and cap rule. Verify: `bun test apps/core/src/attention/count.test.ts` including a randomized event-sequence test that the topic always equals the number of open items (INV-ATTN-001).
- [x] 2.4 Candidate table, notification worker (claim CAS with lease, `NotificationPoster` port and in-memory fake, result recording, attempt bound, permission-pending rule), expiry when the entity leaves the state. Verify: `bun test apps/core/src/attention/candidate.test.ts` (two workers race, handled before claim, lease lapse, three failures, denied → authorized re-post once; INV-NOTIFY-004, INV-NOTIFY-005) and an assertion on the store's statement counter that the observer adds at most a fixed number of statements per observed transition (the number is set in the test).
- [ ] 2.5 Replay the 27 answered lane questions of `B:evalInventory.U2` as fake-agent transcripts. Verify: `bun test apps/core/src/attention/u2-replay.test.ts` reports 27 of 27 items opened in the same commit, 0 duplicates, 0 stale deliveries, 27 of 27 with agent, lane and change named.

## 3. Suppression and shell part (`apps/core/src/attention/**`, `apps/shell/src/notifications/**`)

- [x] 3.1 Core suppression from `presence`: latest frame per connected shell, dropped on disconnect, rule of `states.md` §3. Verify: `bun test apps/core/src/attention/suppress.test.ts` (unfocused, focused and visible, focused elsewhere, no shell connected, disconnect mid-sequence) and the 100-sequence randomized test of the acceptance metrics.
- [x] 3.2 Shell part: `presence` reporting on focus and visibility changes read from C4's visible subjects registry, permission banner from `settings.notificationPermission`, onboarding step calling the injected `NotifierRequestPort`, dock badge that does not clear on disconnect; no posting code. Verify: `bun test apps/shell/src/notifications` using a fake Tauri bridge and a fake port (presence frames sent, banner for `denied` and `not_determined`, one port call per onboarding action, badge kept on disconnect) and `rg -n "plugin-notification|sendNotification" apps/shell/src` prints nothing.
- [ ] 3.3 Wording catalogue for every `notify: true` state in Simplified Chinese, taken from registry labels and code templates. manual: the owner reads the title and body of every state printed by `bun apps/core/src/attention/print-catalogue.ts` and approves or edits the wording. Catalogue prepared in `apps/core/src/attention/wording-catalogue.md`; completeness verified with `bun test apps/core/src/attention/catalogue.test.ts`. Awaiting owner wording approval.

## 4. Integration and gates

- [x] 4.1 Golden check with the Slice 1 fake journey: every approval, question, review and merge state produces an item or candidate and the journey needs 0 owner progress asks. Verify: `bun test apps/core/src/attention/journey.test.ts`. Includes shared-request and atomic re-ask regressions in both write orders; CI is already green at merge entry, with first-green field delivery tracked separately in 1.3a.
- [ ] 4.2 Register INV-ATTN-001..004 and INV-NOTIFY-001..006 ids in test titles. Verify: `bun test packages/protocol/test/invariant-registry.test.ts` (after C0 registers them from this spec).
- [ ] 4.3 Final gates. Verify: `openspec validate --all --strict` and `bun run check:fast` both exit 0.
