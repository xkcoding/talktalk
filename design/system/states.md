# 躬行 — states and feedback

Rule zero: **the same thing in the same state looks and behaves the same everywhere.** A state is
rendered only by `StatusIndicator` from the registry `status.json`; screens never pick their own
colour, glyph, word or motion for a state. Owner sign-off 2026-12-09 (all eight decisions in §7).

Sources are cited per rule as [Apple], [NNG], [Carbon], [Primer], [Fluent], [Atlassian], [Polaris],
[HAX], [PAIR], [AI SDK], [assistant-ui]; see §8.

## 1. Data states every screen must define

Each screen's design artifact (G1) draws every applicable state or marks it "n/a" with a reason.

| State | Meaning | Rule |
|---|---|---|
| first-use | Module never had data | Module poem (voice.md §2, hint level) + at most one primary action [Carbon, Primer, NNG] |
| empty | Had data, now cleared (e.g. all approvals handled) | Same poem; action only if useful [Atlassian] |
| no-results | Filter/search matched nothing | Different from empty: search poem + "清除筛选" [Polaris] |
| loading | First fetch of structured content | Thresholds §4 |
| streaming | AI content arriving | Own state: caret + `aria-busy`; never a skeleton or spinner over content [AI SDK] |
| partial | Some regions failed | Render what loaded; inline error where it failed; hide counts that can't be trusted; **never show an empty state for owner-created content** [Primer degraded] |
| ready | Normal | No indicator [Apple] |
| stale | Showing last snapshot while the core is unreachable | Content stays; quiet `更新于 14:02`; actions needing fresh state inactive with the reason [Apple alerts] |
| error | Whole region failed | Cause + next step, 1–2 sentences; never invent a cause, never apologise, never bare "出错了" [Atlassian, PAIR] |
| offline | Core daemon disconnected, or provider/network unreachable | Persistent banner until resolved; content goes stale [Primer] |
| permission-denied | macOS permission or scope denied | Say what is needed + button to the right System Settings pane; don't hide the feature [HAX G10] |
| unknown | Outcome cannot be known (vision P5) | Own glyph and word; owner actions only, never automatic retry |

Entities report **lifecycle and outcome separately**; the UI shows one derived display state
(GitHub Checks `status`+`conclusion`, assistant-ui `incomplete`+`reason`).

## 2. Interaction states

HeroUI / React Aria hooks: `[data-hovered]`, `[data-focus-visible]`, `[data-pressed]`,
`aria-selected` / `aria-current`, `[aria-disabled]`, `[data-pending]` + `aria-busy`, `inert`.

- Hover is never the only path to information or an action (keyboard parity).
- Focus ring: neutral ink (ADR 0002 §2.6), never accent, ≥ 3:1.
- Pressed: scale .97 → 1 on `--spring-snappy`.
- Selected: tile + ink bar; never colour alone.
- Disabled only for a prerequisite the owner can see. If it needs explaining, use an **inactive but
  focusable** control with a tooltip [Primer, Carbon].
- Busy: keeps its label, adds a spinner, siblings disabled.
- Terminal items (expired card) are `inert` but stay readable.

## 3. Feedback channels (speak only when needed — vision P1)

| Channel | Use for | Never for |
|---|---|---|
| **Inline** (default) | Every item state change: trace line, receipt, row status, field error [Apple, NNG] | — |
| **Badge** (rail, dock) | Unread count and the needs-you count only; cap `99+`; cleared as soon as read [Apple] | Sole signal |
| **Banner** (window/pane) | System degradation: core disconnected, provider down, Keychain denied; one per pane; errors carry an action [Primer, Fluent] | Item outcomes |
| **Toast** | **None**, except an undo snackbar after a reversible destructive action: 8 s, paused on hover/focus, keyboard reachable, ⌘Z also works [Primer, NNG, Atlassian] | Errors, anything needing action |
| **macOS notification** | Window not focused or item not visible, **and** the event needs the owner or a result is ready: needs-you, task done (verified), delivery late/failed, outcome unknown, background error. One per event, no repeats, no secrets [Apple; deliberate deviation from "errors go in alerts", because a hidden window can only be reached by a notification] | Progress, info |
| **Alert / modal** | Owner-initiated irreversible action with no undo (delete a Bot with its memory, remove a credential, discard unmerged work) [Apple, NNG] | Approvals (always inline), undoable actions |

Destructive actions: **undo over confirm** when reversible [NNG, Apple]. Confirm dialogs restate the
object, use a verb button (`删除`, never 确定/是), Cancel is default and leading, destructive style.
Agent approvals are not confirmations; they follow the approval-card spec.

