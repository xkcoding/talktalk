# Needs-you section and question card — spec (D1, Slice 1)

Serves vision U2 (a mid-task decision reaches the owner once, in context, and is routed back), U1, P1, P3 (authorization is explicit), P5, P9. Architecture: overview §2.7 (approval pipeline, owner card), §2.11 (attention items, dedupe, route-back, needs-you count), §6 rows "Agent asks permission", "Agent asks a question", DP-06, DP-07 (owner answers questions in v1), §7.2. Pain addressed (current-state): decisions relayed by hand between agent terminals and chat, and missed questions that stall a lane.

Prototype: `prototypes/heroui/needs.html?state=<name>`. Content: `content.json`. Structure: `src/d1/needs.tsx`; the question card is `src/d1/QuestionCard.tsx`; the approval card is the **real** `ApprovalCard` from `src/App.tsx` (now takes an optional `request`; the conversation keeps its fixture). Baselines: `baseline/<state>-<scheme>.png`. Frame, proposals, accent and evidence: see `../lanes-board/spec.md` § Shared.

## Purpose

The Slice 1 host for every open attention item. Approval cards and question cards are answered **here, inline**; review, merge and unknown-outcome items are rows that open their own screen. The same cards also appear in the lane detail (one lane) and the conversation (in context); answering in one place resolves them everywhere (one attention item, dedupe key; overview §2.11).

## Anatomy

0. Frame; sidebar **等你处理** selected (badge = open items). Title 等你处理; trailing `N 项` (open items, tabular).
1. Keyboard hint (keyboard icon, caption): `↑ ↓ 切换 · ⌘↩ 当前卡片的主操作 · ⌘⌫ 拒绝审批 · esc 离开输入框`.
2. Ordered list. Order rule (shared with the lanes board, `needsRank`): approvals (they expire, Q13) → questions (they hold an agent waiting) → review → merge (the agent is done) → unknown outcomes (kind priority 2); ties by the longest wait.
   - **Approval card** — unchanged approval-card component and behaviour (`../approval-card/spec.md`, states.md §6.2 Approval): Codex › notify-helper · tiers · `$ gh issue comment 41 --body-file notes.md` · impact · 允许一次 / 本任务内允许 / 拒绝 · details.
   - **Question card** (below).
   - **Rows**: id · `StatusIndicator row` (word, reason, elapsed) · note · action (`验收` → review, `查看` → review ci-failed / outcome unknown).
3. Active item: a 3 px ink bar on its left (selected = bar, never colour alone); `aria-current`.

## Question card (new component)

An agent's **informational** question (`tt ask` or Codex `item/tool/requestUserInput`), answered by the owner, routed back to the same lane and generation (overview §2.11 route-back; INV-APPROVAL-002). It is not an authorization: no risk tier, no allow/deny, and answering grants nothing.

| Part | Content |
|---|---|
| Header | avatar `Cx` · `Codex › owner-socket` · state label (`question.*`, caption) · time `14:09` |
| Question | `msg` 15/26 — the agent's text verbatim |
| Context | description, muted: which task, what each option costs (from the agent) |
| Options | enumerated answers the agent offered, as toggle buttons (one or none selected; selected = neutral tile, `aria-pressed`) |
| Answer | text area, placeholder `回答 Codex` (`，⌘↩ 发送` only on the active card) |
| Footer | `回答会送回同一任务；这是信息性问题，不是授权。` · **发送回答** (primary only when no approval is pending in view — one accent; otherwise tertiary) |

States (proposed entity `question`, G-18 — needs owner approval; words shared with approvals are read from the registry):

| State | Drawn as |
|---|---|
| `pending` (待回答, needs_owner, `message-circle-question-mark`) | full card; 发送回答 disabled until an option or text exists (visible prerequisite) |
| `sending` (正在发送 → after 15 s 等待对方确认) | button keeps its label + spinner (`isPending`); options and text disabled |
| `answered` (已回答, success) | one-line receipt in place: glyph · 已回答 · question · `Codex · 14:32`, then the answer quoted on the next line; focusable |
| `superseded` (已失效 · 任务已结束, ended) | receipt with reason; nothing was sent |
| `delivery_failed` (未送达 · 编码代理已断开，决定没有送到, error) | card stays; footer shows the reason; button becomes `重新发送` (manual, P5); task may go `outcome_unknown` |

`answered` is drawn (`?state=answered`, and in the lane detail); `sending`, `superseded`, `delivery_failed` are specified here and reachable in code but not baselined (open question 4).

## States

| `?state=` | What the owner sees |
|---|---|
| `ready` | Approval card (active, owns the accent and the shortcuts) · question card (no accent, no ⌘↩ hint) · 3 rows |
| `answered` | The question collapsed into its receipt; the approval card still active; count `4 项` |
| `empty` | Module poem 「闲坐小窗读周易，不知春去几多时。」 叶采《暮春即事》 (voice.md "Approvals inbox, nothing pending"); no action; no count |
| `offline` | Banner `core.disconnected`; the hint line becomes 「核心未运行，回答暂时发不出去」; cards `inert` and dimmed (readable, not operable); row actions inactive-but-focusable; no active bar |

Not applicable: **first-use** (same as empty: the module has no setup; the poem covers both) · **no-results** (no filter) · **loading** (cards are part of the shell snapshot; first paint < 1 s; otherwise the lanes-board skeleton rule applies) · **streaming** (no AI prose) · **partial** (one snapshot) · **error** (a failed snapshot shows the lanes-board error block; not repeated) · **permission-denied** (none) · **unknown** (a row: `task.outcome_unknown`).

