# Tasks: attention-notifications (C10)

Tests follow ADR 0003 §2.4: sans-IO unit tests of the item and candidate reducers, property tests with
fast-check, integration on a real SQLite file through C1's store with fake origins, shell tests with a
fake Tauri bridge. No wall clock; leases and expiry use the injected Clock.

## 1. Core domain (`apps/core/src/attention/**`)

- [ ] 1.1 Item model, states and reducer (open, answered, superseded; reopen only via the delivery-failure path), kinds with answerable or navigational flag, code-enumerated options per kind and tier. Verify: `bun test apps/core/src/attention/item.test.ts` (table-driven; property test that the reducer emits only listed transitions).
- [ ] 1.2 Dedupe keys and the one-open-per-key rule, including the re-ask-after-answer link. Verify: `bun test apps/core/src/attention/dedupe.test.ts` with INV-ATTN-002 in titles, covering replay, concurrent creation (CAS) and the different-lane case.
- [ ] 1.3 Transition observer: derive items and candidates from registry data for every `(entity, state)`; fallback item for unclassifiable origins; named `notifyWhen` predicates with unknown-notifies. Verify: `bun test apps/core/src/attention/observer.test.ts`, including the registry-driven completeness test over every `notify: true` state and a synthetic `job.*` set (INV-NOTIFY-001, INV-NOTIFY-003, INV-ATTN-003).
- [ ] 1.4 Atomicity: fault injection at every statement of an item-creating transition. Verify: `bun test apps/core/src/attention/atomic.test.ts` (INV-ATTN-003, INV-STORE-001).
- [ ] 1.5 Redaction of stored question text and of notification content; code templates only for bodies. Verify: `bun test apps/core/src/attention/content.test.ts` over 100 randomized fixtures containing secret patterns and agent text (INV-NOTIFY-002, INV-NOTIFY-006).

## 2. Answer path and count (`apps/core/src/attention/**`)

- [ ] 2.1 `attention.answer` handler with the `OriginResolver` port, option validation, receipts, `superseded` and `already_resolved` results. Verify: `bun test apps/core/src/attention/answer.test.ts` with fake resolvers: current, stale generation, cleared request, unknown option, duplicate commandId, two simultaneous answers (INV-ATTN-004).
- [ ] 2.2 Model-based test of interleavings: answer, agent clear, cancel, restart, reopen on delivery failure. Verify: `bun test apps/core/src/attention/interleave.test.ts` with the deterministic scheduler (INV-ATTN-004, INV-APPROVAL-002 interplay).
- [ ] 2.3 Needs-you query, topic and cap rule. Verify: `bun test apps/core/src/attention/count.test.ts` including a randomized event-sequence test that the topic always equals the number of open items (INV-ATTN-001).
- [ ] 2.4 Candidate table, claim CAS with lease, report, expiry when the entity leaves the state. Verify: `bun test apps/core/src/attention/candidate.test.ts` (two posters race, handled before claim, lease lapse; INV-NOTIFY-004, INV-NOTIFY-005) and an assertion on the store's statement counter that the observer adds at most a fixed number of statements per observed transition (the number is set in the test).
- [ ] 2.5 Replay the 27 answered lane questions of `B:evalInventory.U2` as fake-agent transcripts. Verify: `bun test apps/core/src/attention/u2-replay.test.ts` reports 27 of 27 items opened in the same commit, 0 duplicates, 0 stale deliveries, 27 of 27 with agent, lane and change named.

## 3. Shell poster (`apps/shell/src/notifications/**`)

- [ ] 3.1 Poster, focus and visibility rules, one-per-event, suppression, permission state and banner, dock badge that does not clear on disconnect. Verify: `bun test apps/shell/src/notifications` using a fake Tauri bridge (post log, focus, permission, badge); cases: unfocused, focused and visible, focused elsewhere, permission denied then granted, restart after post.
- [ ] 3.2 Real-app check of notification identity and click. manual: build the app, trigger two candidates for one event and confirm one banner (replacement by identifier), confirm the posting app name and icon, and confirm a click brings the app forward to the queue; record the result in the PR.
- [ ] 3.3 Wording catalogue for every `notify: true` state in Simplified Chinese, taken from registry labels and code templates. manual: the owner reads the title and body of every state printed by `bun apps/shell/src/notifications/print-catalogue.ts` and approves or edits the wording.

## 4. Integration and gates

- [ ] 4.1 Golden check with the Slice 1 fake journey: every approval, question, review and merge state produces an item or candidate and the journey needs 0 owner progress asks. Verify: `bun test apps/core/src/attention/journey.test.ts`.
- [ ] 4.2 Register INV-ATTN-001..004 and INV-NOTIFY-001..006 ids in test titles. Verify: `bun test packages/protocol/test/invariant-registry.test.ts` (after C0 registers them from this spec).
- [ ] 4.3 Final gates. Verify: `openspec validate --all --strict` and `bun run check:fast` both exit 0.
