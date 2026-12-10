# talktalk — direction "blend"

Owner-approved recommendation (2026-12-09): **tactile's body with precise's edge.** Frosted, translucent layers over a softly lit canvas, large round corners, friendly type and a lagoon primary action make it feel like a consumer app with character; three exact details borrowed from precise — keycaps, monospaced metadata and crisp hairlines — keep it trustworthy where it shows commands, times and steps. Calm, not native macOS: no system blue, no SF, no sidebar-vibrancy pastiche.

Files: `tokens.css` (canonical; motion blocks generated) · `motion.json` · `components.css` (direction layer) · `tailwind-v4.css`, `motion.ts` (derived) · `fonts/` (Bricolage Grotesque, Figtree, Geist Mono — SIL OFL 1.1, licences in `fonts/OFL-*.txt`). Same public token names as `system/tokens.css`; `--_` names are private.

## 1. What comes from each parent

| From **tactile** (the body) | From **precise** (the edge) |
|---|---|
| Translucent `--surface` + `--surface-filter` blur, lit top edge, three-step shadow stack | **Keycap hints**: ⌘↩ / ⌥⌘↩ / ⌘⌫ inside the active card's buttons and `esc` / ↩ beside the composer's send button are ringed keycaps (`.btn .kbd`, `.kbd--cap`) |
| Lit canvas (`--window-sheen`, lilac top-left, lagoon bottom-right), slightly quieter than tactile | **Monospaced metadata** in Geist Mono: times, lane status capsule, tier word (lowercase), ids, durations, counts, file sizes, model id (`.meta`, `.approval__tier`, `.approval__time`, `.receipt__meta`, `.titlebar__lanes`) |
| Radii 6 · 10 · 18 · 22 · pill; 30 px controls; raised pill buttons with give | **Crisp 1 px hairlines** where structure must read exactly: the title-bar separator (`--titlebar-border`), code and command wells (`--inset-shadow` = 1 px ring instead of tactile's soft dip), trace rows, Markdown tables |
| Lagoon `#2cc4d4` fills the single primary action; lilac only for the owner's bubble and avatar | Mono for code blocks and commands (Geist Mono replaces JetBrains Mono, so metadata and code share one face) |
| Bricolage Grotesque names, Figtree UI, squircle status glyph, soft tier pill, lilac bubble with tail corner | — volt, uppercase tier words, tier signal line and graphite neutrals are **not** taken |

New in blend (neither parent): Bot avatars are neutral raised discs (`--avatar-bg: var(--control-bg)`), so lilac really is reserved for the owner (tactile also tinted agent avatars lilac).

## 2. Colour

| Role | Light | Dark | Notes |
|---|---|---|---|
| Desk / canvas | `#dcd8e8` / `#efedf6` | `#0c0b10` / `#16151c` | as tactile |
| Card | white 74 % + blur | `rgb(44 41 56 / .72)` + blur | measured composited |
| Text / secondary | `#1c1a24` / `#5b5770` | `#f2f0f8` / `#aca8be` | |
| Accent (lagoon fill) | `#2cc4d4` + `#06262b` label | `#46d6e3` + `#06262b` | |
| Accent text, focus | `#05666f` | `#5fdeea` | one step deeper than tactile (syntax function on a canvas code well: 4.52 → 5.29:1) |
| Lilac (owner bubble, owner avatar) | `#e6e0ff` / `#3f3482` | `#332d52` / `#dcd4ff` | `--bubble-*` only |
| Bot avatar | `--control-bg` + ink | same | neutral raised disc |
| Hairline (private) | `rgb(40 30 90 / .12)` | `rgb(255 255 255 / .11)` | `--_hairline` → `--titlebar-border`, `--inset-shadow` |
| Risk 2 / Risk 3 / Success | `#a24c06` / `#b01c2f` / `#136c39` | `#ffb066` / `#ff8a95` / `#5edb94` | as tactile |

Accent budget: one lagoon fill per view. When an approval is pending it owns the accent; the composer's send button stays a neutral raised control until nothing else waits on the owner (then it turns lagoon). Syntax highlighting avoids extra hues: keywords are weight, functions `--accent-text`, types `--warn-text`, comments `--muted`.

Craft deviation (inherited from tactile): an accent pair instead of one accent; lilac never marks an action.

## 3. Type

Bricolage Grotesque (names, wordmark, headings; width 92 %) · Figtree (UI and prose) · Geist Mono (metadata, code, commands). 11.5 / 12.5 / **13.5 body** / 16 / 19 / 24. Weights 400 · 550 · 650. Three faces like tactile; the mono is functional and borrowed from precise so metadata reads as data.

## 4. Space and shape

4/8 rhythm. Card padding 12/16/16. Radii 6 (keycaps, inline code, tail corner) · 10 (controls, wells, code blocks, glyph) · 18 (cards, trace group, rail tiles) · 22 (window, composer, bubble) · pill (tier, capsule, chips, send). Controls 30 px. Hairlines are 1 px, never 0.5 px, and always neutral.

## 5. Elevation and materials

Tactile's raised stack for cards, composer and controls. Wells (code, commands, attachment chips, inline code) are flat and ringed by a 1 px hairline instead of inset-shadowed: content you must read exactly sits in a crisp frame, everything you touch floats. Title bar: transparent over the lit canvas, 1 px hairline separator; content is clipped below it.

## 6. Motion

| Token | Spring / curve | Run | Use |
|---|---|---|---|
| `--spring-default` | 0.42 s, bounce 0.04 | 404 ms | expand/collapse (card details, trace group, trace line), collapse into receipt, sibling FLIP |
| `--spring-enter` | 0.40 s, bounce 0.12 | 310 ms | card and message arrival; a resolving spinner settling upright |
| `--spring-snappy` | 0.28 s, bounce 0.20 | 284 ms | press release (give) |
| `--motion-instant/fast/base/enter/spin` | — | 100 / 150 / 200 / 240 / 900 ms | press · confirmation · crossfade · entering opacity · spinner, caret and typing loops |
| `--morph-stiffness/-damping` | 0.25 s, bounce 0.10 (k 631.65, c 45.24) | settles 334 ms | icon morphs (below) |

Tactile's give, settled sooner: less bounce on every spring so the frosted layers feel calm rather than playful. Reduced motion: springs → `--ease-standard` · `--motion-fast`, travel 0 (no press scale, no lift, no slide; the caret and typing dots only fade; spinners breathe).

### Icon morphs — proposed ADR 0001 M1 exception

[morphicons](https://github.com/guillermolg00/morphicons) 2.0.2 (MIT) morphs Lucide icon data on `requestAnimationFrame`, which M1 forbids in general. Bounded exception, enforced by tooling:

- **Scope:** icon morphs only — approval status glyph (risk → check / x / clock / alert), chevrons (details, trace summary, trace lines), trace step status (spinner → check / x), composer submit (send ↔ stop). Everything else stays CSS/WAAPI on transform/opacity/clip-path.
- **≤ 400 ms:** `bun run tokens:check` simulates morphicons' integrator and settle criterion and fails above 400 ms. Simulated: 334 ms.
- **Spring from tokens:** `iconSpring()` reads `--morph-stiffness` / `--morph-damping`; `bun run lint` rejects numeric springs, presets and any `morphTo()` without `iconSpring()`.
- **Reduced motion follows the OS:** `reducedMotion: "user"`.

## 7. Components

From `system/components.css`, skinned by tokens and `components.css`: frosted lane capsule (mono), squircle glyph, soft tier pill with a mono lowercase word, raised pill buttons with give and ringed keycaps, hairline-framed wells, lilac owner bubble with tail corner, neutral raised Bot avatars. Conversation screen additions use the same rules: trace rows divided by hairlines, Markdown tables framed by one, code block header separated by one.

## 8. Verification (this direction)

- Contrast (`bun run contrast`, 44 pairs per scheme incl. the conversation screen, translucent layers composited over the canvas): worst text 4.55:1 light (hint on lagoon) / 4.85:1 dark (tier 3 chip); worst non-text 5.34:1 / 6.42:1.
- Baselines: `screens/approval-card/baseline/blend/` (8 states × light/dark), `screens/conversation/baseline/blend/` (4 states × light/dark).
- Translucency is measured over the plain canvas; text never sits over the sheen's strongest point.

## 9. Do / don't

- Do keep the body soft (rim, lit edge, stacked shadow) and the data crisp (hairline, mono).
- Do keep lagoon for the one action and lilac for the owner's voice; Bots are neutral.
- Do use mono for anything you might copy or compare (times, ids, sizes, commands); never for prose.
- Don't add hairlines to surfaces you touch (buttons, chips, cards): they float; hairlines frame what you read.
- Don't bounce anything that is not a direct response (press, arrival, glyph morph).
