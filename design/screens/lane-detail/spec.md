# Lane detail — spec (D1, Slice 1)

Serves vision U1 (supervise without polling), U2 (decisions in context), P2, P3 (the mandate is visible), P4 (terminal output is not the result; the trace is), P5, P9. Architecture: overview §2.6 (lane, attempt, fix rounds, human takeover "open lane"), §2.7 (mandate, auto-decisions as trace lines, owner card), §2.11, §6, §7.1, §7.2. Pain addressed (current-state): asking an agent "where are you?" and scrolling terminals to reconstruct what happened.

Prototype: `prototypes/heroui/lane.html?state=<name>`. Content: `content.json` (+ the question from `../needs-you/content.json`, same item). Structure: `src/d1/lane.tsx`; reuses `ApprovalCard` (`src/App.tsx`) and `QuestionCard` (`src/d1/QuestionCard.tsx`). Baselines: `baseline/<state>-<scheme>.png`. Shared rules: `../lanes-board/spec.md` § Shared.

The UI never says "lane": the screen is the task's detail ("任务" back link, change id as title).

## Anatomy

0. Frame; sidebar 任务 selected. Title bar: back `任务` · change id · trailing: task state (`StatusIndicator label`, with reason and elapsed) · `打开工作区` (opens the owner's terminal at the worktree; overview §2.6 human takeover) · `取消任务` (ghost).
1. Meta line: repo · agent · branch (mono) · attempt.
2. **待你决定** — this task's open decision, the same component as in the needs-you section: question card or approval card; else 「没有待你决定的事。」 (muted, not a poem: the module is the timeline below, which is never empty).
3. **过程** — the timeline, oldest first, one row per item, time column 48 px:
   - *event* — dispatch, verification start, fix turn, finalize steps (plain sentence).
   - *trace group* — a run of steps with title and total time; each step is a trace line (`step.done` glyph / `step.failed → step.fixed` / `step.running` + elapsed); auto-decisions by the template appear here as lines (`按模板允许 · bun test transport（3 次）`, overview §2.7: "Auto-decisions are audit rows and appear as trace lines, not cards").
   - *approval receipt* — `approval.*` outcome word · command (mono) · `RiskChip` · the owner's note in quotes.
   - *question receipt* — the question card's `answered` receipt (question + quoted answer).
4. **权限范围** — the mandate as key/value: worktree, network, injected credentials, fix-round limit (from the repo template, overview §2.7).

## States

| `?state=` | Task state | Open decision | Timeline |
|---|---|---|---|
| `question` | `task.blocked` · 需要你补充信息 · 22 分 | question card, one option preselected (send enabled, owns the accent) | dispatch → trace 1.1–2.2 (with fixed step and auto-allow line) → allowed-once receipt (`rm …ws-legacy.ts`, 不可逆) → denied receipt (`git push`, 外部, note) → trace 3.1 |
| `answered` | `task.running` · 1 分 | none | … + 已回答 receipt (14:32) + live trace 实现 3.2 with `step.running` |
| `approval` | `task.waiting_approval` · 3 分 | approval card for `git push origin change/owner-socket` (the moment before it was denied) | up to the 13:02 receipt |
| `running` | `task.running` · 12 分 | none | full + live trace (one done, one running step) |

Not applicable: **first-use / empty / no-results** (a task always has at least its dispatch event) · **loading** (the timeline arrives with the task snapshot; long journals page in older items on scroll — skeleton rows at the top, open question 3) · **streaming** (agent prose is not shown; the trace is structured) · **partial** (journal unreadable → inline line in the timeline 「这段记录读不到」 — specified, not drawn) · **stale / offline** (banner + inactive actions exactly as the review `stale` state; not repeated) · **error** (task snapshot failed → lanes-board error block) · **permission-denied** (none) · **unknown** (the task state `outcome_unknown` opens the outcome-unknown screen instead).

## Entities and placements

| Element | StatusKeys | Placement | `where` |
|---|---|---|---|
| Title state | `task.*` (+ G-1, G-8) | `label` | H |
| Trace lines | `step.done/failed/fixed/running` | `icon` / `label` | W |
| Approval receipts | `approval.allowed_once`, `approval.denied`, `allowed_for_task`, `expired`, `superseded`, `delivery_failed`; `risks.*` | `label`, `RiskChip` | I W |
| Question | `question.*` (G-18) | card / receipt | I W |

## Interaction states

As the needs-you spec for the cards. `打开工作区`: tertiary; inactive-but-focusable when the worktree is gone (reason in tooltip). `取消任务`: ghost; opens an alert (below). Timeline rows are read-only; trace groups may collapse (open question 1).

## Feedback per event

| Event | Channel | Notification | Copy |
|---|---|---|---|
| New step / event | inline row appended (no auto-scroll if the owner scrolled up; "跳到最新" button) | no | — |
| Decision opens | card enters 待你决定 + badge | yes | registry |
| Decision resolved | card → receipt appended to the timeline | no | outcome word |
| Fix round starts | event row `自动修复第 1/2 轮：<failed check>` | no | — |

## Destructive actions

| Action | Reversible? | Pattern |
|---|---|---|
| 取消任务 | no (`task.cancelled` is terminal; queued sends are superseded; the worktree is kept) | alert: 「取消 owner-socket？」 「Codex 会被停止，排队中的回答不再发送。工作区保留，可以之后放弃。」 · 取消 (default, leading) · `取消任务` (danger). Same component as the review discard dialog (drawn there) |

## Waits

Live steps: spinner while visible and < 60 s, then upright + elapsed (StatusIndicator). Long journals load older items on demand.

## Formats and overflow

Absolute times (`12:40`); durations `17 分 40 秒`; paths in step titles wrap; commands in receipts truncate with an ellipsis, full in `title`.

## Motion

| Change | Motion | Reduced |
|---|---|---|
| Item appended | opacity + translateY 8 px `--spring-enter` | fade |
| Card → receipt (moves from 待你决定 to the timeline end) | FLIP from the card's rect to the receipt's `--spring-default`, clip to receipt height | crossfade |
| Step running → done | spinner morphs to outcome ≤ 400 ms | jump |

## Copy

No poem (the timeline is never empty). Section titles 待你决定 · 过程 · 权限范围; 「没有待你决定的事。」.

## Accessibility

Timeline is a list; each step's state is text (word or `aria-label` on the glyph). Receipts are focusable `status` elements. New items are announced politely only when they are decisions or outcomes, not every step.

## Open questions for the owner

1. Collapse finished trace groups by default (one line each), expanding on demand?
2. Should the timeline show the agent's own summary messages, or only structured steps (P4 says terminal output is not the result)?
3. Paging older journal items: top skeleton vs. a "显示更早的记录" button?
4. Put 取消任务 in the title bar (now) or only in an overflow menu?

## Evidence

See `../lanes-board/spec.md` § Evidence.
