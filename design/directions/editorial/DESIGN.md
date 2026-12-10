# talktalk — direction "editorial"

Warm, crafted and typographic: card stock on a linen desk by day, warm charcoal by night; structure drawn with printed rules instead of shadows. A refined optical-size serif names people and places, a humanist sans runs the interface, and risk speaks as a tracked small-caps kicker. Colour is restrained to one ink-blue action; the rhythm is generous and unhurried.

Files: `tokens.css` (canonical; motion blocks generated) · `motion.json` · `components.css` (direction layer) · `tailwind-v4.css`, `motion.ts` (derived) · `fonts/` (Newsreader, Source Sans 3, Source Code Pro — SIL OFL 1.1, licences in `fonts/OFL-*.txt`). Same public token names as `system/tokens.css`; `--_` names are private.

## 1. Identity

- **Printed, not lit.** Cards are flat card stock with a 1 px rule (`--elev-raised` is ring + 1 px drop); the card header sits above its own rule.
- **Masthead.** The title bar centres an italic Newsreader "talktalk"; lane status is set in small caps.
- **Seal glyph.** The status glyph is a ruled circle in the tier colour — a stamp that becomes ✓ / × / clock / alert.
- **Kickers.** Tier word and detail chips are uppercase Source Sans, +0.09 em, tier-coloured, no fill.
- **Ledger receipts.** "Allowed once" / "Denied" in italic serif; the owner's note in italic quotes.
- **One action colour.** Ink blue fills Allow Once / Retry; secondary buttons are outlined rules.

## 2. Colour

| Role | Light | Dark | Notes |
|---|---|---|---|
| Desk / paper / card | `#e6dfd1` / `#f5f0e6` / `#fffcf5` | `#0f0e0c` / `#1a1815` / `#221f1a` | warm neutrals |
| Ink / secondary | `#1f1b16` / `#665d52` | `#eee7db` / `#aba193` | |
| Accent (fill / text) | `#27428f` + paper label | `#a9bbf2` + ink label | ink blue; lighter "blue ink" at night |
| Risk 2 (External) | `#93460c` | `#eaa96c` | burnt sienna |
| Risk 3 (Irreversible, Credential) | `#a3241e` | `#f0928a` | oxblood |
| Risk 1 (Outside scope) | secondary ink | secondary ink | neutral |
| Success text | `#2f6a3a` | `#8cc79a` | moss |
| Rules | ink at 12 % / 22 % | paper at 11 % / 20 % | `--separator`, `--separator-strong` |

## 3. Type

Newsreader (display: wordmark, agent names, receipts, impact line; opsz axis on) · Source Sans 3 (UI) · Source Code Pro (commands). One step up from the macOS scale because Source Sans has a small x-height: 12 / 13 / **14 body** / 17 / 20. Weights 400 · 500 · 600; serif names at 500. Kickers +0.09 em; small caps via `font-variant-caps: all-small-caps`.

Craft deviation: three faces (serif, sans, mono) where the craft rule caps at two. The mono is functional (exact commands) and shares Adobe's Source design DNA with the sans; the owner may prefer system `ui-monospace`.

## 4. Space and shape

Generous: space 4 · 8 · 12 · **18** · 22 · 28 · 36 · 56. Card padding 18/22. Radii 2 · 4 (controls) · 6 (cards) · 10 (window) — printed, nearly square. Controls 30 px.

## 5. Elevation and materials

No glows, no sheens. `--elev-overlay` (window) is the only real shadow. Wells are a slightly darker paper (`--inset-bg`). Title bar: solid paper with a strong rule; the timeline starts below it, so content is clipped at the rule (top 16 px fade mask).

## 6. Motion

| Token | Spring / curve | Run | Use |
|---|---|---|---|
| `--spring-default` | 0.46 s, bounce 0 | 487 ms | expand/collapse, collapse into receipt, queue |
| `--spring-enter` | 0.42 s, bounce 0 | 445 ms | card arrival |
| `--spring-snappy` | 0.32 s, bounce 0.05 | 301 ms | press release |
| `--motion-instant/fast/base/enter/spin` | — | 110 / 170 / 220 / 280 / 1000 ms | press · confirmation · crossfade · entering opacity · spinner |
| `--morph-stiffness/-damping` | 0.22 s, bounce 0 (k 815.67, c 57.12) | settles 384 ms | icon morphs (below) |

Unhurried, never bouncy. Reduced motion: springs → `--ease-standard` · `--motion-fast`, travel 0.

### Icon morphs — proposed ADR 0001 M1 exception

[morphicons](https://github.com/guillermolg00/morphicons) 2.0.2 (MIT) morphs Lucide icon data on `requestAnimationFrame`, which M1 forbids in general. Bounded exception, enforced by tooling:

- **Scope:** icon morphs only — the seal glyph (risk → check / x / clock / alert) and the details chevron. Everything else stays CSS/WAAPI on transform/opacity/clip-path.
- **≤ 400 ms:** `bun run tokens:check` simulates morphicons' integrator and settle criterion (including its first zero-dt frame) and fails above 400 ms — it rejected this direction's first, critically damped 0.3 s spring (484 ms). Measured in WebKit: ≈ 368 ms.
- **Spring from tokens:** `iconSpring()` reads `--morph-stiffness` / `--morph-damping`; `bun run lint` rejects numeric springs, presets and any `morphTo()` without `iconSpring()`.
- **Reduced motion follows the OS:** `reducedMotion: "user"`.

## 7. Components

Primitives from `system/components.css`, skinned by tokens and `components.css`: centred italic masthead, ruled card header, seal glyph, kickers, outlined secondary buttons, italic ledger receipts, italic impact line.

## 8. Verification (this direction)

- Contrast (`bun run contrast`, 44 pairs per scheme incl. the conversation screen): worst text 5.04:1 light / 4.66:1 dark; worst non-text 5.23:1 / 6.27:1.
- Baselines: `screens/approval-card/baseline/editorial/` (8 states × light/dark), `screens/conversation/baseline/editorial/` (4 states × light/dark).

## 9. Do / don't

- Do draw structure with rules and whitespace; keep shadows for the window only.
- Do use the serif for names and verdicts, the sans for everything you operate.
- Don't add colour beyond ink blue and the semantic hues; no tinted fills on kickers.
- Don't track lowercase text; tracking is for caps and small caps.
