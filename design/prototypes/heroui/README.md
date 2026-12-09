# Conversation — HeroUI v3 (default look)

Owner comparison prototype: the conversation screen (`../../screens/conversation/spec.md`) in HeroUI's own look:

- HeroUI's built-in light and dark themes (`class="dark"` + `data-theme` on `<html>`), default accent and neutrals.
- No theme overrides.
- Custom CSS: layout utility classes, the macOS traffic-light dots, a Shiki dual-theme rule, a `Typography.Prose` reset inside the code block, and the streaming caret.

Content comes from `../../screens/conversation/content.json` via `../shared/fixture.ts`.

Versions: @heroui/react 3.2.8 · @heroui/styles 3.2.8 · Tailwind CSS 4.3 · React Aria (via peers) · React 19.3 · react-markdown 10 + remark-gfm 4 · Shiki 4.6 · @gravity-ui/icons (the set HeroUI's docs use) · Vite 8.

```sh
bun install
bun run dev        # http://127.0.0.1:5182/?state=streaming&approval=pending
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

HeroUI has no chat-specific components. Every chat part below is composed from general components.

| Screen part | HeroUI component |
|---|---|
| Left list (Bots, Groups) | `ListBox` + `ListBox.Section` + `Header`, `Avatar`, `Badge.Anchor` + `Badge` (unread), `Spinner` (working), `ScrollShadow`, `Button` (new conversation) |
| Title bar, lanes indicator | `Avatar`, `Chip`, `Tooltip` |
| Thread | `ScrollShadow`, `Separator` (Today / New dividers), `Avatar`; owner bubble is a styled `div` |
| Trace | `Disclosure` (summary) containing `Accordion` (`allowsMultipleExpanded`, one item per step), `Spinner`, `Chip` (sources) |
| Markdown | `react-markdown` + `remark-gfm` inside `Typography.Prose`. Fenced code goes to a `Card` with Shiki (`github-light` / `github-dark`, JS regex engine, three languages). GFM table goes to `Table` (React Aria table) |
| Approval card | `Card` (`Header` / `Title` / `Content` / `Description` / `Footer`), `Chip color="warning"`, `Button` (primary / secondary / tertiary / ghost icon), `Kbd` + `Kbd.Abbr`, `Separator`, `Input` (note) |
| Composer | `Card`, `Chip` (attachment + remove `Button`), `TextArea`, `Dropdown` (permission mode, Bot/model), `Kbd`, `Button` (send / stop), `Tooltip` |
| Empty state | `Avatar`, `Typography.Heading`, `Typography.Paragraph`, `Button variant="outline"` (suggestions) |
| Message actions (idle) | `Button` (ghost, icon-only) + `Tooltip` |

## Facts (from source, `node_modules/`)

- **Runtime CSS-in-JS: no.** All component styles are static CSS from `@heroui/styles`, compiled by Tailwind at build time. At runtime `tailwind-variants` only composes class names. The built page has one `<style>` tag of 88 characters: React Aria's `react-aria-pressable-style` (`touch-action`).
- **JS-driven animation: no animation loops; transitions are CSS.**
  - `Disclosure` / `Accordion` panels: React Aria's `useDisclosure` measures `scrollHeight` in JS and writes `--disclosure-panel-height`. HeroUI CSS transitions `height` + `opacity` (200 ms, `motion-reduce:transition-none`). The animation is CSS, but the height is measured by JS and the transition animates layout (`height`).
  - Tooltip and Dropdown popovers use React Aria `data-entering` / `data-exiting` attributes with CSS animations.
  - `Spinner` is CSS.
  - `ScrollShadow` uses `requestAnimationFrame` only to read the scroll position for its fade masks.
  - HeroUI 3.2.8 has no animation library in its dependencies.
  - Motion added here, CSS only: the streaming caret (opacity keyframes, off under reduced motion) and the details chevron (`transition-transform`).

## What fought the library

1. `@heroui/react@3.2.9` (npm `latest` on 2026-12-09) depends on `@heroui/styles@3.2.9`, which is not published, so installation fails. Both packages are pinned to 3.2.8.
2. Peers: React Aria peer dependencies (`react-aria`, `react-aria-components`, `@internationalized/date`, `@react-aria/*`) were installed implicitly by bun. npm and pnpm users need to list them.
3. No chat primitives. Bubble, prompt input, attachment chip, code block, typing/working indicator and trace are all hand-composed.
4. Markdown tables need a hast → `Table` conversion, because the React Aria table takes collection children, not raw `<thead>`/`<tr>` DOM.
5. `Typography.Prose` styles every `code`/`pre`, which leaks into Shiki's output. A small CSS reset scoped to the code block fixes it.
6. `ListBox` shows no selected background by default, only an optional check `ItemIndicator`. `data-[selected=true]:bg-default` is added for the current Bot.
7. `Kbd.Abbr keyValue="escape"` renders ⎋, which reads like a refresh icon. The literal `esc` is used instead.
8. The React Aria table renders in a second pass, so "stick to bottom" needs a `ResizeObserver`.

## Footprint

- Runtime deps (`bun install --production`): 173 packages, 186 MB on disk (react-aria 37 MB, @shikijs 13 MB, @heroui 7.6 MB).
- `vite build`:
  - JS: 980 kB, 304 kB gzip, main chunk (react-aria ~890 kB unminified source).
  - Lazy Shiki chunks: 248 kB total (typescript grammar 181 kB).
  - CSS: 476 kB, 44 kB gzip. `@heroui/styles` ships every component's CSS plus `tw-animate-css`.

## Accessibility notes

- Built on React Aria:
  - Disclosure and Accordion triggers are real buttons with `aria-expanded` / `aria-controls`.
  - `ListBox` has listbox/option roles, arrow-key navigation and typeahead.
  - `Dropdown` is an ARIA menu.
  - Tooltips open on focus.
  - `Table` is a grid with a row header.
  - Disabled controls use `isDisabled`.
- Icon-only buttons and the rail items carry `aria-label`. The diff marks added/removed lines for screen readers.
- Contrast was not measured. By eye:
  - In light mode, `Kbd variant="light"` on the primary "Allow once" button is faint.
  - In light mode, the rail's default `Avatar` fallback almost disappears on `background-secondary`.
  - In dark mode, the note `Input` has no visible border inside the card.
