# Tasks: shell-lanes-approvals (C14)

Owned paths: `apps/shell/src/{lanes,review,approval,settings}/**` and tests under `apps/shell/test/{lanes,review,approval,settings}/**`. Isolation per ADR 0003 §2.4: the C4 channel fake and shared transcripts, injected clock, no real core, no real Keychain; the canary credential is a fixture string.

Gating: groups 2 to 7 and 8 need design D1 approved under `design/screens/` (ADR 0002 G1); group 1 (approval card) needs only C0 and C4. Every group needs C0 and C4 merged. Where a task says blocked on D1, do not start it before the owner's approval is recorded in the PR.

## 1. Approval card and queue (approved design)

- [x] 1.1 Port `ApprovalCard` to `apps/shell/src/approval/` driven by projection props and a command callback; all eight registry states, tiers 1 to 3, receipts, details, note. Verify: `bun test apps/shell/test/approval/card.test.ts` renders a fixture per registry state and asserts word, glyph key and actions come from the registry; `bun run lint` is clean.
- [x] 1.2 Tier rules: tier 3 has no 本任务内允许 in the DOM; the answer command never carries a task scope for tier 3. Verify: `bun test apps/shell/test/approval/tier3.test.ts` (INV-SURFACE-002), including a type-level test that the tier 3 command type has no `allow_for_task`.
- [x] 1.3 Sending, acknowledgement and no optimistic receipts. Verify: `bun test apps/shell/test/approval/sending.test.ts` with an injected clock: busy control, `aria-busy`, 15 s label from the registry, receipt only after the projection says so (INV-SURFACE-001).
- [x] 1.4 Delivery failed, superseded, expired, stale (core not connected) behaviours. Verify: `bun test apps/shell/test/approval/terminal-states.test.ts`: 重试 issues a new command only on owner action, superseded drops the typed note and sends nothing, expired is `inert`, stale makes actions `aria-disabled` and focusable with the reason.
- [x] 1.5 Queue (full card plus peeks), keyboard set, focus management, live region. Verify: `bunx playwright test -c apps/shell/playwright.config.ts approval-queue approval-keyboard` covers ⌘↩, ⌥⌘↩ (ignored on tier 3), ⌘⌫ (ignored while typing), ↩ in note, Space, Esc, arrows, focus after resolve, announcement text; the keyboard table lives in one file.
- [x] 1.6 Network approval line and permission-widening variant: network shows destination and per-destination note; permission widening hides allow-for-task and shows the requested items (subset selection is blocked on D1). Verify: `bun test apps/shell/test/approval/variants.test.ts` for network; `manual:` owner approves the permission-widening layout in D1.
- [x] 1.7 Baselines for every state in light, dark, reduced motion, compared with `design/prototypes/heroui/baseline/` and `design/screens/approval-card/baseline/`. Verify: `bunx playwright test -c apps/shell/playwright.config.ts baseline-approval`; diff gallery attached; `manual:` owner checks the gallery.

## 2. Lanes board and dispatch (blocked on D1)

- [x] 2.1 Lanes board rows, ordering by registry priority, aggregation in the title capsule, middle truncation with tooltip, absolute times, no refresh control. Verify: `bun test apps/shell/test/lanes/board.test.ts` (ordering table-driven over all task states) and `bunx playwright test -c apps/shell/playwright.config.ts lanes-a11y` which asserts the accessibility tree has no control named like refresh, reload, update or check progress.
- [x] 2.2 Empty and first-use poem state. Verify: `bun test apps/shell/test/lanes/empty.test.ts` checks exact text and attribution against `design/system/voice.md` §2 (final text per D1).
- [x] 2.3 Dispatch sheet: preflight refusal, coverage gaps, credential names, first-dispatch default-check confirmation, single command. Verify: `bun test apps/shell/test/lanes/dispatch.test.ts` with preflight fixtures (invalid change, no ready instance, active lane, clean) and a double-click test asserting one `commandId`.
- [x] 2.4 Lane detail timeline: steps, fix rounds, 60 s freeze, stop control, open lane, cancel. Verify: `bun test apps/shell/test/lanes/detail.test.ts` and `bunx playwright test -c apps/shell/playwright.config.ts lanes-detail` (step failed to fixed morph, reduced motion).
- [x] 2.5 Needs-you section with the core's count, `routeFor`, C4's `registerVisibleItems` on every screen that shows items, open-from-notification for each attention kind. Verify: `bun test apps/shell/test/lanes/route.test.ts` covers 7 kinds plus a superseded item (INV-SURFACE-006) and the count-from-core case (3 vs 2 rows).
- [x] 2.6 Failed, blocked, cancelled presentation and retry. Verify: `bun test apps/shell/test/lanes/terminal.test.ts` over reasons `tests`, `agent_exit`, `agent_start`, `pr_closed`, `dependency`, `owner_input`.

