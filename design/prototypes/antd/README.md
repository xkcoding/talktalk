# Conversation — antd 6 + @ant-design/x 2 (default look)

Owner comparison prototype: the conversation screen (`../../screens/conversation/spec.md`) in Ant Design's own look. Light uses `defaultAlgorithm`, dark uses `darkAlgorithm`, set through `XProvider`. Default primary colour and neutrals. No custom theme tokens. The only custom CSS is layout (`src/app.css`) plus the macOS traffic-light dots. Content comes from `../../screens/conversation/content.json` via `../shared/fixture.ts`.

Versions: antd 6.7.3 · @ant-design/x 2.10.0 · @ant-design/x-markdown 2.10.0 · @ant-design/icons 6.3.4 · React 19.3 · Vite 8.

```sh
bun install
bun run dev        # http://127.0.0.1:5181/?state=streaming&approval=pending
bun run build      # dist/
bun run typecheck
# baselines (both prototypes), from design/:
bunx playwright test -c prototypes/playwright.config.ts
```

- `?state=streaming|idle|trace-expanded|empty` (default `streaming`)
- `?approval=pending|pending-expanded|approved|denied` (default `pending`)
- `?theme=light|dark` (default: OS)
- Keys: ⌘↩ allow once · ⌘⌫ deny · Esc stop streaming

## Component mapping

| Screen part | antd / x component |
|---|---|
| Left list (Bots, Groups, new conversation) | `Conversations` (`groupable`, `creation`), `Avatar`, `Badge status="processing"` (working), `Badge count` (unread) |
| Title bar, lanes indicator | `Avatar`, `Typography.Text`, `Tag` + `Badge`, `Tooltip` |
| Thread | `Bubble.List` (roles `user` / `ai` borderless / `divider`), `Actions` (copy, retry, follow up) |
| Trace | `Think` (summary, loading) containing `ThoughtChain` (6 steps, collapsible, `status` loading/success) |
| Markdown | `XMarkdown` with the `x-markdown-light` / `x-markdown-dark` theme CSS. `code` is mapped to `CodeHighlighter` (Prism `oneLight` / `oneDark`) |
| Approval card | `Card size="small"`, `Tag color="warning"`, `Button` (primary / default), `Typography.Text keyboard` for hints, `Divider`, `Input` (note) |
| Composer | `Sender` (`header` = `Sender.Header` + `FileCard.List`, `footer` render with `SendButton` / `LoadingButton`), `Dropdown` (permission mode, Bot/model) |
| Empty state | `Welcome` + `Prompts` |
| Suggestions (idle) | `Prompts` |

## Facts (from source, `node_modules/`)

- **Runtime CSS-in-JS: yes.** antd and x styles are generated at runtime by `@ant-design/cssinjs` and injected as `<style>` tags. In the built page (`streaming` + `pending-expanded`): 70 `<style>` tags, about 232 k characters. antd 6 has an opt-in `theme.zeroRuntime` that turns this off but needs a static stylesheet. Not used here, because the brief asks for the default setup. Only the x-markdown themes and `app.css` are static CSS (16 kB).
- **JS-driven animation: partly.**
  - Collapse in `Think`, `ThoughtChain` and `Sender.Header` runs through `@rc-component/motion`. JS reads `scrollHeight`, writes inline `height` 0 → N, and a CSS transition animates `height` + `opacity` (`x/es/_util/motion.js`). The interpolation is CSS, but JS drives the transition and it animates layout (`height`), not just compositor properties.
  - The antd `Button` click "wave" is mounted by JS (`antd/es/_util/wave`) and animated with CSS.
  - `Bubble` typing (`useTyping`) reveals text on a JS timer. It is off here.
  - `Badge status="processing"`, spinners and `Think` blink are CSS keyframes.
  - This prototype adds no motion of its own.

## What fought the library

1. `CodeHighlighter` lazy-loads Prism languages with ``import(`react-syntax-highlighter/dist/esm/languages/prism/${lang}`)``. Vite cannot resolve a bare specifier built from a template, so highlighting fails. The fix: `typescript`, `bash` and `diff` are registered on the shared `PrismLight` up front. The library still logs `Failed to load language`.
2. `CodeHighlighter` always defaults to `oneLight`, even under `darkAlgorithm`. `oneDark` is passed by hand in dark mode.
3. Typing bug: `Bubble.List` `role` type rejects `divider.dividerProps` (the string index signature on `RoleType`). It needs a cast.
4. `Tag bordered` is deprecated in v6 (it logs a warning). `variant="filled"` is used instead.
5. `FileCard size="small"` hides the description, so the attachment size (`2.1 KB`) does not show.
6. Footprint:
   - `@ant-design/x` hard-depends on `mermaid`: 84 MB on disk, not in the bundle.
   - `react-syntax-highlighter`'s barrel (used by `CodeHighlighter`) pulls in `refractor/all`: 300 Prism languages in the main chunk.

## Footprint

- Runtime deps (`bun install --production`): 221 packages, 344 MB on disk (mermaid 84 MB, antd 63 MB).
- `vite build`:
  - JS: 1,715 kB, 571 kB gzip, one chunk. Of that, ~960 kB unminified source is refractor.
  - CSS: 16 kB, 3.3 kB gzip.
  - Plus about 232 kB of CSS injected at runtime.

## Accessibility notes

- `Think` and `ThoughtChain` toggles are `div`s with `onClick` (`think/Think.js`, `thought-chain/Node.js`). They have no button role, no `tabIndex` and no `aria-expanded`, so the trace cannot be opened from the keyboard.
- `Conversations` items are `li` elements with `onClick` and no `tabIndex` or role in `conversations/Item.js`. An `aria-label` is passed per item (name, working, unread).
- `Card`, `Button`, `Dropdown` (menu) and `Input` are native or ARIA-correct. The approval details toggle sets `aria-expanded` / `aria-controls` by hand.
- Contrast was not measured. By eye, the `Text keyboard` hint inside the primary button is low-contrast.
