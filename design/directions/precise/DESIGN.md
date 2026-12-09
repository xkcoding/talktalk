# talktalk — direction "precise"

Modern minimal with an edge: graphite neutrals, 1 px hairlines that carry all structure, one vivid accent (volt) used only for the primary action and focus, and tight Geist type. It should read like a tool built by people who care about exactness — quick, quiet, nothing decorative that a line could do instead.

Files: `tokens.css` (canonical; motion blocks generated) · `motion.json` (motion source) · `components.css` (direction layer) · `tailwind-v4.css`, `motion.ts` (derived) · `fonts/` (Geist, Geist Mono — SIL OFL 1.1, `fonts/OFL-Geist.txt`). Same public token names as `system/tokens.css`; `--_` names are private.

## 1. Identity

- **Hairline first.** Cards, controls and wells are drawn with 1 px rings (`--separator-strong`); shadows are a soft second layer.
- **One vivid accent.** Volt `#c4f24a` fills Allow Once / Retry with an ink label; in dark it carries a faint rim and glow (`--accent-glow`), the only effect in the system. Focus ring uses `--accent-text`.
- **Tier signal line.** A 1 px gradient in the tier colour runs along the card's top edge — risk is visible before reading, and it is not a coloured left border.
- **Mono labels.** Tier word, times and lane status are Geist Mono; the tier word is uppercase with `--tracking-caps`.
- **Keycap hints.** ⌘↩ / ⌥⌘↩ / ⌘⌫ render as ringed keycaps inside the active card's buttons.

## 2. Colour

| Role | Light | Dark | Notes |
|---|---|---|---|
| Desk / window / card | `#e6e7ea` / `#fafafb` / `#ffffff` | `#050506` / `#0c0d0f` / `#141518` | `--bg-window` / `--bg` / `--surface` |
| Text / secondary | `#0e0f12` / `#5b5f69` | `#ededf0` / `#9a9ea8` | opaque, not translucent |
| Accent (fill) | `#c4f24a` + ink label | same | `--accent`, `--accent-on #0e0f12` |
| Accent text, focus | `#4a6b00` | `#c4f24a` | `--accent-text` |
| Risk 2 (External) | `#a24a05` | `#fbbf24` | amber, on `--risk-2-fill` |
| Risk 3 (Irreversible, Credential) | `#c4262c` | `#ff7b80` | red |
| Risk 1 (Outside scope) | secondary label | secondary label | neutral |
| Success text | `#126f37` | `#4ade80` | receipts, diff + |

Accent budget: primary button + focus ring. Lane dot in the title bar takes the waiting request's tier colour (semantic, not accent).

## 3. Type

Geist (UI and names) + Geist Mono (commands, times, tier word, lane status): one superfamily. macOS density: 11 / 12 / **13 body** / 14 title / 17. Weights 400 · 500 · 600. Display tracking −0.02 em on names and the wordmark; uppercase labels +0.06 em; stylistic sets `ss01`, `cv11`.

## 4. Space and shape

4/8 rhythm. Card padding 12/16. Radii 4 (glyph, kbd, chips) · 6 (controls, wells) · 10 (cards) · 12 (window). Controls 28 px.

## 5. Elevation and materials

`--elev-raised` = 1 px ring + inset top highlight (dark only) + 1/20 px shadows. Wells (`--inset-bg`) are darker than the card in dark mode and ringed. `--window-sheen` / `--surface-sheen`: a 3 % white top light in dark, nothing in light. Title bar: solid `--bg` with a hairline; the timeline starts below it, so content is clipped at the separator (top 16 px fade mask).

## 6. Motion

| Token | Spring / curve | Run | Use |
|---|---|---|---|
| `--spring-default` | 0.40 s, bounce 0 | 424 ms | expand/collapse, collapse into receipt, queue |
| `--spring-enter` | 0.36 s, bounce 0.05 | 338 ms | card arrival |
| `--spring-snappy` | 0.26 s, bounce 0.10 | 213 ms | press release |
| `--motion-instant/fast/base/enter/spin` | — | 90 / 140 / 180 / 220 / 800 ms | press · confirmation · crossfade · entering opacity · spinner |
| `--morph-stiffness/-damping` | 0.22 s, bounce 0.05 (k 815.67, c 54.26) | settles 350 ms | icon morphs (below) |

Reduced motion: springs → `--ease-standard` · `--motion-fast`, travel 0.

### Icon morphs — proposed ADR 0001 M1 exception

[morphicons](https://github.com/guillermolg00/morphicons) 2.0.2 (MIT) morphs Lucide icon data on `requestAnimationFrame`, which M1 forbids in general. Bounded exception, enforced by tooling:

- **Scope:** icon morphs only — status glyph (risk → check / x / clock / alert) and the details chevron. Everything else stays CSS/WAAPI on transform/opacity/clip-path.
- **≤ 400 ms:** `bun run tokens:check` simulates morphicons' integrator and settle criterion (|1−x| < 0.001, |v| < 0.02, including the driver's first zero-dt frame) and fails above 400 ms. Measured in WebKit: ≈ 330 ms.
- **Spring from tokens:** `iconSpring()` reads `--morph-stiffness` / `--morph-damping`; `bun run lint` rejects numeric springs, presets, and any `morphTo()` without `iconSpring()`.
- **Reduced motion follows the OS:** `reducedMotion: "user"` (the prototype's dev toggle maps `reduced` → `"always"`, `full` → `"never"`).

## 7. Components

Primitives from `system/components.css`, skinned by tokens (`--control-*`, `--inset-*`, `--accent-glow`) and `components.css`: tier signal line, square glyph tile with tinted rim, mono tier word, keycap hints, ringed square chips.

## 8. Verification (this direction)

- Contrast (`bun run contrast`, 44 pairs per scheme incl. the conversation screen): worst text 4.66:1 light / 5.71:1 dark; worst non-text 5.34:1 / 7.24:1.
- Baselines: `screens/approval-card/baseline/precise/` (8 states × light/dark), `screens/conversation/baseline/precise/` (4 states × light/dark).

## 9. Do / don't

- Do let lines and the tier signal carry meaning; a label is one word.
- Do keep volt to the single primary action (and focus).
- Don't add a second glow, gradients on fills, or a coloured left border.
- Don't use mono for prose; it is for commands, times and labels.
