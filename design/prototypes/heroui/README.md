# Conversation — HeroUI v3

The conversation screen (`../../screens/conversation/spec.md`) built with HeroUI (owner decision, ADR 0002 §2.4), plus 17 palette candidates as real HeroUI themes. **Product theme: `warm-coral`** (owner decision 2026-12-09, ADR 0002 §2.6); it is the default when no `?palette=` is given, and `bun run themes` also writes it to `design/system/theme.css`. The other palettes stay for comparison only. **Radius scale: `balanced`** (ADR 0002 §2.7), the default; compare with `?radius=heroui|gentle|crisp`. See [Palettes](#palettes).

- HeroUI structure and shadows are unchanged; radii follow the `balanced` scale and type follows `../../system/typography.md` (Chinese-first scale applied over HeroUI's 14/16 px defaults in `src/index.css`). Palettes change colour only.
- Custom CSS: layout utility classes, the type scale and Chinese text features, the macOS traffic-light dots, the generated palette themes (`src/themes.css`), a Shiki theme painted with CSS variables, a `Typography.Prose` reset inside the code block, and the streaming caret.

Content comes from `../../screens/conversation/content.json` via `../shared/fixture.ts`. UI copy is Simplified Chinese only (vision D-016, `../../system/voice.md`); type uses system fonts only (`--font-sans` starts with `-apple-system`, so Chinese renders in PingFang with SF metrics; see `../../system/typography.md`), no web fonts. Product name 躬行 in the page title.

Versions: @heroui/react 3.2.8 · @heroui/styles 3.2.8 · Tailwind CSS 4.3 · React Aria (via peers) · React 19.3 · react-markdown 10 + remark-gfm 4 · Shiki 4.6 · Lucide data + morphicons for icons (from `design/`, see [Icons](#icons-srcicons)) · Vite 8.

```sh
bun install
bun run dev        # http://127.0.0.1:5182/?state=streaming&approval=pending
bun run build      # dist/ (four pages: index.html, board.html, states.html, icons.html)
bun run typecheck
bun run themes     # regenerate src/themes.css from src/palettes.ts (themes:check fails if stale)
# default-look baselines (both prototypes), from design/:
bunx playwright test -c prototypes/playwright.config.ts
# palette contrast gate + palette captures, from design/:
bunx playwright test -c prototypes/heroui/playwright.config.ts
```

- `?state=streaming|idle|trace-expanded|empty` (default `streaming`)
- `?approval=pending|pending-expanded|approved|approved-task|denied` (default `pending`)
- State catalogue: `/states.html?theme=light|dark` — every registry state × placement, kinds legend, risk tiers, timing rules, transition player (`tests/states.spec.ts` → `baseline/states/catalogue-{light,dark,reduced-light}.png`)
- Icon catalogue: `/icons.html?theme=light|dark` — every icon at 14 / 16 / 20, each morph pair with a toggle, icons beside text and a status glyph (`tests/icons.spec.ts` → `baseline/icons/icons-{light,dark}.png`; also asserts morph timing and the wiring on the conversation screen)
- `?theme=light|dark` (default: OS)
- `?palette=<id>` (default `default`), `?controls=1` for the palette panel
- Keys: ⌘↩ allow once · ⌘⌫ deny · Esc stop streaming

## D1 screens (`src/d1/`)

Slice 1 designs (U1 + U2), specs in `../../screens/<screen>/spec.md`, baselines in `../../screens/<screen>/baseline/<state>-<scheme>.png`:

| Page | Screen | `?state=` |
|---|---|---|
| `/lanes.html` | lanes-board | `ready` `first-use` `empty` `loading` `offline` `error` |
| `/needs.html` | needs-you (approval + question cards) | `ready` `answered` `empty` `offline` |
| `/lane.html` | lane-detail | `question` `answered` `approval` `running` |
| `/review.html` | review | `verifying` `review` `send-back` `discard` `finalizing` `awaiting-merge` `ci-failed` `failed` `stale` |
| `/unknown.html` | outcome-unknown | `unknown` `mark` `redispatch` `archive` `marked` |
| `/settings.html` | settings | `agents` `agent-untested` `agent-not-installed` `templates` `templates-empty` `credentials` `credentials-denied` `credential-enter` `credential-remove` `credentials-empty` |

- Copy: `../../screens/<screen>/content.json`. Shared frame and parts: `src/d1/common.tsx`; question card: `src/d1/QuestionCard.tsx`; the approval card is `ApprovalCard` from `src/App.tsx` (optional `request` prop).
- States not yet in `system/status.json` (overview §12.3 G-1, G-2, G-5, G-8, G-9, G-11; new G-13, G-14) come from `src/status/proposed.ts`, rendered by the same `StatusIndicator` (`data-proposed="<gap>"`). Delete that file when C0 lands them.
- `bunx playwright test -c prototypes/heroui/playwright.config.ts d1` (from `design/`): every state × light/dark, plus the as-rendered contrast walk → `baseline/palettes/warm-coral/d1-contrast-{light,dark}.json`. The walk itself lives in `tests/measure.ts` (shared with `contrast.spec.ts`).

## States (`src/status/`)

Every state is drawn by `StatusIndicator({ status, placement: "dot" | "icon" | "label" | "row", since?, reason? })` from the registry `../../system/status.json` (→ `status.ts`, `bun run status:build` in `design/`); risk tiers by `RiskChip`, unread by `CountBadge`, the title capsule by `StatusCapsule`. No colour, icon, label or className props. Colours are the `--status-<kind>-fg` aliases the theme generator writes into every theme block; glyphs are the registry's pinned Lucide data, morphed by morphicons (`morphicons/dom`, resolved from `design/node_modules`). `design/scripts/lint.ts` enforces `status-tone`, `status-primitive`, `status-literal` over `src/` and `../shared/` (rules and allow markers in its header). See `../../system/states.md`.

## Icons (`src/icons/`)

`system/icons.json` is the only icon source (ADR 0002 §2.4: morphicons + Lucide). Every icon is drawn by `<Icon name size? />` (`size` 14 | 16 | 20, default 16); there are no colour or className props, so the glyph paints with `currentColor`. Data: `system/icons.ts` `NODES` (generated, `bun run icons:build` in `design/`), the same table the status glyphs use. `Icon` is the status `MorphGlyph` (one persistent `<path>`): when `name` changes between a declared pair it morphs (iconMorph spring, ≤ 400 ms, reduced motion jumps), otherwise it swaps. Stroke renders 1.25 / 1.5 / 1.75 px at 14 / 16 / 20 (status glyphs use the same rule), so line weight tracks the text beside it.

| Morph pair | Wired |
|---|---|
| `arrow-up` ↔ `square` | composer: one send/stop button, morphs when streaming starts or stops |
| `copy` → `check` | code block copy and message copy; back to `copy` after 1.5 s (states.md §4) without a morph (`useConfirm`) |
| `chevron-down` ↔ `chevron-up` | approval details toggle; trace disclosure and each trace step (`DisclosureChevron`, replaces HeroUI's rotated Indicator) |
| `sun` ↔ `moon` | theme toggle in the dev controls (`?controls=1`) |

Dropdown selected items use `MenuCheck` (`check`) instead of HeroUI's built-in checkmark. Lint (`design/scripts/lint.ts`): `icon-source` bans icon packages (`@gravity-ui/icons`, `lucide-react`, …), raw `<svg>`, morphicons and icon-table imports outside `src/icons/` and `src/status/`; `icon-morph` flags an `<Icon name={c ? "a" : "b"}>` whose pair is not declared.

## Component mapping

HeroUI has no chat-specific components. Every chat part below is composed from general components.

| Screen part | HeroUI component |
|---|---|
| Left list (Bots, Groups) | `ListBox` + `ListBox.Section` + `Header`, `Avatar`, `CountBadge` (unread; HeroUI `Badge`), `StatusIndicator` `bot.working`, `ScrollShadow`, `Button` (new conversation) |
| Title bar, lanes indicator | `Avatar`, `StatusCapsule` (HeroUI `Chip`; aggregates the highest-priority task), `Tooltip` |
| Thread | `ScrollShadow`, `Separator` (Today / New dividers), `Avatar`; owner bubble is a styled `div` |
| Trace | `Disclosure` (summary) containing `Accordion` (`allowsMultipleExpanded`, one item per step), `StatusIndicator` `step.*`, `Chip` (sources) |
| Markdown | `react-markdown` + `remark-gfm` inside `Typography.Prose`. Fenced code goes to a `Card` with Shiki (one `talktalk` theme painted with `var(--code-*)`, JS regex engine, three languages). GFM table goes to `Table` (React Aria table) |
| Approval card | `Card` (`Header` / `Title` / `Content` / `Description` / `Footer`), `RiskChip`, receipts via `StatusIndicator` `approval.*`, `Button` (primary / secondary / tertiary / ghost icon), `Kbd` + `Kbd.Abbr`, `Separator`, `Input` (note) |
| Composer | `Card`, `Chip` (attachment + remove `Button`), `TextArea`, `Dropdown` (permission mode, Bot/model), `Kbd`, `Button` (send / stop), `Tooltip` |
| Empty state | Plain `figure` / `blockquote` / `figcaption`: the module's classical line (`system/voice.md` §2) in the system Song face (`--font-poem`: Songti SC), muted attribution. No HeroUI component needed |
| Message actions (idle) | `Button` (ghost, icon-only) + `Tooltip` |

## Facts (from source, `node_modules/`)

- **Runtime CSS-in-JS: no.** All component styles are static CSS from `@heroui/styles`, compiled by Tailwind at build time. At runtime `tailwind-variants` only composes class names. The built page has one `<style>` tag of 88 characters: React Aria's `react-aria-pressable-style` (`touch-action`).
- **JS-driven animation: no animation loops; transitions are CSS.**
  - `Disclosure` / `Accordion` panels: React Aria's `useDisclosure` measures `scrollHeight` in JS and writes `--disclosure-panel-height`. HeroUI CSS transitions `height` + `opacity` (200 ms, `motion-reduce:transition-none`). The animation is CSS, but the height is measured by JS and the transition animates layout (`height`).
  - Tooltip and Dropdown popovers use React Aria `data-entering` / `data-exiting` attributes with CSS animations.
  - `Spinner` is CSS.
  - `ScrollShadow` uses `requestAnimationFrame` only to read the scroll position for its fade masks.
  - HeroUI 3.2.8 has no animation library in its dependencies.
  - Motion added here: the streaming caret (CSS opacity keyframes, off under reduced motion); icon morphs between declared pairs (morphicons, ADR 0001 M1-E1, see [Icons](#icons-srcicons)) replace HeroUI's rotated chevrons.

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
  - With the 13 palettes (two pages share one App chunk): CSS 507 kB, 49 kB gzip; JS 999 kB.

## Accessibility notes

- Built on React Aria:
  - Disclosure and Accordion triggers are real buttons with `aria-expanded` / `aria-controls`.
  - `ListBox` has listbox/option roles, arrow-key navigation and typeahead.
  - `Dropdown` is an ARIA menu.
  - Tooltips open on focus.
  - `Table` is a grid with a row header.
  - Disabled controls use `isDisabled`.
- Icon-only buttons and the rail items carry `aria-label`. The diff marks added/removed lines for screen readers.
- Contrast is measured for every palette and scheme (`tests/contrast.spec.ts`, results in [Palettes](#palettes)). Fixed on the way:
  - The light `Kbd` on the primary button was `text-muted` on the fill (3.5:1 or worse). It now uses `text-accent-foreground`.
  - Status text (`failed` / `fixed`, test output, diff, the New divider, check glyphs) used HeroUI's status fills (`text-success`, `text-danger`), which are too light for text. It now uses the `*-soft-foreground` tokens, which each palette sets to an AA text colour.
- Fixed by eye in the warm family only (`warm-*`; not covered by the gate, other palettes unchanged):
  - Light: the rail's default `Avatar` fallback almost disappeared on `background-secondary`. Warm themes set `--avatar` (`#d9d1c3`) and a 1px `--avatar-ring` (`#d3cbbd`), so the owner's bubble-coloured avatar shows too.
  - Dark: the selected rail row and the avatar fallback were the same fill (`--default`), so the current Bot's avatar vanished. Selected rows now draw a 1px avatar hairline in `--muted` (all palettes; warm-coral 5.78:1 light, 5.6:1 dark against the selected row; the fill alone was 1.24:1 and 1.0:1).
  - Dark: the note `Input` had no visible border inside the card (HeroUI: `--field-border: transparent`, width 0). Warm themes set a 1px `--field-border` of `#706a60`, 3.06:1 on the card surface.
  - The shortcut keycap on the primary button gets a hairline outline in the label colour (`--keycap-on-accent`, 38% mix), so it reads as a key instead of fading into the fill. The glyphs keep the label colour and are gated as text.
- Still not fixed, other palettes: the two issues above remain in the non-warm themes.

## Palettes

17 candidates, each a HeroUI theme with a light and a dark variant. They follow HeroUI's documented custom-theme pattern (Theming / Colors docs): a `[data-theme="<id>"]` and a `[data-theme="<id>-dark"]` block that override HeroUI's base tokens (`--background`, `--surface*`, `--default`, `--muted`, `--accent`, `--focus`, `--success` / `--warning` / `--danger` and their foregrounds). HeroUI's calculated tokens (hover, soft fills, separators) still come from its own `.light` / `.dark` blocks, so the element carries both, e.g. `<html class="dark" data-theme="sage-dark">`. `default` keeps HeroUI's names (`data-theme="light" | "dark"`).

- Source: `src/palettes.ts` (data, one record per palette and scheme). `bun run themes` writes `src/themes.css`, which is generated, static and unlayered. Nothing is injected at runtime.
- App tokens added per theme: `--bubble` / `--bubble-foreground` (owner message and owner avatar, exposed as `bg-bubble` / `text-bubble-foreground` via `@theme inline`), and `--code-*`. Optional, set by the warm family only: `--avatar`, `--avatar-ring`, `--field-border` (+ width), `--keycap-on-accent`. `index.css` reads `--avatar`, `--avatar-ring` and `--keycap-on-accent` in `@layer components` and falls back to HeroUI's look when they are unset. Code is highlighted once with a Shiki theme whose colours are `var(--code-*)`, so switching palettes recolours code without re-highlighting.
- Risk tiers map to HeroUI status colours (`system/DESIGN.md`):
  - outside scope = `default` (neutral)
  - external = `warning`
  - irreversible and credential = `danger`; credential differs by its key glyph (`approval-card/spec.md`).

  Each palette moves `warning` and `danger` away from its primary. For example, navy-amber's external tier is vermilion and its irreversible tier magenta-crimson, and graphite-coral's are mustard and raspberry. Sage and stone-emerald use a leaf-green success, and slate-lime a teal one.

  The warm orange-red family (`warm-terracotta`, `warm-coral`, `warm-persimmon`, `warm-clay`) shares one tier set, chosen to stay off the orange-red band. External is olive-mustard (fill `#c4af31` / `#ddc458`, text `#655d00` / `#ddcc6b`). Irreversible and credential are wine-magenta (fill `#9b2065` / `#d160a9`, text `#912061` / `#ef90cb`). Success is leaf green, so "danger" never reads as the primary.
- One accent per view. HeroUI's `secondary` button paints its label with `--accent-soft-foreground`, so every secondary button counts as an accent use. "本任务内允许" (Allow for task), "新对话" (New conversation) and the Stop button are now `tertiary` (neutral). Send is `tertiary` while an approval is pending and `primary` otherwise. The owner avatar uses the bubble colour instead of `color="accent"`. In the streaming view the only accent is "允许一次" (Allow once) (plus the focus ring while focused).

### Switch themes

```sh
bun run dev
open "http://127.0.0.1:5182/?palette=sage&theme=dark&controls=1"   # live switcher
open "http://127.0.0.1:5182/board.html"                             # all 17 side by side
open "http://127.0.0.1:5182/board.html?set=warm"                    # warm-ink + the 4 orange-red variants
```

`?controls=1` shows a small panel at the bottom left: a palette menu, previous / next, a light / dark toggle and the current primary hex. Keys: `[` and `]` cycle palettes, `\` toggles light / dark. The URL follows, so a view can be shared.

| id | Character |
|---|---|
| `default` | HeroUI's own zinc neutrals and bright blue, AA-patched (below). |
| `graphite-coral` | Neutral graphite, one warm coral button, owner in solid graphite. |
| `ink-indigo` | Cool near-neutral paper, one deep electric indigo, owner in quiet steel. |
| `stone-emerald` | Warm stone paper, rich emerald (lit jade at night), owner in sand. |
| `navy-amber` | Cream by day, deep navy by night, a honey-amber button, owner in navy. |
| `mono-red` | Colourless greys and one signal-red button. |
| `slate-lime` | Cool slate, a volt-lime button with deep olive text, teal success. |
| `mono` | Neutral first: the primary is the ink itself (near-black / near-white). Colour only for status and risk. |
| `warm-ink` | Warm off-white / warm charcoal, ink-black primary, muted clay only for links and focus. |
| `warm-terracotta` | warm-ink neutrals, type and bubble; earthy low-saturation terracotta primary (white label). |
| `warm-coral` | warm-ink base; lighter soft coral primary with a dark label, the friendliest of the four. |
| `warm-persimmon` | warm-ink base; persimmon orange-red, the most vivid of the four, still soft (white label). |
| `warm-clay` | warm-ink base; muted clay red close to brick, the most restrained (white label). |
| `soft-blue` | Calm desaturated blue on cool neutrals; gentler than HeroUI's blue. |
| `sage` | Muted sage green-grey on slightly warm neutrals. |
| `muted-violet` | Dusty violet on plain neutral greys, no tinted backgrounds. |
| `dusk` | Deep blue-grey night first, soft grey day, low-saturation teal-blue primary. |

Captures (WebKit, 2x):
- `baseline/palette-board.png` is the full board. It is 15 964 px tall, so it is also split at a tile row into `palette-board-1.png` and `palette-board-2.png`.
- `baseline/palettes/warm-board.png` is `board.html?set=warm`: warm-ink and its four orange-red variants.
- `baseline/palettes/<id>/streaming-{light,dark}.png` is the conversation screen per theme, 1280×900.
- `baseline/palettes/<id>/streaming-pending-expanded-{light,dark}.png` (warm-* only) is the same screen with the approval details open (note input visible).

### Contrast

`tests/contrast.spec.ts` gates every palette × scheme (WCAG 2.2 AA). The table below comes from `bun scripts/contrast-table.ts`; the raw results are in `baseline/palettes/<id>/contrast-<scheme>.json`.

What the gate checks:
- Rendered DOM, on three states: streaming + pending approval, trace expanded + approval details, idle.
  - Every visible text node is measured against the composited backgrounds actually under it. Text must reach 4.5:1 (3:1 for large text).
  - Every icon must reach 3:1.
  - Disabled controls and screen-reader-only text are exempt.
- Tokens:
  - The focus ring against background, surface and surface-secondary must reach 3:1.
  - The composer placeholder must reach 4.5:1.
- Distinctness, as OKLab ΔE on the card surface:
  - primary fill vs the external and irreversible tier fills ≥ 0.12
  - focus ring and tinted text vs both tier texts ≥ 0.10
  - external vs irreversible tier text ≥ 0.07, tier fill ≥ 0.12
  - tinted text vs success ≥ 0.05
  - syntax function vs syntax type ≥ 0.10

All 34 runs pass. Quoted labels come from the last full run, before the UI was translated to Chinese (D-016); `warm-coral` was re-run after translation with the same figures. "Worst" is the lowest ratio found (L = light, D = dark), and the quoted text is where it was found.

| Theme | Primary L / D | Owner bubble L / D | Worst text L / D | Worst non-text L / D | Min ΔE (floor 0.10) | Checks · failing |
|---|---|---|---|---|---|---|
| `default` | `#0072e2` / `#0072e2` | `#efeff0` / `#232325` | 4.54 ("Allow once") / 4.54 ("Allow once") | 4.05 / 3.36 | 0.242 | 1020 · 0 |
| `graphite-coral` | `#ff7a5c` / `#ff8a6d` | `#303035` / `#3d3d44` | 5.27 ("2") / 5.7 ("⌥") | 5.65 / 7.53 | 0.109 | 1020 · 0 |
| `ink-indigo` | `#3a33ec` / `#4d47f0` | `#e0e5ee` / `#2a3142` | 4.87 ("2") / 5.85 ("Allow once") | 6.06 / 7.19 | 0.143 | 1020 · 0 |
| `stone-emerald` | `#0a6449` / `#34d3a8` | `#e8dfcf` / `#3b352b` | 4.8 ("2") / 5.89 ("⌥") | 5.75 / 7.63 | 0.126 | 1020 · 0 |
| `navy-amber` | `#f5b331` / `#ffc24d` | `#25304e` / `#2f3d63` | 5.29 ("external") / 5.73 ("external") | 5.41 / 8.22 | 0.109 | 1020 · 0 |
| `mono-red` | `#ab1610` / `#b81a13` | `#e1e1e1` / `#333333` | 5.55 ("Bots") / 5.89 ("⌥") | 6.02 / 6.76 | 0.111 | 1020 · 0 |
| `slate-lime` | `#bdee3f` / `#c4f24a` | `#dbe3ed` / `#2c3747` | 4.61 ("2") / 6 ("⌥") | 5.47 / 8.36 | 0.141 | 1020 · 0 |
| `mono` | `#1c1c1c` / `#ededed` | `#e6e6e6` / `#2e2e2e` | 4.74 ("// expiry is checked before ") / 5.51 ("// expiry is checked before ") | 6.07 / 7.75 | 0.143 | 1020 · 0 |
| `warm-ink` | `#1f1c18` / `#ece7de` | `#ebe5da` / `#34302a` | 4.86 ("decide") / 5.6 ("⌥") | 4.86 / 6.65 | 0.103 | 1020 · 0 |
| `warm-terracotta` | `#a46041` / `#d18b67` | `#ebe5da` / `#34302a` | 4.85 ("Allow once") / 5.44 ("2") | 5.97 / 7.34 | 0.109 | 1020 · 0 |
| `warm-coral` | `#e7816b` / `#f3947c` | `#ebe5da` / `#34302a` | 5.51 ("decide") / 5.44 ("2") | 5.97 / 7.34 | 0.117 | 1020 · 0 |
| `warm-persimmon` | `#bc532c` / `#eb8359` | `#ebe5da` / `#34302a` | 4.75 ("Allow once") / 5.44 ("2") | 5.97 / 7.34 | 0.120 | 1020 · 0 |
| `warm-clay` | `#91574d` / `#b77a6c` | `#ebe5da` / `#34302a` | 5.56 ("Approval") / 5.34 ("Allow once") | 5.97 / 7.34 | 0.107 | 1020 · 0 |
| `soft-blue` | `#4a6fa5` / `#8fb0dc` | `#e1e8f1` / `#28334a` | 4.87 ("2") / 6 ("⌥") | 4.47 / 7.53 | 0.143 | 1020 · 0 |
| `sage` | `#52725c` / `#9cb8a2` | `#e6e8de` / `#2c332c` | 4.96 ("2") / 5.9 ("⌥") | 4.61 / 7.8 | 0.117 | 1020 · 0 |
| `muted-violet` | `#6c5f96` / `#b3a6d6` | `#e9e7ef` / `#2f2b3d` | 4.87 ("2") / 5.7 ("⌥") | 4.92 / 7.53 | 0.143 | 1020 · 0 |
| `dusk` | `#3d7080` / `#7fb0bd` | `#dde3e9` / `#2b3747` | 4.87 ("2") / 5.47 ("⌥") | 4.62 / 6.83 | 0.143 | 1020 · 0 |

Notes:
- `default` is HeroUI 3.2.8's theme with four AA patches. Unpatched, the same gate found 83 failures in light and 15 in dark.
  - `--accent`: L 0.6204 → 0.56, in both schemes. The white "Allow once" label was 3.58:1.
  - `--muted`: L 0.5517 → 0.51, light only. Muted text, Kbd and section headers were 4.05–4.43:1.
  - `--danger`: L 0.6532 → 0.55 in light and 0.594 → 0.56 in dark. The white unread-badge digits were 3.47:1 (light) and 4.34:1 (dark).
  - The soft-foreground text tokens are explicit AA values.
- The closest calls:
  - default dark focus ring on surface-secondary, 3.36:1.
  - default "Allow once", 4.54:1.
  - slate-lime light unread badge, 4.61:1.
  - warm-ink: clay sits between its olive external tier and crimson irreversible tier, so the focus ring is only ΔE 0.103 from each.
  - warm orange-red family:
    - Primary vs tier fills: lowest is warm-clay vs wine, ΔE 0.129 (light) and 0.130 (dark).
    - Tinted text vs wine text: lowest is warm-clay dark, 0.107.
    - The white "Allow once" labels: warm-persimmon 4.75:1 and warm-terracotta 4.85:1 (light).
    - The focus ring is neutral ink (`#2a251e` / `#e3ddd2`), not orange.
- Not gated: the button fill against the surface. A label identifies the button, so WCAG 1.4.11 does not require it. Lime (`#bdee3f`) and amber (`#f5b331`) fills on white are low-contrast shapes with dark labels.

