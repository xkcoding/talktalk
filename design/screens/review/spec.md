# Review / acceptance — spec (D1, Slice 1)

Serves vision U1 (verify, accept, merge, clean up), P2 (done = verified, never self-reported), P5, P8 (the owner reviews evidence, not code), D-002, §9 Q1–Q2. Architecture: overview §2.8 (verification inputs, steps, default-check fallback "needs owner review", tamper checks, acceptance, finalize), §2.6 (fix rounds ≤ 2, OD5), §2.8.3 (owner merges on GitHub; CI is the gate; OD4), §12.1 Q19 (default checks confirmed once), Q20 (CI fails after acceptance → notify + send back with CI log, no automatic fix). Pain addressed (current-state, step 02): 52% rework and verification returns — the checklist shows per task what was proven, by which command, and what the owner must still check; fix rounds show how often the agent needed correction.

Prototype: `prototypes/heroui/review.html?state=<name>`. Content: `content.json`. Structure: `src/d1/review.tsx`. Baselines: `baseline/<state>-<scheme>.png` (the window grows to show the whole pane; the action bar stays at the bottom). Shared rules: `../lanes-board/spec.md` § Shared.

## Anatomy (top → bottom)

0. Frame; title bar: back `任务` · change id · task state (`label`: 验证中 / 待你验收 / 收尾中 / 待合并 / 失败, with reason) · `打开工作区`.
1. Meta: repo · agent · branch · attempt · `候选 a41c9e2 · 目标 main @ 7d03b18` · `14:31 验证，用时 3 分 12 秒` (evidence is bound to candidate and target, overview §2.6.4).
2. *(finalizing)* **收尾** — numbered steps: 归档 OpenSpec 变更并提交 · 推送分支 · 创建 PR, each a `step.*` result; note 「已于 14:40 验收。收尾期间不能退回；目标分支有冲突时会回到这里。」
3. *(awaiting merge / CI failed)* **拉取请求** — `#42 add-approval-relay` · URL · note (merge rule, or the CI-failed rule) · CI checks as `step.*` rows · *(CI failed)* the failing log tail.
4. **任务清单** (from tasks.md as dispatched) — one row per task: number · title · either
   - the verification command (mono) + result (`step.done` · `step.failed → step.fixed` · `step.failed` · `step.running` · 未运行) + duration + output toggle, or
   - a neutral flag **需你检查** + 「没有可执行的验证命令；默认检查已运行」 (default-check fallback, G-12: a flag, not a state) or **手动检查** (`manual:` task), with an **已确认** checkbox the owner ticks after checking.
5. **默认检查** — note 「12月8日确认，用于没有验证命令的任务」; each command · where it was detected · result.
6. **完整性检查** — four passes as `step.done` items: commands unchanged vs dispatch · no deleted or skipped tests · no files outside the worktree · no credentials in the diff (overview §2.8.2 step 5). A hit would be a `step.failed` item and blocks acceptance until reviewed.
7. **自动修复** — `已用 1/2 轮`; one line per round: round · time · what failed and what happened.
8. **改动** — `9 个文件 · +221 −44`; per file: path (middle-truncated) · `+n −m`.
9. **Action bar** (window bottom): left — the reason accept is blocked, or `自动修复已用 1/2 轮`; right — `放弃` (ghost) · `退回修改` (tertiary, undo icon) · `验收` (primary). Positions never change between states.

## States

