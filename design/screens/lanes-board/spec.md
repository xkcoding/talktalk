# Lanes board — spec (D1, Slice 1)

Serves vision U1 (dispatch, supervise, verify, accept), U2 (decisions reach the owner once), P1 (speak only when needed), P2 (done = verified), P5 (unknown is never guessed), P9. Architecture: overview §2.6.5 (task lifecycle), §2.11 (attention, needs-you count), §6 (escalation paths), §7.1. Pain addressed (current-state, step 02): progress checks by polling lanes and asking agents — the board answers "what needs me, what is running, what ended" in one glance, with elapsed time instead of "are you done?" messages.

Prototype: `prototypes/heroui/lanes.html?state=<name>` (HeroUI v3, warm-coral, balanced radius; `&theme=light|dark`, `&controls=1`). Content: `content.json` (copy and rows; rows carry status keys, never state words). Structure: `prototypes/heroui/src/d1/lanes.tsx` + shared frame `src/d1/common.tsx`. Baselines: `baseline/<state>-<scheme>.png` (WebKit 2x, reduced motion, window 1280 wide; height grows to show the whole pane) from `tests/d1.spec.ts`.

## Shared across the D1 screens

These apply to every D1 spec (lanes-board, needs-you, lane-detail, review, outcome-unknown, settings).

