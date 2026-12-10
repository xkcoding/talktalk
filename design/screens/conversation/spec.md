# Conversation — spec (private chat with one Bot)

Serves vision U2 (decisions relayed once, in context), U3 (Bot discussion that converges into a change), U4 (second opinions, via delegation), P1, P9. Purpose of the prototype: judge each direction beyond the approval card — prose, Markdown, code, steps, input.

Prototype: `index.html?direction=<id>&state=<name>` (`blend` default; `precise`, `editorial`, `tactile`, blend palette variants `blend-<palette>` — list in `../directions.js`); dev controls `&controls=1` (direction, blend palette, state, theme, motion, replay entrance); `&theme=light|dark`, `&motion=reduced|full`. Content (what is said, steps, table rows) lives in `content.json`; structure in `conversation.js`; layout in `conversation.css`; direction character in `directions/<id>/components.css`. The approval card is the real component from `../approval-card/approval-card.view.js` + `approval-card.css`, not a copy.

## Anatomy

UI copy is Simplified Chinese only (vision D-016, `../../system/voice.md`). The HeroUI prototype carries it; the vanilla prototype here still has English chrome around the shared Chinese content.

0. **Window title bar** (shared with approval-card): traffic lights · Bot avatar, name, mono sub-line (`私聊 · opus`, `新对话`) · lane capsule (`2 个任务`). Hairline separator; content clipped below it.
1. **Rail** (68 px): new conversation · Bots as avatars (架构师 current, 研究员 working, 评审 2 unread, 简报 idle; one-character avatars 架 / 研 / 评 / 简) · separator · one group chat (`躬行 核心`, 5 unread, Bots working) · owner avatar (lilac) at the bottom. No text; names live in `aria-label` and tooltips (e.g. `评审，2 条未读`). Current = tile + 4 px ink bar; unread = ink count badge; working = typing indicator badge.
   > Superseded by states.md §6.2 (Bot, Conversation): a working Bot shows the `bot.working` spinner (`StatusIndicator`); typing dots mean only that a reply is being written; unread is an ink count badge.
2. **Message scroller**: newest at the bottom, top/bottom fade masks, "scroll to latest" button when away from the bottom.
   - Divider `今天` (coss date divider); in `idle` an unread divider `新消息` before the reply.
   - Owner message: lilac bubble (tail corner in tactile/blend), mono time beneath.
   - Bot message: avatar · name · mono time, then parts in order: **Trace** → **Markdown** (heading, list with inline code, fenced TypeScript block with header + copy, 3-row table) → **approval card** (Codex › approval-relay, `git push`, state `pending`; actions `允许一次` / `本任务内允许` / `拒绝`; tiers `外部` / `超出范围` / `不可逆` / `凭据`) → **Markdown tail** that keeps streaming while the request waits (non-blocking relay) → **actions** (idle only: 复制 · 重试 · 追问 · mono time).
3. **Dock**: suggestion chips (idle, empty) · **Prompt input** card: attachment chip (`review-notes.md` · `2.1 KB` · remove) · multi-line textarea (auto rows; draft in `idle`) · footer: attach · placeholder `给架构师发消息` · permission pill (`先问我`, shield) · spacer · Bot/model indicator (`架 架构师 · opus ▾`) · keycap hint (`↩`, `esc` while streaming) · round submit.

## Trace

One summary row, collapsible into a group of lines; each line collapsible into its detail.

| Line | Icon | Description | Status (right) | Detail |
|---|---|---|---|---|
| 读取 3 个文件 | `files` | — | ✓ `0.8 秒` | mono paths |
| 搜索网页 | `globe` | `4 个来源` | ✓ `3.1 秒` | numbered source chips (domains) |
| 运行 bun test | `terminal` | — | ✓ `失败 → 已修复` (red → green) | hairline-framed output: failing run, fix, passing run |
| 编辑 decision.ts | `file-pen-line` | `+6 −2` | ✓ `1.2 秒` | diff (system `.diff`) |
| 核对任务 | `list-checks` | `6/6 已验证` | ✓ `2.0 秒` | the validate command |
| 委托研究员 | `bot` | `调研 U4 的评审 Bot` | spinner `运行中` → ✓ `14.6 秒` | one line |

> Superseded by states.md §6.1 (decision 6): trace outcomes use the circular family — `circle-check` / `circle-x` (registry `step.*`), not `check` / `x`; words and colours come from `status.json`.