| `?state=` | Task state | What the owner sees | Bar |
|---|---|---|---|
| `verifying` | `task.verifying` · 2 分 | 1.1–1.3 done, 2.2 running, the rest 未运行; default checks 未运行; no integrity section; owner checkboxes disabled | none (nothing to decide yet) |
| `review` (default) | `task.awaiting_review` | all commands passed (1.2 failed → fixed in round 1); 2.1 confirmed, 2.3 and 3.1 not yet | `验收` inactive-but-focusable, reason 「还有 2 项要你确认」 shown in the bar and the tooltip |
| `send-back` | same | the bar expands: label 给 Codex 的修改说明 · text area (draft) · hint 「退回后任务回到运行，不占用自动修复轮次；完成后会再次验证、再次交给你验收。」 · 取消 · 退回 (primary) | expanded |
| `discard` | same | alert (below) over the review | — |
| `finalizing` | `task.finalizing` (G-1) · 1 分 | 收尾 section first (archive done, push running 1 分, PR 未运行); checklist read-only, all confirmed | none |
| `awaiting-merge` | `task.awaiting_merge` (G-8) | 拉取请求 with CI green; merge note | `在 GitHub 上合并` (primary, external) |
| `ci-failed` | `task.awaiting_merge` · PR 上的 CI 没有通过 (G-15) | CI `check` 失败 + log tail; note: CI failed after acceptance, send-back hands the log to Codex in the same worktree, outside the 2-round budget, re-verified and re-reviewed; never automatic (Q20) | `在 GitHub 上查看` · `带 CI 日志退回` (primary) |
| `failed` | `task.failed` · 测试未通过 | 1.2 失败 with its output open (three rounds); 自动修复 `已用 2/2 轮` | `放弃` · `重试` (primary); left: 「重试会从 7d03b18 新建第 2 次尝试；这次的工作区保留，便于对照。」 |
| `stale` | `task.awaiting_review` | banner `core.disconnected` · 更新于 14:31; content stays | `放弃` disabled; `退回修改` and `验收` inactive-but-focusable: 「核心未运行，暂时不能验收」 |

Not applicable: **first-use / empty / no-results** (a review always belongs to one task with evidence) · **loading** (`verifying` is the in-progress state; the evidence bundle's first fetch < 1 s, otherwise lanes-board skeleton rule) · **streaming** (none) · **partial** (a check's output that cannot be read shows 「输出读不到」 in that row; specified, not drawn) · **error** (verification infrastructure error is neither pass nor fix round: the row shows `step.failed` with the infra reason and `重新运行` for side-effect-free checks, overview §2.8.2 — specified, not drawn; see question 6) · **permission-denied** (none) · **unknown** (an unclear external check or unconfirmed archive moves the task to `outcome_unknown` → outcome-unknown screen). Target moved with a conflict (`task.blocked` · 目标分支已更新，合并有冲突, G-2) shows the finalize section with the failing step and `退回修改` (rebase fix turn) — specified, not drawn (question 7).

## Entities and placements

| Element | StatusKeys | Placement | `where` |
|---|---|---|---|
| Title state | `task.verifying/awaiting_review/failed`, `task.finalizing` (G-1), `task.awaiting_merge` (G-8, reason G-15) | `label` | H |
| Task results, default checks, finalize steps, CI checks, integrity items | `step.running/done/failed/fixed` | `label` / `icon` | W |
| Banner | `core.disconnected` | `row` | B |

Lifecycle and outcome stay separate: the task state is one derived word in the title; per-check outcomes are steps.

## Interaction states

| Control | hover | focus-visible | pressed | selected | disabled / inactive | busy | terminal |
|---|---|---|---|---|---|---|---|
| 已确认 checkbox | yes | ink ring | — | **ink** fill + paper check (not coral; question 2) | disabled while verifying and after acceptance | — | read-only after acceptance |
| Output toggle | yes | ring | .97 → 1 | chevron-down ↔ chevron-up morph | — | — | — |
| 验收 | yes | ring | .97 → 1 | — | inactive-but-focusable with the count reason, or stale reason | label + spinner while the core takes the lock; siblings disabled | becomes 收尾 section |
| 退回修改 / 退回 | yes | ring | .97 → 1 | — | stale | label + spinner | — |
| 放弃 | yes | ring | .97 → 1 | — | stale | — | — |

## Feedback per event

| Event | Channel | Notification | Copy |
|---|---|---|---|
| Verification passed | inline (state → 待你验收) + badge | yes (`task.awaiting_review`) | — |
| Verification failed, rounds left | inline (fix round row) | no | — |
| Verification failed, no rounds left | inline | yes (`task.failed`) | 测试未通过 |
| Accepted | inline (收尾 section) | no | — |
| PR ready, CI green | inline | yes, once (G-8 `notifyWhen`) | 待合并 |
| CI failed after acceptance | inline | yes (G-15) | PR 上的 CI 没有通过 |
| Merged, cleaned | inline; task leaves to 今天结束 | yes (`task.done`) | — |