## 4. Waits and progress

| Expected wait | Show |
|---|---|
| < 1 s | Nothing (don't render before 1 s) [NNG] |
| 1–10 s | Indeterminate spinner (single module) or skeleton (structured region, first load only) [NNG, Carbon] |
| ≥ 10 s | Determinate when measurable (`第 3/6 步`); otherwise spinner + elapsed (`已工作 27 秒`); always a stop/cancel [NNG, Apple] |
| > a few minutes | Becomes a background item; notify on finish [Carbon] |

- Never switch spinner → bar; a bar never moves backwards; no vague 加载中 — name the work [Apple, Fluent].
- One spinner per region [Atlassian]. A transient success confirmation stays 1.5 s [Carbon].
- **Long tasks (decision 3):** the glyph rotates only while visible and under 60 s; after that it
  freezes upright and the elapsed time carries liveness, updated each minute. Replaces DESIGN.md's
  "stop progress at 60 s".

## 5. Formats and overflow

| Kind | Rule |
|---|---|
| Time (transcript, receipts) | Absolute, tabular: `14:02` · `昨天 14:02` · `周三 14:02` · `12月3日` · `2025年12月3日` |
| Time (lists) | `刚刚` under 1 min, then the same absolute forms; never mix relative and absolute on one screen |
| Duration | `0.8 秒` (< 10 s) · `41 秒` · `3 分 12 秒` · `2 小时 5 分` |
| Counts | number + space + measure word: `3 个提交`, `2 条未读`; badges cap `99+`; ≥ 10 000 → `1.2 万` |
| Sizes | `2.1 KB`, one decimal |
| Truncation | Names: trailing ellipsis. Paths/branches: **middle**, keep the file name. Full value in tooltip and `aria-label`. **Status words and times never truncate**; labels give way to them |

## 6. Status vocabulary

### 6.1 Kinds — tone, glyph, priority are fixed per kind

| Kind | Colour role | Glyph (Lucide canonical) | Priority |
|---|---|---|---|
| `needs_owner` | accent text (coral; never a fill) | `hand` | 1 |
| `unknown` | warning text | `circle-question-mark` | 2 |
| `error` | danger text (wine) | `circle-x` | 3 |
| `warning` | warning text (olive) | `triangle-exclamation-point` | 4 |
| `active` | foreground (ink) | `loader-circle` | 5 |
| `queued` | muted | `circle-dashed` | 6 |
| `success` | success text (leaf) | `circle-check` | 7 |
| `ended` | muted | `circle-slash` | 8 |
| `idle` | muted | — | 9 |

- **Accent means "your move" (decision 1).** The coral fill stays the one primary action; coral text
  or glyph marks only items waiting on the owner.
- **Hues shared with risk tiers (decision 2):** warning = external (olive), error = irreversible
  (wine); told apart by glyph and word.
- **Aggregation:** a parent shows its highest-priority child kind (Bot over its tasks, group over
  its Bots, the title capsule) [Carbon].
- **Circular glyph family (decision 6):** every run outcome is circular so `loader-circle` morphs
  into it (M1-E1). Trace `check`/`x` → `circle-check`/`circle-x`; approval outcomes →
  `circle-check`/`circle-slash`.

### 6.2 Entities

Placements: R rail/list badge · H header/title capsule · W row (lists, trace, inbox) · I inline in
transcript · B banner · N macOS notification.

**Bot** — projection of its sessions and tasks (core computes it).

| State | 中文 | Glyph | Kind | Where |
|---|---|---|---|---|
| idle | 空闲 | — | idle | H |
| working | 工作中 | `loader-circle` | active | R H W |
| needs_owner | 等你处理 | `hand` | needs_owner | R H W N |
| error | 出错 | `circle-x` | error | R H W N |
| model_unavailable | 模型不可用 | `cloud-off` | warning | R H W B |

Typing dots mean only "a reply is being written in that conversation"; the spinner means the Bot is
working.

**Conversation**

| State | 中文 | Glyph | Kind | Where |
|---|---|---|---|---|
| idle | — | — | idle | — |
| streaming | 正在回复 | caret (I) / typing dots (R) | active | I R |
| stopped | 已停止 (reason: 回复已保留) | `square` | ended | I |
| failed | 回复中断 | `circle-x` | error | I (+ manual 重试) R |
| reconnecting | 正在重新连接 | `loader-circle` | active | B (after 1 s) |
| unread (counter) | N 条未读 | count badge | — | R, dock |

**Task / lane**

| State | 中文 | Glyph | Kind | Where |
|---|---|---|---|---|
| queued | 排队中 | `circle-dashed` | queued | W H |
| running | 运行中 | `loader-circle` | active | W H R |
| waiting_approval | 等你审批 | `hand` | needs_owner | W H R N |
| blocked | 受阻 (+ reason) | `octagon-pause` | warning | W H (N if only the owner can unblock) |
| verifying | 验证中 | `loader-circle` | active | W H |
| awaiting_review | 待你验收 | `scan-eye` | needs_owner | W H R N |
| finalizing | 收尾中 | `loader-circle` | active | W H |
| awaiting_merge | 待合并 (+ reason: PR 上的 CI 没有通过) | `git-merge` | needs_owner | W H R (N when CI is green or failed) |
| done | 已完成 | `circle-check` | success | W H N |
| failed | 失败 (+ reason) | `circle-x` | error | W H N |
| cancelled | 已取消 | `circle-slash` | ended | W |
| outcome_unknown | 结果未知 | `circle-question-mark` | unknown | W H R N |

`done` only after verification (P2). `failed` → `queued` only by explicit owner 重试 (new attempt).
`outcome_unknown` actions: 查看记录 · 标记结果 · 重新派发 — never automatic (P5).

**Approval** (risk tier stays a separate chip: word + glyph + colour)

| State | 中文 | Glyph | Kind | Where |
|---|---|---|---|---|
| pending | 待审批 | tier glyph (card) / `hand` (rows) | needs_owner | I W R N |
| sending | 正在发送 → after 15 s 等待对方确认 | `loader-circle` in the button | active | I |
| allowed_once | 已允许一次 | `circle-check` | success | I W |
| allowed_for_task | 本任务已允许 | `shield-check` | success | I W |
| denied | 已拒绝 | `circle-slash` | ended (neutral — decision 7) | I W |
| expired | 已过期 | `clock` | ended | I W |
| superseded | 已失效 (+ 已被新请求取代 / 任务已结束) | `replace` | ended | I W |
| delivery_failed | 未送达 | `triangle-exclamation-point` | error | I W N |

**Risk tiers** (RiskChip: word + glyph + tone): scope 超出范围 (`square-dashed`, default, tier 1) ·
external 外部 (`arrow-up-right`, warning, tier 2) · irreversible 不可逆 (`trash`, danger, tier 3) ·
credential 凭据 (`key-round`, danger, tier 3) · trust_config 信任配置 (`shield-cog`, danger, tier 3).

**Question** (an agent's informational question: Codex `requestUserInput` or `tt ask`; the attention
item of kind `question` carries needs-you and dedupe)

| State | 中文 | Glyph | Kind | Where |
|---|---|---|---|---|
| pending | 待回答 | `message-circle-question-mark` | needs_owner | I W R N |
| sending | 正在发送 → after 15 s 等待对方确认 | `loader-circle` | active | I |
| answered | 已回答 | `circle-check` | success | I W |
| superseded | 已失效 (+ 任务已结束 / 对方已撤回请求) | `replace` | ended | I W |
| delivery_failed | 未送达 | `triangle-exclamation-point` | error | I W N |

**Coding agent** (instance readiness; settings): ready 就绪 (`circle-check`, success) ·
not_installed 未安装 (`package-x`, warning) · not_logged_in 未登录 (`log-in`, warning) · untested
版本未验证 (`flask-conical`, warning). All W, none notify.

**Scheduled job / source**

| State | 中文 | Glyph | Kind | Where |
|---|---|---|---|---|
| job.scheduled | 已排期 (row shows 下次 周一 09:00) | `calendar-clock` | queued | W |
| job.running | 运行中 | `loader-circle` | active | W H |
| job.delivered | 已送达 (row shows 14:02) | `circle-check` | success | W N |
| job.late | 已延迟 (+ why) | `clock-exclamation-point` | warning | W N |
| job.failed | 失败 (+ why) | `circle-x` | error | W N |
| job.paused | 已暂停 | `circle-pause` | ended | W |
| job.needs_owner | 等你处理 (e.g. 需要验证码) | `hand` | needs_owner | W R N |
| source.ready | — | — | idle | — |
| source.auth_expired | 授权已失效 | `hand` | needs_owner | W N |
| source.unreachable | 无法访问 | `cloud-off` | warning | W |

**File**: reading 读取中 (`loader-circle`, active) · ready (—) · too_large 文件过大 (`circle-x`, error) ·
unsupported 格式不支持 (`circle-x`, error) · missing 已移动或删除 (`file-question-mark`, warning).

**Credential** (value never rendered): not_set 未设置 (`circle-dashed`, queued) · checking 检查中
(active) · valid 可用 (`circle-check`, success; settings only) · invalid 已失效 (`circle-x`, error;
raises a needs-you item) · keychain_denied 钥匙串已拒绝 (`lock`, warning).

**Step** (trace lines and the trace summary): running 运行中 (`loader-circle`, active) · done 已完成
(`circle-check`, success) · failed 失败 (`circle-x`, error) · fixed 已修复 (`circle-check`, success).

**Counters** (unread, needs-you) are ink count badges, never danger red: red means error only. The
新消息 divider is ink as well.

**Core connection** (owned by the shell transport): connected (—) · reconnecting 正在重新连接
(active, B after 1 s) · disconnected 核心未运行 (`unplug`, warning, B + 启动; data goes stale).

Glyph names must be canonical in the pinned Lucide (aliases rejected by `status:check`). The registry
`status.json` is authoritative for exact labels and glyphs; this table mirrors it.

### 6.3 Single source of truth

Each projection carries `{ state, since, reason?, asOf }` — `since` drives elapsed time, `reason`
maps to copy, `asOf` drives the stale stamp. The core owns task `outcome_unknown` / `verifying` /
`done`, approval `expired` / `superseded` / `delivery_failed` (ack timers live in the core), job
`late`, Bot aggregation and `model_unavailable`, and the needs-you count (one query feeds rail, dock
and notifications). The shell owns only `core.*`. Until the protocol package exists (after step 05),
`status.json` holds the enum; afterwards `status:check` asserts both key sets are equal.

### 6.4 Motion per state change (motion.json tokens, M1–M5, M1-E1)

| Change | Motion | Reduced motion |
|---|---|---|
| Into active | spinner fades in, `--ease-standard` · `--motion-fast` | spinner breathes |
| Active → terminal | morphicons `loader-circle` → outcome glyph, ≤ 400 ms; rotation settles upright | jump |
| Into needs_owner | one-shot scale .9 → 1 `--spring-enter` + opacity; **no looping pulse** | fade |
| Into error / warning / unknown | crossfade `--motion-fast`; no shake, no flash | same |
| Item collapses into receipt | FLIP + clip, `--spring-default` | crossfade |
| Count changes | crossfade the number; no rolling digits | same |

## 7. Owner decisions (2026-12-09, all approved)

1. Accent = "your move": coral text/glyph for needs-owner items alongside the coral primary fill.
2. Status hues shared with risk-tier hues, separated by glyph and word.
3. Long tasks: spinner freezes after 60 s in view; elapsed time carries liveness.
4. No toasts except the undo snackbar.
5. Background errors reach the owner by macOS notification.
6. Circular glyph family for run outcomes (trace and approval glyphs change).
7. Denied is neutral (`ended`), not an error.
8. ADR 0002 gains gate G5 "state coverage".

## 8. Enforcement

- Registry: `status.json` (canonical) → `bun run status:build` → `status.ts`
  (`type StatusKey`, `STATUS satisfies Record<StatusKey, Spec>`).
- One component: `StatusIndicator({ status, placement: "dot" | "icon" | "label" | "row", since?, reason? })`
  — no colour, icon, label or className props. Risk tiers use `RiskChip` with the same discipline.
- Lint (design/scripts/lint.ts, then product code):
  `status-tone` (status colour utilities only inside StatusIndicator/RiskChip) ·
  `status-primitive` (no Spinner/Chip/Badge used as status elsewhere) ·
  `status-literal` (registry labels never written outside the registry).
- `status:check`: schema valid; glyphs exist under canonical names; transitions point at real
  states; no two states of one entity identical; labels ≤ 6 characters (reasons excepted); key set
  equals the protocol enum once it exists.
- Contrast gate covers every status colour on every surface it can sit on.
- State catalogue page renders every entity × state × placement; baselined light / dark / reduced
  motion (G5).
- Screen checklist: `screen-checklist.md` (G1).

Sources: Apple HIG (feedback, loading, progress-indicators, alerts, notifications, undo-and-redo,
motion); NN/g (response-times, progress-indicators, skeleton-screens, confirmation-dialog,
empty-state, visibility-system-status); Carbon (status-indicator, empty-states, loading,
notification, disabled-states patterns); Primer (loading, degraded-experiences, notification-
messaging, empty-states, accessibility/toasts); Fluent 2 (MessageBar, Toast, Spinner, Dialog);
Atlassian (lozenge, flag, spinner, empty-state); Polaris (empty states, alerts); Microsoft HAX;
Google PAIR; vercel/ai `ui-messages.ts`; vercel/ai-elements; assistant-ui `types/message.ts`;
GitHub Checks API; Primer `StateLabel`, `@primer/stylelint-config`, `stylelint-polaris`.
