# G1 screen checklists — shell-lanes-approvals (C14)

One filled [`design/system/screen-checklist.md`](../../../design/system/screen-checklist.md) per C14 surface (task 7.1).
The design answers for sections 2–8 already live in each `design/screens/<surface>/spec.md` (D1); the rows below
record what the **product** draws and which test or baseline shows it. Rows the product does not meet are marked
**gap**. The state list per surface is `apps/shell/src/review/work-surface-states.ts`;
`bun test apps/shell/test/checklist-evidence.test.ts` fails if a spec state is neither drawn nor deferred with a
reason, or if a drawn state lacks a light, dark or reduced-motion baseline.

Reviewer: owner (`manual:`) · prepared: 2026-12-11 · product baselines: `apps/shell/test/baseline/<surface>-<state>-{light,dark,reduced-light}.png`
(catalogue page `?demo=surface&surface=<surface>&state=<state>`, `VITE_CATALOGUE=1` builds only).

## Shared evidence (all surfaces)

| Check | Command / artifact | Result (2026-12-11) |
|---|---|---|
| Baselines light, dark, reduced motion | `bunx playwright test -c apps/shell/playwright.config.ts baseline contrast` | 191 passed (126 work-surface baselines, 39 approval-card baselines, C4 baselines and contrast) |
| Contrast, every declared state, both schemes | `contrast-work-surfaces.spec.ts` (text ≥ 4.5:1 or 3:1 large, glyphs ≥ 3:1; inactive controls exempt per WCAG 1.4.3) | 12 passed (6 surfaces × light/dark) |
| State coverage vs spec, baseline presence | `bun test apps/shell/test/checklist-evidence.test.ts` | 15 pass |
| Status registry | `bun --cwd=design run status:check` | 66 states in 12 entities valid; parity with `packages/protocol`, 0 problems |
| Lint (`status-tone`, `status-primitive`, `status-literal`, `icon-source`, `icon-morph`) | `bun run lint && bun --cwd=design run lint` | both exit 0 |
| Copy (voice.md: Chinese-only, spacing, punctuation, internal terms) | `bun test apps/shell/test/review/copy-surfaces.test.ts` | pass (task 7.2) |
| State catalogue | `apps/shell/test/baseline/catalogue-{light,dark,reduced-light}.png` (C4) | unchanged |

Checklist rows that hold for every surface, verified by the lint and copy tests above:

- [x] Status rendered only through `StatusIndicator` / `RiskChip` / `CountBadge` / `StatusCapsule`; no state word, colour or glyph literal in C14 code.
- [x] State words from the registry; no internal terms (lane, outbox, generation, receipt) in UI copy.
- [x] Mixed Chinese/Latin spacing, full-width punctuation, `“”` quotes.
- [x] No toasts; badges only for needs-you counts.
- [x] Reduced motion: every drawn state has a `reduced-light` baseline.
- [ ] Motion tokens beyond the step morph are **not verified by a product test** (row FLIP, clip reveals, card enter/leave). Only `lanes-detail.spec.ts` (step failed → fixed morph, reduced motion) covers motion.

## 1. approval-card

Spec: `design/screens/approval-card/spec.md` · product: `apps/shell/src/approval/` · baselines `approval-<state>-*` (task 1.7).

| Data state | Drawn as / where | Notes |
|---|---|---|
| first-use, empty, no-results | n/a — no card exists without a request (spec) | |
| loading | n/a — the request arrives complete; in-flight is `sending` | |
| streaming, partial | n/a — no AI prose; one projection row | |
| ready | `pending`, `pending-expanded`, `queued` | |
| stale | `stale`: actions `aria-disabled`, focusable, reason shown | task 1.4 |
| error | `delivery_failed` (spec `failed`): 未送达 + 重试, never automatic | task 1.4 |
| offline | `stale` (core not connected) | |
| permission-denied | n/a — no macOS permission | |
| unknown | n/a — an approval has no unknown outcome | |
| registry states | `sending`, `sending-slow` (15 s label), `allowed_once`, `allowed_for_task`, `denied`, `expired` (`inert`), `superseded`, `tier3` | tasks 1.1–1.3 |

