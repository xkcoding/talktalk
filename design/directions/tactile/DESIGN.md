# talktalk — direction "tactile"

Soft, layered and lively: frosted, translucent cards float over a gently lit canvas, with large round corners and depth from stacked shadows and a lit top edge. A characterful accent pair — lagoon for the one action, lilac for the owner's own voice — and springs with a little give on press and arrival make it feel alive without ever looping.

Files: `tokens.css` (canonical; motion blocks generated) · `motion.json` · `components.css` (direction layer) · `tailwind-v4.css`, `motion.ts` (derived) · `fonts/` (Bricolage Grotesque, Figtree, JetBrains Mono — SIL OFL 1.1, licences in `fonts/OFL-*.txt`). Same public token names as `system/tokens.css`; `--_` names are private.

## 1. Identity

- **Layers.** Cards are translucent (`--surface` ≈ 74 % white / 72 % plum-grey) with `--surface-filter` blur, a lit top edge (`--highlight`) and a three-step shadow stack.
- **Lit canvas.** `--window-sheen`: a faint lilac light top-left and lagoon light bottom-right — ambient, low-contrast, never behind text at strength.
- **Accent pair.** Lagoon `#2cc4d4` fills the single primary action (deep-ink label, soft lagoon glow). Lilac tints the owner's bubble (with a tail corner) and avatars — the owner's voice, never an action colour.
- **Squircle glyph.** The status glyph is a 28 px rounded tile with a lit edge; tier word is a soft pill.
- **Give.** Buttons are raised pills that press to 0.95 on a bouncy spring; peeks lift 1 px on hover.
- **Frosted capsule.** Lane status in the title bar is a raised pill.

## 2. Colour

| Role | Light | Dark | Notes |
|---|---|---|---|
| Desk / canvas | `#dcd8e8` / `#efedf6` | `#0c0b10` / `#16151c` | lavender-grey |
| Card | white 74 % + blur | `rgb(44 41 56 / .72)` + blur | measured composited |
| Text / secondary | `#1c1a24` / `#5b5770` | `#f2f0f8` / `#aca8be` | |
| Accent (lagoon fill) | `#2cc4d4` + `#06262b` label | `#46d6e3` + `#06262b` | |
| Accent text, focus | `#06717d` | `#5fdeea` | |
| Lilac (bubble, avatar) | `#e6e0ff` / `#3f3482` | `#332d52` / `#dcd4ff` | `--bubble-*`, `--avatar-*` |
| Risk 2 (External) | `#a24c06` | `#ffb066` | |
| Risk 3 (Irreversible, Credential) | `#b01c2f` | `#ff8a95` | |
| Success text | `#136c39` | `#5edb94` | |

Craft deviation: the craft rule says one accent. The owner asked for an accent pair; lilac is confined to the owner's own messages and avatars and never marks an action, so the action budget (primary + focus) is unchanged.

## 3. Type

Bricolage Grotesque (names, wordmark; width 92 %, opsz on) · Figtree (UI) · JetBrains Mono (commands). 11.5 / 12.5 / **13.5 body** / 16 / 19. Weights 400 · 550 · 650. Display tracking −0.01 em.

## 4. Space and shape

4/8 rhythm. Card padding 12/16/16. Radii 6 (glyph-sm, bubble tail) · 10 (controls, wells, glyph) · 18 (cards) · 22 (window, bubble) · pill (tier, capsule, icon buttons). Controls 30 px.

## 5. Elevation and materials

`--elev-raised` = 0.5 px rim + lit top edge + 1/6/18 px shadows. Controls carry their own raised stack (`--control-shadow`); wells are inset (`--inset-shadow`). Title bar is transparent over the lit canvas with a hairline; the timeline starts below it, so content is clipped at the separator (top 16 px fade mask).

## 6. Motion

| Token | Spring / curve | Run | Use |
|---|---|---|---|
| `--spring-default` | 0.45 s, bounce 0.06 | 411 ms | expand/collapse, collapse into receipt, queue |
| `--spring-enter` | 0.42 s, bounce 0.18 | 402 ms | card arrival (a little settle) |
| `--spring-snappy` | 0.30 s, bounce 0.28 | 316 ms | press release (give), peek lift |
| `--motion-instant/fast/base/enter/spin` | — | 100 / 150 / 200 / 260 / 900 ms | press · confirmation · crossfade · entering opacity · spinner |
| `--morph-stiffness/-damping` | 0.26 s, bounce 0.15 (k 584, c 41.08) | settles 367 ms | icon morphs (below), small overshoot |

Reduced motion: springs → `--ease-standard` · `--motion-fast`, travel 0 (no press scale, no lift).

### Icon morphs — proposed ADR 0001 M1 exception

[morphicons](https://github.com/guillermolg00/morphicons) 2.0.2 (MIT) morphs Lucide icon data on `requestAnimationFrame`, which M1 forbids in general. Bounded exception, enforced by tooling:

- **Scope:** icon morphs only — the squircle glyph (risk → check / x / clock / alert) and the details chevron. Everything else stays CSS/WAAPI on transform/opacity/clip-path.
- **≤ 400 ms:** `bun run tokens:check` simulates morphicons' integrator and settle criterion (including its first zero-dt frame) and fails above 400 ms. Measured in WebKit: ≈ 355 ms.
- **Spring from tokens:** `iconSpring()` reads `--morph-stiffness` / `--morph-damping`; `bun run lint` rejects numeric springs, presets and any `morphTo()` without `iconSpring()`.
- **Reduced motion follows the OS:** `reducedMotion: "user"`.

## 7. Components

Primitives from `system/components.css`, skinned by tokens and `components.css`: frosted lane capsule, squircle glyph, tier pill, raised pill buttons with give, inset wells, lilac bubble with tail corner, round avatars.

## 8. Verification (this direction)

- Contrast (`bun run contrast`, 44 pairs per scheme incl. the conversation screen, translucent card composited over the canvas): worst text 4.52:1 light (syntax function on a canvas code well) / 4.85:1 dark; worst non-text 4.94:1 / 6.42:1.
- Baselines: `screens/approval-card/baseline/tactile/` (8 states × light/dark), `screens/conversation/baseline/tactile/` (4 states × light/dark).
- Translucency is measured over the plain canvas; text never sits over the sheen's strongest point. Re-check if the sheen grows.

## 9. Do / don't

- Do keep depth physical: rim, lit edge, stacked shadow — in that order.
- Do keep lilac for the owner's voice and lagoon for the one action.
- Don't let the sheen become a decorative blob; it stays under 20 % alpha.
- Don't bounce anything that is not a direct response (press, arrival, glyph morph).