Summary: spinner + `已工作 27 秒 · 第 6/6 步` while live; ✓ + `用时 41 秒 · 共 6 步` when finished. Status colour is never alone: the word (`运行中`, `失败 → 已修复`, duration) carries it.

## States

| `?state=` | What the owner sees | Scroll |
|---|---|---|
| `streaming` | Trace collapsed and live (summary spinner, 研究员 running); Markdown complete above the card; tail mid-sentence with the breathing caret; no suggestions (nothing to follow up yet); submit = **stop** (square), keycap `esc`; message `aria-busy` | bottom |
| `idle` | Reply finished: caret gone, tail complete, actions row (copy, retry, follow up); trace summary ✓ `用时 41 秒`; unread divider `新消息`; suggestions visible; two-line draft; submit = **send** (arrow), keycap `↩` | bottom |
| `trace-expanded` | `streaming` with the trace group open and `运行 bun test` detail open; one line still running; "scroll to latest" visible | owner message at top |
| `empty` | New conversation: the module's classical line, centred — 「闻道有先后，术业有专攻。」 with muted attribution 「韩愈《师说》」 (`system/voice.md` §2); no avatar, no explanatory text, no suggestions (the composer is the action); empty composer, no attachment, submit disabled | — |

Not applicable here: loading (messages arrive by streaming; `streaming` is the in-flight state), error (a failed step is a trace line with `x` and a red status word — superseded by states.md §6.1: `circle-x` + `step.failed`; a dropped stream would be the submit's `x` state — not drawn yet, see questions). Approval states are covered by the approval-card screen; this screen exercises `pending` → `approving` → `approved`/`denied` interactively.

## Accent rule

One lagoon/volt/ink-blue fill per view. A pending approval owns it; the submit button is a neutral raised control while anything waits on the owner or while streaming (stop is neutral), and turns accent once the approval resolves and there is something to send. Verified interactively: 允许一次 → receipt (`已允许一次`) → submit becomes primary.

## Component mapping (for the build)

| Prototype (class / key) | Source | Notes |
|---|---|---|
| `.chat` + `#scroller` + `.scroll-latest` | shadcn AI **Message Scroller** (AI Elements `Conversation` / `ConversationContent` / `ConversationScrollButton`) | M4: virtualized with dynamic measurement and scroll anchoring in the app |
| `.message--user` / `.message--bot` | shadcn AI **Message** (`from="user" | "assistant"`), `MessageContent` | assistant is flat (no bubble) |
| `.msg--user.bubble` | shadcn AI **Bubble** | lilac via `--bubble-*` |
| `.trace`, `.trace__summary`, `.trace__group`, `.trace__line`, `.trace__status`, `.trace__desc`, `.trace__detail` | shadcn AI **Trace**: Group · Trace Line · Status · Description · Collapsible | names from the shadcn Trace docs navigation (references/ui-kits/shadcn-ai-elements.png); confirm exact export names against source before the build |
| `.md`, `.codeblock`, `table` | AI Elements `Response` (Markdown) + `CodeBlock` | M3: parse/highlight off the main thread |
| `.message__approval` → `card()` / `receipt()` | assistant-ui-like **tool approval** (human-in-the-loop tool UI) = our `ApprovalCard` | same component as `screens/approval-card/` |
| `.message__actions` | AI Elements `Actions` / `Action` | copy · retry · follow up |
| `.divider`, `.divider--unread` | coss chat **divider** (date / unread) | |
| `.typing` (rail badges) | coss chat **typing indicator** | here it marks a Bot working in another chat (superseded by states.md §6.2: typing dots = a reply is being written; a working Bot shows the spinner) |
| `.suggestions` / `.suggestion` | AI Elements `Suggestions` / `Suggestion` | |
| `.prompt` | **Prompt Input**: `PromptInput` · `PromptInputHeader` + `PromptInputAttachmentsDisplay` (`.attachment` = shadcn AI **Attachment**) · `PromptInputBody` + `PromptInputTextarea` · `PromptInputFooter` + `PromptInputTools` (attach `PromptInputButton`, permission pill, `PromptInputSelect` for Bot/model) · `PromptInputSubmit` | `PromptInputSubmit status` maps to our morph: ready ↩/arrow · streaming square · error x (AI Elements source, checked via Context7) |
| `.rail` | talktalk-specific | no library primitive |

## Icons and morphs

Persistent morphicons slots (same `<svg>` across renders, spring from `--morph-*`, ≤ 400 ms, OS reduced motion):

| Slot | From → to |
|---|---|
| Trace summary status, each line's status | `loader-circle` (rotating) → `check` / `x`. The rotation freezes at its current angle and settles upright on `--spring-enter` while the path morphs |
| Trace summary chevron | `chevron-down` ↔ `chevron-up` |
| Trace line chevron | `chevron-right` ↔ `chevron-down` |
| Composer submit | `arrow-up` (send) ↔ `square` (stop) |
| Approval card glyph and details chevron | as in the approval-card spec |

> Superseded by states.md §6.4 / §4: outcome glyphs are `circle-check` / `circle-x`; a spinner rotates only while visible and under 60 s, then freezes upright with elapsed time.

## Motion

CSS/WAAPI on transform, opacity and clip-path only (M1, M2, M5); values from tokens.

| What | Trigger | Motion |
|---|---|---|
| Message / part enters | new keyed part (empty → streaming, replay) | opacity 0→1 `--ease-out` · `--motion-enter`; translateY 10 px→0 `--spring-enter`; parts stagger by half `--motion-instant` |
| Trace group / line detail / card details open | click, or Space / ↩ on the focused toggle | the growing part reveals by `clip-path` bottom inset (old height → new) `--spring-default`; everything below FLIP-translates from its old position `--spring-default`. No height animation |
| … close | click | old part becomes a ghost that clips to the new height while fading `--ease-in` · `--motion-base`; siblings FLIP |
| streaming → idle | Stop, Esc | spinners morph to ✓; caret part crossfades; actions row and suggestions enter; submit morphs square → arrow |
| Streaming caret | while streaming | soft dot, opacity + scale breathe on `--ease-standard`, `--motion-spin` × 1.2 |
| Typing indicator | Bot working elsewhere | three dots, opacity + 1.5 px lift, staggered |
| Scroll to latest | button | CSS `scroll-behavior: smooth` (auto under reduced motion) |

Reduced motion: no translate/scale/clip; parts crossfade; spinners breathe; caret and typing dots only fade; morphs jump.

## Keyboard — proposals for the owner to confirm

| Key | Action |
|---|---|
| ↩ / ⇧↩ (in composer) | Send / newline |
| Esc | Stop streaming (reply kept) |
| ⌘↩ · ⌥⌘↩ · ⌘⌫ | Approval card: 允许一次 · 本任务内允许 · 拒绝 (window-wide, as in the approval-card spec) |
| Space | Toggle the focused trace summary / line / card details (native button) |
| Tab | Rail → scroller content → dock, native order |

## Accessibility

- Rail is a `nav` of buttons with full names in `aria-label` (incl. `2 条未读`, `工作中`); current chat `aria-current="page"`.
- Bot message `aria-busy="true"` while streaming; one polite live region announces `架构师正在回复`, `回复完成`, `已停止，回复已保留`, approval outcomes.
- Trace summary and lines are buttons with `aria-expanded` / `aria-controls`; status is text, icons are `aria-hidden`.
- Diff lines carry `新增` / `删除`; table has `th scope`.
- Contrast gated by `bun run contrast` (44 pairs per scheme × 4 directions), incl. code on the canvas, table header, unread badge, pill labels, trace status words. Targets ≥ 24 px (trace rows 32 px, rail 46 px).

## Edge cases

- Long titles truncate in trace descriptions; titles and statuses keep their size.
- Very long replies: virtualized scroller (M4); the caret is always the last inline node of the last text part.
- Attachment names truncate in the chip; size stays mono.
- Approval resolved while streaming: card collapses into its receipt in place; the tail keeps streaming.

## Open questions for the owner

1. Suggestions are hidden while streaming (nothing to follow up yet). Show them disabled instead, or queue a follow-up?
2. Accent rule: should a pending approval really keep the send button neutral, or is send exempt?
3. ⌘↩ is Allow Once window-wide (approval spec) — so send is ↩ only. Keep, or make ⌘↩ send when the composer has focus?
4. Stream failure: show it on the submit (`x`, like `PromptInputSubmit status="error"`) plus an inline retry line, or only inline?
5. Rail: is a typing indicator the right "working" signal for a Bot, or a quieter dot?