- **Window frame** (`common.tsx`): sidebar 248 px — traffic lights · **等你处理** (inbox icon, ink count badge = needs-you count) · **任务** (list icon, aggregated status glyph of all live tasks) · Bot / 群组 (as the conversation screen) · **设置** at the bottom. Title bar 52 px: optional back button (arrow-left, "返回任务") · title · trailing (status label, actions). Banner slot below the title bar. Main pane scrolls (`data-scroll`); an optional action bar sits under it at the window bottom.
- **States are registry-driven.** Everything is drawn by `StatusIndicator` / `RiskChip` / `CountBadge` / `StatusCapsule` from `system/status.json` — except the proposals below, which `StatusIndicator` reads from `prototypes/heroui/src/status/proposed.ts` with the same discipline (kind fixes colour, motion, priority; the indicator carries `data-proposed="<gap>"`). `tests/d1.spec.ts` fails if any rendered key is neither.
- **Proposals awaiting C0** (overview §12.3; `status.json` belongs to C0, so D1 cannot write it):

  | Key | Label | Glyph | Kind | Gap | Status |
  |---|---|---|---|---|---|
  | `task.finalizing` | 收尾中 | `loader-circle` | active | G-1 | approved (OD9), label approved §12.1 |
  | `task.awaiting_merge` | 待合并 | `git-merge` | needs_owner | G-8 | approved as C0 input §12.1 |
  | reason `task.awaiting_merge.ci_failed` | PR 上的 CI 没有通过 | — | — | **G-15 (new)** | needs owner approval |
  | reason `task.blocked.merge_conflict` | 目标分支已更新，合并有冲突 | — | — | G-2 | approved |
  | reasons `task.outcome_unknown.{lane_host_lost, archive_unconfirmed, verify_unclear}` | see `proposed.ts` | — | — | G-9 | approved as C0 input |
  | reasons `task.failed.{agent_start, pr_closed}` | 编码代理没有启动 · PR 已关闭，没有合并 | — | — | G-11 | approved as C0 input |
  | `agent.{ready, not_installed, not_logged_in, untested}` | 就绪 · 未安装 · 未登录 · 版本未验证 | `circle-check` · `package-x` · `log-in` · `flask-conical` | success · warning ×3 | G-5 | approved (OD9); labels and glyphs proposed here |
  | `question.{pending, sending, answered, superseded, delivery_failed}` | 待回答 · (approval's words) · 已回答 · (approval's) · (approval's) | `message-circle-question-mark` · loader · `circle-check` · `replace` · `triangle-exclamation-point` | needs_owner · active · success · ended · error | **G-18 (new)** | needs owner approval; see needs-you spec |

  When C0 lands them, `proposed.ts` is deleted; screens pass the same keys, so nothing else changes.
- **Copy** lives in each screen's `content.json` (voice.md); registry words are read through `labelOf` / `reasonOf`, never retyped (`status-literal` lint).
- **Accent**: one coral fill per view. Row actions are neutral (`tertiary`); coral text/glyph marks only items waiting on the owner (states.md decision 1). Checked checkboxes are ink, not coral (`d1.css`; open question).
- **Icons** added to `system/icons.json` for D1 (via `icons:build`): `list-todo`, `settings`, `inbox`, `arrow-left`, `git-branch`, `git-pull-request`, `external-link`, `file-clock`, `undo-2`, `keyboard`, and the proposal glyphs `git-merge`, `package-x`, `log-in`, `flask-conical`, `message-circle-question-mark`.

## Anatomy

0. Frame (above). Title "任务"; trailing: `StatusCapsule` (`N 个任务` + the highest-priority live state; tooltip lists group counts).
1. Count line: `5 项等你处理 · 4 项进行中 · 1 项排队` (muted, `ui`).
2. Groups, each a caption heading over a surface card of rows, in this order:
   - **等你处理** — tasks with an open attention item: `task.waiting_approval`, `task.blocked(owner_input)`, `task.awaiting_review`, `task.awaiting_merge`, `task.outcome_unknown`. Order: approvals (they expire) → questions (they hold an agent) → review → merge → unknown; ties by longest wait (`needsRank`, shared with the needs-you section).
   - **进行中** — `running`, `verifying`, `finalizing`, `blocked(dependency)`; by kind priority, then longest wait.
   - **排队** — `queued`.
   - **今天结束** — `done`, `failed`, `cancelled` of today.
3. Row: line 1 change id (`ui` 500) + `repo · agent` (caption muted); line 2 `StatusIndicator` `row` (glyph · word · reason · elapsed after 60 s) + note (`第 4/7 项任务 · 自动修复 1/2 轮`, `PR #41`); optional line 3: the pending command (mono, truncates) + `RiskChip`, or the agent's question (one line). Right: start or end time (44 px, tabular) · action (72 px column; `审批` / `回答` / `验收` / `查看` / `重试`), absent for rows the owner cannot act on.

## States

| `?state=` | What the owner sees |
|---|---|
| `ready` | All four groups with the 13 fixture rows; capsule `10 个任务` with `hand` (an approval is first) |
| `first-use` | Module poem only: 「行到水穷处，坐看云起时。」 王维《终南别业》 (voice.md table, "Tasks / dispatch, nothing running"). No action: dispatch starts from a conversation (open question 1). No capsule |
| `empty` | Same poem in place of the live groups; **今天结束** stays below (owner content is never replaced by an empty state) |
| `loading` | First fetch only, after 1 s: skeleton rows in 等你处理 (3) and 进行中 (3); no spinner; never shown < 1 s |
| `offline` | Banner `core.disconnected` (核心未运行) + `更新于 14:31` + `启动核心`; content stays (stale); row actions inactive-but-focusable with tooltip 「核心未运行，操作暂不可用」; sidebar badge and aggregate glyph hidden (counts can't be trusted) |
| `error` | Core reachable but the snapshot query failed: 「无法读取任务列表：核心返回 SQLITE_BUSY。」 + 「任务仍在后台运行。可以现在重试读取。」 + `重试`. Cause is the core's code, not invented |

Not applicable: **no-results** (no filter or search in Slice 1; a repo filter is open question 3) · **streaming** (no AI content on this screen) · **partial** (the board is one snapshot query: all or nothing → `error`) · **permission-denied** (no macOS permission involved) · **unknown** (drawn per row: `task.outcome_unknown`).

## Entities and placements

| Element | StatusKeys | Placement | `where` | Aggregates |
|---|---|---|---|---|
| Row status | every `task.*` + `task.finalizing` / `task.awaiting_merge` (G-1, G-8) | `row` | W | — |
| Title capsule | live task keys | `StatusCapsule` → `dot` | H | highest priority of live tasks |
| Sidebar 任务 | live task keys | `icon` | R | highest priority |
| Sidebar 等你处理 | needs-you count | `CountBadge` (counter `tasks`, see question 4) | R | — |
| Pending command | `risks.*` | `RiskChip` | — | — |
| Banner | `core.disconnected` | `row` | B | — |

`since` is passed for every live row (elapsed after 60 s, spinner freezes upright); reasons come from the registry (`blocked.dependency`, `blocked.owner_input`, `failed.tests`, `outcome_unknown.lost_contact`) or G-15.

## Interaction states

| Control | hover | focus-visible | pressed | selected | disabled / inactive | busy | terminal |
|---|---|---|---|---|---|---|---|
| Row action button | HeroUI tertiary hover | neutral ink ring | .97 → 1 | — | inactive-but-focusable while offline (tooltip + `aria-label` reason) | — (navigates) | ended rows have no action except `重试` on failed |
| Sidebar items | ListBox hover | ring | — | tile (`bg-default`) + 500 weight | — | — | — |
| Capsule | tooltip on hover **and focus** | ring | — | — | — | — | — |
| Error `重试` | yes | ring | .97 → 1 | — | — | keeps label + spinner while re-reading | — |

Rows are not themselves buttons; the action is the keyboard path (Tab order: sidebar → rows' actions top to bottom). Open question 2: make the whole row open the lane detail.

## Feedback per event

| Event | Channel | Notification (window unfocused or row not visible) | Copy |
|---|---|---|---|
| Task enters a needs-you state | inline row moves into 等你处理 + badge count | yes (`notify: true` for waiting_approval, awaiting_review, outcome_unknown, blocked owner_input, awaiting_merge) | registry word + reason |
| Running → verifying → awaiting_review | inline (row moves group) | only `awaiting_review` | — |
| Done (merged + cleaned) | inline, row into 今天结束 | yes (`task.done`) | `PR #38 已合并，工作区已清理` |
| Failed | inline | yes | reason |
| Core disconnected | banner | no | 核心未运行 · 更新于 hh:mm |
| Snapshot error | inline block in the pane | no | cause + next step |

No toasts. Badge = needs-you count only, capped `99+`.

## Destructive actions

None on this screen. Cancel and discard live in lane detail and review (alerts there).

## Waits

| Wait | Expected | Indicator | Cancel | Background + notify |
|---|---|---|---|---|
| First snapshot | < 1 s usually | nothing < 1 s, then skeleton | — | — |
| Running / verifying / finalizing | minutes | row spinner (rotates < 60 s and visible), then upright + elapsed `12 分` | in lane detail (取消任务) | yes, they are background items; notify on needs-you or done |
| Queued | seconds | `circle-dashed` + note | — | — |

## Formats and overflow

| Field | Format | Truncation |
|---|---|---|
| Start / end time | absolute `14:02` (no relative times on this screen) | never |
| Elapsed | `12 分`, `2 小时 5 分` (StatusIndicator after 60 s) | never |
| Change id | as-is | trailing ellipsis; full in `aria-label` |
| Pending command | mono | trailing ellipsis, full in `title` |
| Status word | registry | never; reason gives way first |

Longest case drawn: `lane-sandbox-profile` with note `第 4/7 项任务 · 自动修复 1/2 轮`.

## Motion

| Change | Motion | Reduced |
|---|---|---|
| Row changes group | FLIP translate to the new position `--spring-default`; siblings FLIP | crossfade `--motion-fast` |
| New row arrives | opacity `--ease-out` · `--motion-enter`, translateY 8 px → 0 `--spring-enter` | fade |
| Row leaves (archived after today) | fade `--ease-in` · `--motion-base`, siblings FLIP | fade |
| State change in a row | registry motions (states.md §6.4): spinner → outcome morph ≤ 400 ms; into needs_owner one-shot scale .9 → 1 | jump / fade |
| Count changes | crossfade the number | same |
| Skeleton | HeroUI shimmer | static |

## Copy

- Poem: 「行到水穷处，坐看云起时。」 王维《终南别业》, hint level, Song 18/1.6.
- Group headings 等你处理 · 进行中 · 排队 · 今天结束 (JSON); registry words via StatusIndicator only.
- No internal terms: "lane" never appears in UI copy (title is 任务).

## Accessibility

Each row `aria-label` = id, state word, reason, agent. Capsule trigger label = `N 个任务，<top state>`. Inactive actions keep focus and say why. Contrast: as-rendered walk over every state, both schemes (`tests/d1.spec.ts`).

## Component mapping

| Part | HeroUI |
|---|---|
| Sidebar | `ListBox` (+ `Section`, `Header`), `Avatar`, `CountBadge` (`Badge`), `StatusIndicator` |
| Capsule | `StatusCapsule` (`Chip`) + `Tooltip` |
| Rows | plain `ul` in a surface card; `Button` (tertiary, sm); `RiskChip` (`Chip`) |
| Loading | `Skeleton` |
| Banner | flex bar + `StatusIndicator` + `Button` |

## Open questions for the owner

1. First-use has no action because dispatch starts in a conversation. Add `去对话里派发` as the single action?
2. Should the whole row open the lane detail (and the right-hand button stay as the shortcut)?
3. A repo filter (and thus a no-results state) — needed in Slice 1?
4. The registry has no needs-you counter; the badge uses `tasks` formatting. Add `counters.needs_owner` (cap 99) in C0?
5. G-15 (`awaiting_merge` reason `ci_failed`) and G-18 (`question` entity) are new — approve for C0?
6. 今天结束 keeps today's ended tasks. Keep "today", or "last 24 h", or a fixed count?

## Evidence

| Check | Command | Result |
|---|---|---|
| Baselines | `bunx playwright test -c prototypes/heroui/playwright.config.ts d1` (from `design/`) | 76 captures + 2 contrast runs pass |
| Contrast (warm-coral, every D1 state) | same, `d1 · contrast` → `prototypes/heroui/baseline/palettes/warm-coral/d1-contrast-{light,dark}.json` | 0 failing; worst text 5.49 / 5.6 |
| Registry, icons, lint | `bun run verify` | clean |
| Typecheck | `cd prototypes/heroui && bun run typecheck` | clean |
