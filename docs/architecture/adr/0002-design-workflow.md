# ADR 0002 — Design workflow, tooling, and UI component sources

- **Status:** Accepted — signed off by the owner 2026-12-09 (component library: HeroUI; palette: warm-coral; radius: balanced)
- **Date:** 2026-12-09
- **Deciders:** the owner (sign-off), Claude (lead)
- **Serves:** vision P8, P9, D-012; ADR 0001 (stack, motion conventions M1–M5)
- **Evidence:** `docs/research/README.md`; design pilots under `design/`

## 1. Context

D-012 requires a design artifact for every UI screen and interaction before it is built. Agents write the code and humans do not review it (P8), so the design artifact is the owner's main review surface. P9 asks for Apple-level fluidity with talktalk's own visual character (not native macOS look). ADR 0001 fixes the UI stack (Tauri 2 + React 19 + Tailwind v4; component library amended to HeroUI v3 by this ADR) and limits motion to compositor CSS/WAAPI.

## 2. Decision

### 2.1 The design artifact is files in the repo; Open Design is the workbench

- `design/` in this repository is the single source of truth. It is registered in Open Design as the project "talktalk design" (in place, not copied).
- Artifacts are plain HTML/CSS/JS prototypes plus Markdown specs, so they diff, lint, and screenshot-test in CI.
- Pencil is not used (no motion model; format unclear). Figma is a fallback only for complex motion choreography; a Figma file is never the source of truth.

Layout:

```
design/
  system/        tokens.css (canonical), motion.json (canonical), derived tailwind-v4.css + motion.ts, components fixture
  directions/    candidate visual directions (same token names)
  screens/<id>/  index.html (every state via ?state=), spec.md, baseline/<direction>/<state>-<scheme>.png
  vendor/        pinned third-party runtime files for prototypes (e.g. morphicons)
  references/    third-party screenshots used for comparison only
```

### 2.2 Gates

