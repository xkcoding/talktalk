# talktalk design

Design artifacts required before any UI is built (vision D-012). Format: Open Design design-system packages (`system/` and `directions/<id>/`) plus runnable screen prototypes (`screens/`). Open Design is the workbench; nothing here depends on it.

## Packages

- `system/` — the native baseline and the **token contract**: every public token name in `system/tokens.css` must be declared by every direction, so a screen switches direction by swapping the token file.
- `directions/precise` · `directions/editorial` · `directions/tactile` — three candidate visual directions (pilot 2); `directions/blend` — the owner-approved recommendation (tactile's body + precise's keycaps, mono metadata and hairlines). Each has `DESIGN.md`, `tokens.css`, `motion.json`, `components.css` (direction layer), `manifest.json`, derived `tailwind-v4.css` / `motion.ts`, and bundled OFL fonts in `fonts/`.
- `directions/blend-<palette>` — palette variants of blend (owner feedback: keep blend's structure, replace its lilac + lagoon colours): `graphite-coral` · `ink-indigo` · `stone-emerald` · `navy-amber` · `mono-red` · `slate-lime`. Only the colour layer differs. Canonical source is `palette.css` (`@extends blend`, colour tokens only); `tokens.css`, `tailwind-v4.css`, `motion.ts` are generated from `../blend/tokens.css` + `palette.css`; `components.css` imports blend's; fonts and `motion.json` are blend's.

## Workflow

1. Change tokens in a package's `tokens.css` or `motion.json` (springs, curves, durations, `iconMorph`), or a palette variant's `palette.css`. New public names go into `system/tokens.css` first, then every direction; `--_` names are package-private helpers. A new direction id also goes into `screens/directions.js`.
2. `bun run tokens:build` regenerates the motion blocks in each `tokens.css`, plus `tailwind-v4.css` and `motion.ts`, for every package, and each palette variant's whole `tokens.css`.
3. Build or update a screen under `screens/<name>/` using only tokens: `index.html` (every state via `?state=`, every direction via `?direction=`), `spec.md`, `baseline/<direction>/`.
4. Verify (below), regenerate baselines, review in Open Design or the browser.

Icons are Lucide icon data (`lucide`, not `lucide-react`) morphed by [morphicons](https://github.com/guillermolg00/morphicons) (ADR 0002 §2.4; icon morphs are the only JS-driven motion, ADR 0001 M1-E1).

- **Product UI (HeroUI prototype): `system/icons.json` is the only icon source.** It lists every UI icon by canonical Lucide name, the size tokens (14 / 16 / 20 px), the stroke per size (1.25 / 1.5 / 1.75 px rendered) and the declared morph pairs. `bun run icons:build` writes `system/icons.ts`: one IconNode table for UI icons and the status glyphs of `status.json` (copied once from the pinned `lucide`). It is drawn only by `<Icon name>` (`prototypes/heroui/src/icons/`). A name change between a declared pair morphs; any other change swaps. Catalogue: `prototypes/heroui/icons.html`.
- Screens (`screens/`, custom components): `bun run vendor:build` copies morphicons' `dom` entry and the used Lucide IconNodes into `vendor/` so they run from any static server.

## Preview

```sh
cd design
bun install
bun run dev        # http://127.0.0.1:4173/screens/approval-card/?direction=precise&state=pending&controls=1
                   # http://127.0.0.1:4173/screens/conversation/?direction=blend&state=streaming&controls=1
```

- `?direction=precise|editorial|tactile|blend|blend-<palette>` (list: `screens/directions.js`; default `precise` for approval-card, `blend` for conversation)
- approval-card `?state=pending|pending-expanded|approving|approved|denied|expired|failed|queued`
- conversation `?state=streaming|idle|trace-expanded|empty`
- `&controls=1` shows the dev strip (direction, blend palette, state, theme, reduced motion, replay entrance)
- Palette board: http://127.0.0.1:4173/screens/palette-board/ — blend and every palette variant, the conversation's key area (owner bubble; code, approval card, composer) in light | dark, with resolved accent and owner hexes
- `&theme=light|dark`, `&motion=reduced|full`, `&ack=never` (agent never confirms → slow notice, then failure)
- System fixture: http://127.0.0.1:4173/system/components.html

## Verify

```sh
bun run tokens:check      # every package: generated files current, token contract, Open Design schema, icon-morph settle ≤ 400 ms;
                          #   palette.css sets colour tokens only; screens/directions.js matches directions/
bun run vendor:check      # vendor/ matches node_modules (morphicons, lucide)
bun run status:check      # system/status.json: schema, canonical Lucide glyphs (aliases rejected), transitions, distinct states,
                          #   labels ≤ 6 characters; system/status.ts current (`bun run status:build` regenerates it)
bun run icons:check       # system/icons.json: canonical Lucide names (aliases rejected), sizes, stroke, morph pairs name listed icons;
                          #   every icon used (prototype literal or content.json `icon`); system/icons.ts current (`bun run icons:build`)
bun test scripts/         # fixture tests for the status and icon lint rules, status:check and icons:check
bun run lint              # screens/, directions/, system/components.*: no raw colours, durations, easing, morph springs or private tokens (palette.css is a token file);
                          #   HeroUI prototype: status-tone, status-primitive, status-literal (states.md §8);
                          #   icon-source (no icon package, raw <svg> or morphicons outside src/icons|status), icon-morph (Icon ternaries use declared pairs)
bun run contrast          # WCAG AA: 44 token pairs (approval card + conversation) × light/dark × every direction incl. palettes, resolved in WebKit;
                          #   plus distinctness (OKLab ΔE): action vs external/irreversible tiers, tiers vs each other, action text vs success, syntax hues
bun run screens:baseline  # Playwright WebKit, 2x: every state × light/dark × every full direction, every screen → screens/*/baseline/<direction>/;
                          #   palettes: conversation streaming light/dark; palette board → screens/palette-board/baseline/board.png
bun run verify            # tokens:check + vendor:check + status:check + icons:check + lint
```

First run needs the browser: `bunx playwright install webkit`.

## Layout

```
system/       manifest.json · DESIGN.md · tokens.css (contract) · motion.json · states.md · status.json (registry) · icons.json (icon source) · screen-checklist.md
              tailwind-v4.css, motion.ts, status.ts, icons.ts, theme.css (derived) · components.css · components.html · icons.svg (superseded custom glyphs)
directions/   <id>/ manifest.json · DESIGN.md · tokens.css · motion.json · components.css
                    tailwind-v4.css, motion.ts (derived) · fonts/ (woff2 + OFL licences)
              blend-<palette>/ manifest.json · DESIGN.md · palette.css (canonical) · components.css (imports blend's)
                    tokens.css, tailwind-v4.css, motion.ts (derived from ../blend + palette.css)
screens/      approval-card/ index.html · approval-card.css · approval-card.js · approval-card.view.js (shared templates) · spec.md · baseline/<direction>/
              conversation/  index.html · conversation.css · conversation.js · content.json · spec.md · baseline/<direction>/
              palette-board/ index.html · palette-board.css · palette-board.js · baseline/board.png
              directions.js  direction ids every screen accepts (checked by tokens:check)
vendor/       morphicons/ (MIT) · icons.js + lucide-LICENSE (ISC) — generated by vendor:build
scripts/      tokens.ts · vendor.ts · status.ts · icons.ts · lint.ts (+ lint.test.ts) · serve.ts · baseline.spec.ts · contrast.spec.ts
```