Destructive: approvals follow the approval-card spec, not a dialog. Keyboard: `approval-keyboard.spec.ts`.

## 2. lanes-board

Spec: `design/screens/lanes-board/spec.md` · product: `apps/shell/src/lanes/LanesBoard.tsx`, `DispatchSheet.tsx`.

| Data state | Drawn as / where | Notes |
|---|---|---|
| first-use | `first-use`: poem 「行到水穷处，坐看云起时。」 王维《终南别业》, no action | `empty.test.ts` |
| empty | `empty`: poem, 今天结束 stays below | |
| no-results | n/a — no filter or search in Slice 1 (spec) | |
| loading | `loading`: skeleton rows in two groups, no spinner | the 1 s threshold is the caller's; the component draws skeletons when told |
| streaming | n/a — no AI content | |
| partial | n/a — one snapshot query: all or nothing → error | |
| ready | `ready` | |
| stale / offline | `offline`: banner, content kept, row actions inactive-but-focusable with the reason | |
| error | `error`: core's cause + next step + 重试 | |
| permission-denied | n/a — no macOS permission | |
| unknown | per row: `task.outcome_unknown` | |
| extra | `dispatch`: preflight, coverage gaps, credential names, first-dispatch default-check confirmation | task 2.3 |

No refresh control: `lanes-a11y.spec.ts`. Middle truncation and absolute times: `board.test.ts`.

## 3. lane-detail

Spec: `design/screens/lane-detail/spec.md` · product: `apps/shell/src/lanes/LaneDetail.tsx`.

| Data state | Drawn as / where | Notes |
|---|---|---|
| first-use, empty, no-results | n/a — a task always has its dispatch event (spec) | |
| loading, streaming, partial | n/a per spec (snapshot; structured trace; journal-unreadable line specified, not drawn) | |
| ready | `running`, `question`, `approval` | |
| answered | `answered`: running task, settled approval receipts | **gap**: no 已回答 question receipt in the timeline; `LaneDetail` has no question rows |
| stale / offline | as review `stale` (spec); `LaneDetail` takes `stale` | not separately baselined, per spec |
| error | lanes-board error block (spec) | |
| unknown | opens outcome-unknown (spec) | |
| extra | `failed`: failed step + terminal card with 重试 | task 2.6 |

Destructive: 取消任务 uses the HeroUI `AlertDialog` (Cancel default and leading). 60 s freeze: `detail.test.ts`.

## 4. needs-you

Spec: `design/screens/needs-you/spec.md` · product: `apps/shell/src/lanes/NeedsYou.tsx` with `ApprovalCard` and `QuestionCard`.

| Data state | Drawn as / where | Notes |
|---|---|---|
| first-use | same as empty (spec) | |
| empty | `empty`: poem 「闲坐小窗读周易，不知春去几多时。」 叶采《暮春即事》, no count | |
| no-results, loading, streaming, partial, error | n/a per spec | |
| ready | `ready`: approval card (accent, shortcuts), question card (no accent), 3 rows | count comes from the core (`route.test.ts`, 3 vs 2 rows) |
| answered | `answered`: question collapsed to its receipt, count 4 项 | |
| offline | `offline`: badge and count hidden, cards in their stale state (actions not operable), row actions inactive-but-focusable | |
| permission-denied | n/a | |
| unknown | a row: `task.outcome_unknown` | |

## 5. review (review, finalize, merge)

Spec: `design/screens/review/spec.md` · product: `apps/shell/src/review/` (`ReviewScreen`, `SendBackDiscard`, `FinalizeMergeViews`, `AwaitingMergeView`).