- G1. A UI-bearing OpenSpec change MUST cite the approved screen(s) under `design/screens/` (with the approving commit) alongside the vision sections it serves. No `apply` before the design is approved by the owner.
- G2. Product code imports tokens only from `design/system/` outputs. No raw colors, durations, or easing outside token files (enforced by `design` lint; to be extended to product code).
- G3. Every screen state has light and dark baselines. After build, the product component in the same state is compared against the baseline (Playwright WebKit), plus S2-style frame timing for motion.
- G4. Color pairs meet WCAG AA (enforced by the `contrast` check).
- G5. State coverage (owner decision 2026-12-09). Every state is rendered only by `StatusIndicator` / `RiskChip` from the registry `design/system/status.json`, so the same thing in the same state looks and behaves the same everywhere. Enforced by `status:check` (registry valid, canonical glyphs, transitions, and later equality with the core's protocol enum), the `status-tone` / `status-primitive` / `status-literal` lint rules, and light/dark/reduced-motion baselines of the state catalogue. Each screen's G1 review uses `design/system/screen-checklist.md`. Rules: `design/system/states.md`.

### 2.3 Motion tokens

- Springs are specified as `{duration, bounce}` and compiled to CSS `linear()` easing, which maps to SwiftUI-style and Figma springs if ever needed.
- Icon morphs via morphicons follow ADR 0001 M1-E1 (owner-approved 2026-12-09): icon elements only, ≤ 400 ms settle, spring parameters from motion tokens, reduced motion respected. Enforced by `tokens:check` and `lint`.

### 2.4 UI component library and sources (owner decision 2026-12-09)

The owner compared the custom components, Ant Design 6 + Ant Design X, and HeroUI v3 on the same conversation screen (`design/prototypes/`) and chose **HeroUI**: the cleanest, most comfortable look; Tailwind v4 with no runtime CSS-in-JS; CSS animations; React Aria accessibility.

| Layer | Source | How |
|---|---|---|
| Base components | HeroUI v3 (`@heroui/react`, pinned) | Direct dependency; themed through our tokens |
| AI-specific structure | shadcn/ui AI primitives and AI Elements patterns (Message, Trace, Prompt Input, Confirmation, Queue), assistant-ui (approval, permission, plan, subagents), coss ui chat (typing, unread divider, jump to latest) | Interaction and structure references, rebuilt on HeroUI components; no code dependency on their runtimes |
| Quality reference only | Kokonut UI, Ant Design X (RICH paradigm), Lobe UI | No dependency |
| Icons | morphicons + Lucide icon data | Pinned; see 2.3 |

Ant Design was rejected as a dependency: second design system, ~232 kB of runtime-injected CSS (70 style tags), 1.7 MB single JS chunk, and trace/list toggles not keyboard-operable in the prototype.

### 2.5 Design artifacts going forward

- New screens are prototyped with the product component library, in `design/prototypes/heroui/` (Vite + React + HeroUI), reading shared content fixtures. This keeps design and implementation on the same components.
- The plain-HTML screens and the `precise` / `editorial` / `tactile` / `blend` directions under `design/` are an exploration archive; their tokens and motion work inform the HeroUI theme.

### 2.6 Visual direction and palette (owner decision 2026-12-09)

Product theme: **`warm-coral`** — warm-ink neutrals (warm off-white / warm charcoal) with a soft coral primary, chosen after comparing 17 HeroUI themes (`design/prototypes/heroui/board.html`).

| Role | Light | Dark |
|---|---|---|
| Primary fill / label | `#e7816b` / `#2b0e07` | `#f3947c` / `#2b0e07` |
| Tinted text (links, selected) | `#a0412e` | `#fba48b` |
| Owner bubble | `#ebe5da` | `#34302a` |
| Focus ring | neutral ink `#2a251e` | `#e3ddd2` |

- Risk tiers are moved away from the primary: external = olive-mustard, irreversible and credential = wine-magenta (credential also carries a key glyph), outside scope = neutral; "danger" is wine, never coral. Success is leaf green.
- One accent per view: secondary actions use HeroUI's neutral `tertiary` style; while an approval is pending, its "Allow once" is the only accent.
- Source of truth: `design/prototypes/heroui/src/palettes.ts` (`PRODUCT_PALETTE`). `bun run themes` derives `design/system/theme.css` (product theme only) and the comparison `themes.css`; `themes:check` fails on drift.
- Gate (G2): WCAG AA text and non-text contrast in both schemes, and ΔE separation (primary vs each risk tier ≥ 0.12; tiers apart ≥ 0.12), via `tests/contrast.spec.ts`. warm-coral: worst text 5.51 / 5.44, worst non-text 5.97 / 7.34, min ΔE primary vs tiers 0.142.

### 2.7 Shape: radius scale `balanced` (owner decision 2026-12-09)

HeroUI's default shape (pill buttons, 24 px cards) read as too round; square corners read as harsh. The product uses the **`balanced`** scale, chosen from four (`heroui`, `gentle`, `balanced`, `crisp`; captures in `design/prototypes/heroui/baseline/radius/`).

| Element | Radius |
|---|---|
| Buttons (including icon-only send/stop), inputs, text areas | 8 px |
| Chips (risk tiers, attachments) | 6 px |
| Cards, popovers, owner bubble | 12 px |
| Avatars | circle |

- One base value drives the scale: `--radius: 4px`; controls 2x, chips 1.5x, cards and popovers 3x (HeroUI's own derivation for the rest). Nested shapes stay concentric: containers are rounder than the controls inside them.
- The owner bubble has four equal corners; a single sharper "tail" corner read as a rendering fault.
- Source: `design/prototypes/heroui/src/index.css` (radius scales) and `src/radius.ts` (`PRODUCT_RADIUS`).

### 2.8 Typography, copy, and states (owner decisions 2026-12-09)

- Typography: `design/system/typography.md` — system stack with `-apple-system` first (Chinese renders in the system PingFang with SF metrics), zero tracking on Chinese, one 15/26 message size, 13/20 controls, 12 px floor, weights 400/500/600, measured against WebKit 27.2.
- Copy: `design/system/voice.md` — Chinese-only UI (vision D-016), mixed-script spacing rules, one classical line per module empty state; poems and the slogan are hint-level text.
- States: `design/system/states.md` — data and interaction states every screen defines, feedback channels (inline by default, no toasts except undo, notifications only when the owner is needed), wait thresholds, formats, the status vocabulary, and the eight owner decisions; enforced by G5.

## 3. Consequences

- Positive: designs are reviewable, testable, and tool-independent; one token source feeds design and code; component sources are permissive and match the stack.
- Negative: copied components drift from upstream and must be re-synced by hand; removing Motion from copied components loses interruptible springs (accepted in ADR 0001); Open Design churns quickly (mitigated by files being the source of truth).
- Open risks: Message Scroller's own turn anchoring vs M4 (virtualizer owns anchoring) — needs a spike before the transcript is built; shadcn AI primitives are new (0.3.x) and may change.