## 3. Question card (blocked on D1)

- [x] 3.1 Question card with options and free text, states from the `question` entity (G-18): pending, sending, answered receipt, superseded, delivery_failed with 重新发送. Verify: `bun test apps/shell/test/approval/question.test.ts` asserts agent, lane, change id and exact question text, one `attention.answer` per answer, receipt only on `question.answered`, one `question.resend` per owner press on `delivery_failed`, and an inert receipt on `superseded`.

## 4. Review and acceptance (blocked on D1)

- [x] 4.1 Checklist, evidence bundle, tamper flags, binding and denied counts. Verify: `bun test apps/shell/test/review/evidence.test.ts` with fixtures: passed, failed, manual, needs-owner-review, tamper flags, ignored files reused.
- [x] 4.2 Accept gating and candidate binding; candidate changed under the screen. Verify: `bun test apps/shell/test/review/accept.test.ts`: 验收 inactive with count reason, command carries `candidateSha` and item ids (INV-SURFACE-003), confirmations dropped on a new candidate, `precondition_failed` (`stale_candidate`) shows the new state.
- [x] 4.3 Diff view virtualized above 500 lines. Verify: `bunx playwright test -c apps/shell/playwright.config.ts review-diff` asserts the DOM node count stays bounded for a 5,000-line fixture and no frame over 50 ms in the scroll probe (M3, M4).
- [x] 4.4 Send back with note and discard confirmation dialog. Verify: `bun test apps/shell/test/review/sendback.test.ts` (one command, note carried, dismiss sends nothing, Cancel default and leading, button 放弃任务).

## 5. Finalizing, merge-waiting, unknown outcome (blocked on D1)

- [x] 5.1 Finalize steps, `awaiting_merge` view with PR reference, CI state, 退回修复, open-PR command; no merge control. Verify: `bun test apps/shell/test/review/merge.test.ts` and a static test `bun test apps/shell/test/no-merge.test.ts` that the compiled command table contains no merge, close or approve command (INV-SURFACE-004).
- [x] 5.2 Unknown-outcome item with three actions, mark-result dialog, re-dispatch, no cleanup on `archive_unconfirmed`. Verify: `bun test apps/shell/test/review/unknown.test.ts` over reasons `lane_host_lost`, `verify_unclear`, `archive_unconfirmed` and assertion that no retry command exists in the item.

## 6. Settings: agents, templates, credentials (blocked on D1)

- [x] 6.1 Agents page: readiness words, coverage gaps, untested opt-in dialog, path, model, PATH and proxy fields. Verify: `bun test apps/shell/test/settings/agents.test.ts` for the four readiness states and the opt-in command; PATH/proxy save command with the "applies to lanes started afterwards" text.
- [x] 6.2 Repo template editor: fields, budget cap of 2, core validation errors, external effects not editable, credential injection confirmation, versioning note. Verify: `bun test apps/shell/test/settings/templates.test.ts` including core rejection of `bun` in the prefix list shown as the cause.
- [x] 6.3 Credentials page: states, masked entry sent once, never shown back, alert on remove, keychain-denied banner action. Verify: `bun test apps/shell/test/settings/credentials.test.ts` with the canary: after submit the DOM, console spy, storage and the `CommandClient` pending map hold no canary (INV-SURFACE-005); remove dialog restates the reference and dependents.

## 7. Surface coverage, copy, gates

- [x] 7.1 G1 checklists: one filled `screen-checklist.md` table per surface under the PR description (rows drawn or `n/a` with reason). Verify: `manual:` reviewer confirms each row is answered; `bun test apps/shell/test/checklist-evidence.test.ts` asserts every surface has baselines for each state it declares.
- [x] 7.2 Copy test for all C14 surfaces, reusing C4's copy checker without editing C4's `apps/shell/test/copy.test.ts` (Chinese-only, spacing, punctuation, internal-term list including lane, outbox, generation, receipt). Verify: `bun test apps/shell/test/review/copy-surfaces.test.ts`.
- [x] 7.3 Baselines light, dark, reduced motion for every state of every surface and contrast. Verify: `bunx playwright test -c apps/shell/playwright.config.ts baseline contrast` passes; owner reviews the gallery (`manual:`).
- [x] 7.4 Registry and lint discipline: no state words, colours, glyphs or spinners outside the registry components. Verify: `bun run lint && bun --cwd=design run lint` clean.

## 8. Integration

- [ ] 8.1 Register destinations (lanes, settings) through the C4 module registry and verify against the fake channel with the C16-style transcripts of a dispatch, approval and acceptance. Verify: `bunx playwright test -c apps/shell/playwright.config.ts work-surfaces-flow`.
- [ ] 8.2 Final gate. Verify: `openspec validate --all --strict` and `bun run check:fast`; paste both outputs in the PR (AGENTS R6). `manual:` owner records the D1 approval commit in the PR (G1).
