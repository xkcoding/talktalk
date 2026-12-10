# talktalk — design system

> **Status (2026-12-09):** superseded for colour and components. The product UI uses **HeroUI v3** with the **`warm-coral`** theme (`theme.css`, generated from `prototypes/heroui/src/palettes.ts`); see ADR 0002 §2.4–2.6. §1 "Native, not themed" and the system-blue accent in §2 no longer apply. Motion tokens (`motion.json`, `motion.ts`) and the risk-tier rule (word + glyph + colour) still apply. Copy and empty states: `voice.md` (Chinese-only UI, one classical line per module empty state). Type: [`typography.md`](typography.md) (Chinese-first scale, font stacks, CJK text features; supersedes §3). States and feedback: [`states.md`](states.md) (data states, feedback channels, waits, status vocabulary; registry `status.json`, rendered only by `StatusIndicator`; checklist [`screen-checklist.md`](screen-checklist.md)). The 60 s rule below ("stop progress at 60 s", `--motion-spin` note) is replaced by states.md §4: a spinner rotates only while visible and under 60 s, then freezes upright and the elapsed time carries liveness. Icons: **`icons.json` is the only icon source** (Lucide by canonical name, sizes 14 / 16 / 20, stroke per size, declared morph pairs → `icons.ts`, one table shared with the status glyphs), drawn only by `<Icon>`; morphs only between declared pairs (morphicons, ADR 0001 M1-E1). `icons.svg` and any icon guidance below no longer apply.

A personal macOS command center where Bots discuss and do the work. The UI should feel like a native Mac app that happens to be quiet: it speaks when a decision or a result needs the owner (vision P1), explains itself without prose (P9), and moves with Apple-level calm.

Canonical files: `tokens.css` (all tokens), `motion.json` (motion source). Derived: `tailwind-v4.css`, `motion.ts`, and the marked motion blocks inside `tokens.css` — regenerate with `bun run tokens:build`; never hand-edit.

## 1. Identity

- **Native, not themed.** System font, macOS semantic colours, macOS control metrics (13 pt body, 28 px controls). A Mac user should not be able to tell where AppKit ends.
- **One accent.** System-blue family, used for the single primary action and the focus ring. At most two visible uses per screen.
- **Risk is a word, a glyph and a colour** — never colour alone.
- **Calm, physical, quick motion.** Springs move things; curves fade things. Nothing loops except progress, and that stops.

## 2. Colour

All colours use `light-dark()`; `:root` follows the OS, `data-theme="light|dark"` on `<html>` forces one, `.scheme-light/.scheme-dark` force a subtree.

| Role | Tokens | Rule |
|---|---|---|
| Labels | `--label-primary/secondary/tertiary/quaternary` | Translucent black/white like `NSColor.labelColor`. Text uses primary or secondary only; tertiary is for glyphs and disabled controls. |
| Separators | `--separator`, `--separator-strong` | 0.5 px hairlines (`--elev-ring`). |
| Fills | `--fill-primary…quaternary` | Control and inset backgrounds (buttons, code preview, fields). |
| Backgrounds | `--bg-grouped` (= `--bg`), `--bg-content` (= `--surface`), `--bg-window` | Grouped canvas with raised white / `#2c2c2e` cards. |
| Accent | `--accent` (fill), `--accent-text` (tinted text) | Fill passes 4.5:1 with white; dark-mode tinted text uses `--accent-text`. |
| Semantic | `--success/warn/danger` (tints) and `*-text` (glyphs, labels) | Base hues only as fills/tints; `*-text` meets 4.5:1 on `--surface`. |
| Risk tiers | `--risk-1/2/3` + `-fill` | 1 = outside scope (neutral), 2 = external (orange), 3 = irreversible or credential (red). |

Deliberate deviations from Apple's published values, all for WCAG AA: secondary label alpha 0.60 (Apple 0.50 gives 3.9:1); accent `#0a6cff` (Apple `#007aff` gives 4.0:1 with white).

## 3. Type

`-apple-system` / `system-ui` (SF Pro) and `ui-monospace` (SF Mono). macOS sizes: 11 footnote · 12 callout · **13 body** · 15 title 3 · 17 title 2 · 22 title 1 · 26 large title. Three weights: 400 read, 500 emphasize, 600 announce. No manual tracking: SF applies size-specific tracking itself under CoreText. Button labels use title case (Allow Once). Numbers that change in place use `tabular-nums`.