## Entities and placements

| Element | StatusKeys | Placement | `where` |
|---|---|---|---|
| Approval card | `approval.pending/sending/allowed_*/denied/expired/superseded/delivery_failed`, `risks.*` | approval-card spec | I W |
| Question card | `question.*` (G-18) | `label` (header), `row` (reasons) | I W R |
| Rows | `task.awaiting_review`, `task.awaiting_merge` (G-8, reason G-15), `task.outcome_unknown` | `row` | W |
| Sidebar badge | needs-you count | `CountBadge` | R |
| Banner | `core.disconnected` | `row` | B |

## Interaction states

| Control | hover | focus-visible | pressed | selected | disabled / inactive | busy | terminal |
|---|---|---|---|---|---|---|---|
| Approval buttons | as approval-card spec | | | | | chosen button spinner | receipt |
| Option toggles | tile | ink ring | .97 → 1 | neutral tile + `aria-pressed` | while sending | — | — |
| 发送回答 | yes | ring | .97 → 1 | — | disabled until an answer exists | label + spinner, siblings disabled | receipt |
| Row action | yes | ring | .97 → 1 | — | inactive-but-focusable offline | — | — |
| List item | — | focus inside sets it active | — | ink bar + `aria-current` | — | — | resolved items are skipped by ↑ ↓ |

## Keyboard — proposals for the owner

| Key | Action |
|---|---|
| ↑ / ↓ | Move the active item (skips resolved receipts); not while typing |
| ⌘↩ | Active approval: 允许一次. Active question: 发送回答 |
| ⌥⌘↩ | Active approval: 本任务内允许 (ignored on tier 3) |
| ⌘⌫ | Active approval: 拒绝 (not while typing) |
| ↩ in the answer field | newline (questions may need prose); ⌘↩ sends |
| Esc | leave the text field |
| Tab | native order through the list |

After answering, focus moves to the next open item, else to the receipt.

## Feedback per event

| Event | Channel | Notification | Copy |
|---|---|---|---|
| New approval / question | inline (card enters at its place) + badge | yes (`notify: true`) | registry word |
| Answer sent and acknowledged | inline: card → receipt | no | 已回答 / approval outcome |
| Answer not delivered | inline on the card | yes (`delivery_failed` notifies) | reason |
| Question cleared (task ended) | inline receipt 已失效 | no | 任务已结束 |
| Core disconnected | banner | no | — |

## Destructive actions

| Action | Reversible? | Pattern |
|---|---|---|
| 拒绝 (approval) | no, but it is an agent approval | approval-card spec, not a confirmation |
| Sending an answer | no (the agent continues) | no confirm; the answer is shown in the receipt |

## Waits

| Wait | Expected | Indicator | Cancel | Background |
|---|---|---|---|---|
| Answer delivery (ack) | < 1 s | none < 1 s; then button spinner; after 15 s 等待对方确认 | — (the core's timer decides `delivery_failed`) | no |

## Formats and overflow

Times absolute (`14:09`); elapsed from StatusIndicator. Question text wraps (never truncates in the card); in the receipt it truncates with an ellipsis, full text in the lane detail. Commands wrap in the card (`overflow-wrap: anywhere`).

## Motion

| Change | Motion | Reduced |
|---|---|---|
| Card enters | opacity `--ease-out` · `--motion-enter`, translateY 12 px → 0 and scale .98 → 1 `--spring-enter`; items below FLIP `--spring-default` | fade |
| Card → receipt | FLIP + measured clip to receipt height `--spring-default`; ghost fades `--ease-in` · `--motion-base` | crossfade |
| Active bar moves | translateY between items `--spring-snappy` | jump |
| Question glyph → answered | morph `message-circle-question-mark` → `circle-check` ≤ 400 ms (morphicons) | jump |

## Copy

Poem: 「闲坐小窗读周易，不知春去几多时。」 叶采《暮春即事》. Question footer line, placeholder and button in `QuestionCard.tsx` (`Q_COPY`) — move to a fixture when the shell is built.

## Accessibility

Each item is an `li` with `aria-label` (lane, state word, reason) and `aria-current` when active. Cards are `article`s labelled `agent › lane`. Option toggles are `aria-pressed` buttons in a labelled group. One polite live region announces "已回答", approval outcomes and "未送达".

## Edge cases

- Several questions from one lane cannot exist (the agent blocks on one); several lanes can each have one.
- An approval and a question from different lanes: approvals first, the question loses the accent until the approval resolves.
- A question answered elsewhere (conversation, lane detail) collapses here into the same receipt.
- Long questions: the card grows; options wrap.

## Open questions for the owner

1. Order: approvals before questions (expiry), even when the question is older — agree?
2. Should ↩ send an answer (like a chat composer) instead of ⌘↩?
3. Should the question card allow "我不知道 / 你来决定" as a built-in option that tells the agent to choose?
4. Baseline `sending`, `superseded`, `delivery_failed` for the question card too (+6 PNGs)?
5. Approve G-18 (`question` entity) for C0, with these labels and glyph?

## Evidence

See `../lanes-board/spec.md` § Evidence (same commands; `needs-you` states are in `tests/d1.spec.ts`).