## Destructive actions

| Action | Reversible? | Pattern |
|---|---|---|
| 放弃 (discard unmerged work) | no | alert (drawn, `discard`): 「放弃 add-approval-relay？」 「未合并的改动会随工作区一起删除（9 个文件，+221 −44），分支 change/add-approval-relay 也会删除。这一步不能撤销。」 · 取消 (default, leading, focused) · 放弃 (danger) |
| 退回修改 | yes in effect (another review follows) | no confirm; the note is shown in the lane timeline |
| 验收 | starts finalize; not undoable once pushed | no confirm: the checklist is the confirmation (all owner items ticked); question 3 |

## Waits

| Wait | Expected | Indicator | Cancel | Background |
|---|---|---|---|---|
| Verification | minutes | per-row spinner + elapsed after 60 s; title 验证中 · n 分 | 取消任务 (lane detail) | yes; notify when it needs the owner |
| Finalize | seconds to a minute | step spinner + elapsed | none (cannot be interrupted safely; overview §2.8.4) | yes |
| CI on the PR | minutes | CI rows `step.running` | — | yes; notify once on green or failure |

## Formats and overflow

Durations `0.4 秒`, `41 秒`, `3 分 12 秒`; times `14:31`; counts `9 个文件`, `7 项`; diff `+221 −44` (code colours, tabular). Paths middle-truncate keeping the file name (full in `title` + `aria-label`); commands truncate at the end (full in `title`). Status words never truncate. Longest case drawn: `apps/core/src/app/approval/delivery.test.ts`.

## Motion

| Change | Motion | Reduced |
|---|---|---|
| Row result running → done/failed | spinner morphs to outcome ≤ 400 ms | jump |
| failed → fixed | the second label enters with a crossfade `--motion-fast` | same |
| Output open / close | measured clip reveal + siblings FLIP `--spring-default`; chevron morph | crossfade |
| Send-back panel opens | bar grows by clip reveal from the bottom `--spring-default`; content above does not move (the pane shrinks) | crossfade |
| Accept → finalizing | 收尾 section enters at the top (`--spring-enter`), checklist FLIPs down | crossfade |
| Checkbox tick | HeroUI checkmark draw (CSS, `motion-reduce:transition-none`) | none |
| Alert | HeroUI enter/exit (CSS) | fade |

## Copy

No poem (never empty). Flags 需你检查 / 手动检查 and all bar copy in `content.json`; state words from the registry. "Needs owner review" is written as 需你检查 (open question 1).

## Accessibility

Checkbox labels include the task number and title (`2.3 审批卡片的快捷键与规格一致，已确认`). Output toggles have `aria-expanded`. Inactive buttons are `aria-disabled` with the reason in `aria-label`. The alert focuses Cancel. Diff counts carry `新增 n 行，删除 m 行`.

## Component mapping

| Part | HeroUI |
|---|---|
| Sections, rows | surface cards + `ul` |
| 已确认 | `Checkbox` (Content / Control / Indicator), ink override in `d1.css` |
| Output | `Button` (ghost icon) + `pre` |
| Bar | `Button` (primary / tertiary / ghost), `Tooltip`, `TextArea` |
| Discard | `AlertDialog` |

## Open questions for the owner

1. Wording for "needs owner review": 需你检查 (now), 待你确认, or 需人工核对?
2. Checked boxes in ink instead of coral (keeps 验收 the only accent) — accept this deviation from HeroUI's default?
3. Must every owner item be ticked before 验收 is enabled (now), or is 验收 itself the confirmation?
4. After acceptance, collapse the checklist and diff to one summary line each?
5. Send back from `ci-failed` restarts verification and review. Should it skip owner items already confirmed?
6. Draw the infrastructure-error row (`重新运行`) and the partial "输出读不到" row as baselines?
7. Draw `blocked · merge_conflict` (G-2) during finalize as its own state?
8. Shortcut ⌘↩ for 验收 on this screen (approval's ⌘↩ is window-wide only where an approval is active)?

## Evidence

See `../lanes-board/spec.md` § Evidence.