## 4. Space, size, shape

- 4/8 pt scale: `--space-1…12`. Card padding 12/16; gaps 8 inside a row, 12 between rows, 16 between timeline items.
- Controls: `--control-h` 28 px (clears the 24 px AA target), `--control-h-sm` 22 px.
- Radii: 4 (kbd), 7 (controls, code), 12 (cards), 16 (windows, HUDs), pill (chips). WebKit has no continuous corners; native layers should use `.continuous`.

## 5. Elevation and materials

Three levels plus overlay: `--elev-flat`, `--elev-ring` (hairline), `--elev-raised` (cards), `--elev-overlay` (windows, HUDs). Translucent materials (`--material-bar`, `--material-hud` + their `-filter` blur) only where content scrolls under chrome or something floats. Never on cards.

## 6. Motion

Source: `motion.json`. Springs use SwiftUI's `Spring(duration:bounce:)` (stiffness = (2π/d)², damping ratio = 1 − bounce) and compile to CSS `linear()` with a run time (settles within 1%).

| Token | Kind | Value | Use |
|---|---|---|---|
| `--spring-default` | spring | 0.45 s, bounce 0 → runs 476 ms | Layout change: expand/collapse, collapse into receipt, sibling reflow |
| `--spring-enter` | spring | 0.40 s, bounce 0.10 → 327 ms | UI entering: card arrives, queue promotion |
| `--spring-snappy` | spring | 0.30 s, bounce 0.15 → 214 ms | Press release, chevron rotation |
| `--ease-standard` | curve | cubic-bezier(0.2, 0, 0, 1) | Opacity and colour between known values |
| `--ease-out` / `--ease-in` | curve | (0.16, 1, 0.3, 1) / (0.4, 0, 1, 1) | Content arriving / leaving |
| `--motion-instant` / `fast` / `base` / `enter` | duration | 100 / 150 / 200 / 250 ms | Press · state confirmation · crossfade · entering opacity |
| `--motion-spin` | duration | 900 ms | One spinner revolution (stops after 60 s) |

Rules:
- Springs for translate/scale/rotate/clip; curves for opacity/colour. Never animate `height` of live content — use FLIP (transform) plus a measured `clip-path`.
- Reduced motion (`prefers-reduced-motion` or `data-motion="reduced"`): springs become `--ease-standard` at `--motion-fast`, `--motion-travel` becomes 0, so every distance collapses to a crossfade. The spinner breathes instead of rotating.
- Motion confirms a state that already exists; it is never the only signal.
- Screens may not contain raw colours, durations or easing (`bun run lint`).

## 7. Components (`components.css`, fixture `components.html`)

Button (primary, default, destructive = red label on normal fill, plain, icon) · keyboard hint · risk chip · agent avatar (monogram on fill; no brand logos) · code preview and diff · text field · card · hairline · spinner · window chrome with material toolbar · HUD · segmented control. Icons are 16 px monoline SVG (`icons.svg`, 1.5 stroke, `currentColor`).

## 8. Do / don't

- Do let layout and glyphs carry meaning; a label is one or two words.
- Do keep button positions stable across variants (muscle memory beats emphasis).
- Do pair every colour signal with a glyph and a word.
- Don't add a second accent, gradients, emoji icons, coloured left borders on cards, or decorative motion.
- Don't use tertiary label for text someone has to read.
- Don't loop anything except progress, and stop progress at 60 s.

## 9. Direction contract (pilot 2)

`tokens.css` here is also the contract for `directions/<id>/`: every public name declared in this file's `:root` must be declared by every direction and vice versa (`bun run tokens:check`), so screens switch direction by swapping the token file. The v2 block (`--titlebar-*`, `--traffic-*`, `--highlight`, `--*-sheen`, `--surface-filter`, `--inset-*`, `--control-*`, `--accent-glow`, `--bubble-*`, `--avatar-*`, `--icon-stroke`, `--tracking-ui/caps`, `--weight-display`, `--kbd-fade`) carries what the directions needed; values here reproduce the native look. `motion.json` gains `iconMorph`, compiled to `--morph-stiffness/-damping/-settle` for morphicons (settle ≤ 400 ms). Screens now draw Lucide icon data through morphicons; `icons.svg` remains for `components.html`.