| Data state | Drawn as / where | Notes |
|---|---|---|
| first-use, empty, no-results | n/a — a review always belongs to one task with evidence (spec) | |
| loading | `verifying` is the in-progress state | |
| streaming, partial | n/a per spec | |
| ready | `review`, `verifying`, `finalizing`, `awaiting-merge`, `ci-failed`, `failed` | accept gating and candidate binding: `accept.test.ts` |
| stale | `stale`: banner, 验收 and 退回修改 inactive-but-focusable with the reason | |
| error | verification infra error specified, not drawn (spec question 6) | |
| permission-denied | n/a | |
| unknown | moves to outcome-unknown (spec) | |
| extra | `merge-conflict` (G-2, spec "specified, not drawn"), `done` | task 5.1 |
| send-back | `send-back`: the bar expands into the note panel | `sendback.test.ts` |
| discard | `discard`: modal alert over the review (showModal, Tab kept inside) restating object, branch and commit count; 取消 leading and focused; 放弃任务 | `modal-dialogs.spec.ts` |

No merge control anywhere: `no-merge.test.ts` (INV-SURFACE-004).

## 6. outcome-unknown

Spec: `design/screens/outcome-unknown/spec.md` · product: `apps/shell/src/review/UnknownOutcomeView.tsx`.

| Data state | Drawn as / where | Notes |
|---|---|---|
| first-use, empty, no-results, loading, streaming | n/a per spec | |
| partial | journal-unreadable line specified, not drawn | |
| ready | n/a — the screen *is* the unknown data state | |
| unknown | `unknown` (`lost_contact`), `archive` (`archive_unconfirmed`, no cleanup), `lane-host-lost` (extra, task 5.2) | three actions, no retry: `unknown.test.ts` |
| mark | `mark`: 已完成 / 失败 radio, note, 标记 | |
| redispatch | `redispatch`: confirmation restating the possible repeat | drawn inline in the card, not as an alert over the screen |
| marked | **deferred**: after 标记 the task leaves `outcome_unknown`; the view has no marked receipt | listed in `work-surface-states.ts` |
| stale / offline | as review `stale` (spec) | |
| error | lanes-board error block (spec) | |

## 7. settings

Spec: `design/screens/settings/spec.md` · product: `apps/shell/src/settings/`.

| Data state | Drawn as / where | Notes |
|---|---|---|
| first-use / empty | `templates-empty`, `credentials-empty`: poem + one action | |
| no-results, loading, streaming, partial | n/a per spec (per-row `checking` / detection states) | |
| ready | `agents`, `agent-untested` (opt-in confirmation), `agent-not-installed`, `templates`, `credentials` (可用 · 已失效 · 未设置 · 检查中) | `agents.test.ts`, `templates.test.ts` |
| permission-denied | `credentials-denied`: every row `keychain_denied`, inline block + 打开钥匙串访问, row actions disabled | |
| credential-enter | secure field, value never shown back | canary: `credentials.test.ts` (INV-SURFACE-005) |
| credential-remove | modal alert restating the credential and its dependent templates; 取消 leading and focused; 删除 | `modal-dialogs.spec.ts` |
| stale / offline, error | as elsewhere (spec) | |
| unknown | n/a | |

**Gap** (`templates`): 保存模板 also uses the accent colour, so the view has two accented actions; the spec makes
确认默认检查 the view's one accent.

## Deviations for the owner's decision

1. Resolved (review finding 11): all seven confirmations are modal dialogs. The spec draws mark result, re-dispatch and agent opt-in inline in the card; they are now modal over the screen.
2. Lane detail `answered` lacks the 已回答 question receipt in the timeline.
3. Outcome-unknown `marked` is not drawn.
4. Settings `templates` has two accented actions.
5. Motion beyond the step morph has no product test.
6. Expired and superseded approval cards are flattened but no longer faded: at the spec's dimming their text fell to 3.03–4.38:1 (review finding 12). The approval-card spec says "dimmed".
7. The live review has no inline candidate diff: no protocol message carries it, so the owner inspects the candidate through 打开工作区 (`task.openLane`). Needs a C0/C12 addition.
8. Live merge waiting shows the core's aggregate CI state (`task.pr.ci`) as one check; per-check names and the failing log tail are not in the protocol.
