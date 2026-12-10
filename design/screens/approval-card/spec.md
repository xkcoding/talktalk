# Approval card — spec (pilot P2, direction variants)

Serves vision U1, U2, P1, P3, P5, P9; security S5. Prototype: `index.html?direction=<id>&state=<name>` (`precise` default, `editorial`, `tactile`, `blend`, blend palette variants `blend-<palette>` — list in `../directions.js`; see `directions/<id>/DESIGN.md`); dev controls: `&controls=1` (direction, blend palette, state, theme, motion); keep the agent silent to review slow/failed delivery: `&ack=never`.

Structure, states, keyboard and accessibility below are shared by every direction; each direction changes tokens and a thin `components.css` layer only.

## Purpose

An agent in a lane asks for permission. The request appears **inline in the conversation timeline** (never a modal), reaches the owner once, and resolves into a quiet receipt that stays in context.

## Anatomy (top → bottom)

0. **Window title bar** — real macOS traffic lights on a custom surface: wordmark and lane status (the lane waiting on the owner shows the request's tier colour). The timeline starts below the title bar, so transcript content is clipped at its separator and never runs under the title.
1. **Header** — status glyph (highest-tier risk icon, tinted by tier; morphs into the outcome) · agent › lane · tier word · time.
2. **Action** — exact command (`$ git push origin change/add-approval-relay`) or file change (path + `+3 −1`), then one factual impact line (`3 commits → github.com/xkcoding/talktalk`).
3. **Actions** — Allow Once · Allow for Task · Deny · details chevron. Positions never change between variants.
4. **Details** (expanded, below the actions so buttons never move) — every reason as chip + one line, the evidence (commits / files / diff), optional note for the agent.

## Risk tiers

| Reason | Tier | Chip | Card behaviour |
|---|---|---|---|
| Outside scope | 1 | neutral, `square-dashed` glyph | Allow Once is primary (accent) |
| External | 2 | orange/amber, `arrow-up-right` glyph | Allow Once is primary (accent) |
| Irreversible | 3 | red, `trash-2` glyph | **No Allow for Task**; Allow Once is destructive (red label, no accent fill) so nothing nudges toward allowing |
| Credential | 3 | red, `key-round` glyph | same as Irreversible |

The header shows the highest tier as glyph + one word; details list all reasons as chips. Colour is never the only signal. Each direction adds one more visual cue: precise — a 1 px tier signal line on the card's top edge; editorial — a ruled seal and small-caps kicker; tactile — a tinted squircle and tier pill; blend — tactile's squircle and pill with a mono lowercase tier word.

## Icons and morphs

Icons are Lucide icon data (`vendor/icons.js`). Two kinds of slot are persistent morphicons instances — the same `<svg>` survives re-renders and morphs to the next icon:

| Slot | From → to |
|---|---|
| Status glyph (card, peek, receipt) | risk icon → `check` (approved) · `x` (denied) · `clock` (expired) · `triangle-alert` (failed); back to the risk icon on retry |
| Details chevron | `chevron-down` ↔ `chevron-up` (morphicons resolves it as a rotation) |

> Superseded by states.md §6.1–6.2 (decision 6): outcome glyphs are `circle-check` (allowed once) · `shield-check` (allowed for task) · `circle-slash` (denied) · `clock` (expired) · `replace` (superseded) · `triangle-exclamation-point` (delivery failed; `triangle-alert` is a Lucide alias), from `status.json` `approval.*`.

Morph spring = `--morph-stiffness` / `--morph-damping` (per direction), settle ≤ 400 ms (checked by `tokens:check`, measured 330–370 ms in WebKit). Templates live in `approval-card.view.js` so the conversation screen renders the same component. Reduced motion follows the OS: the icon jumps. Proposed ADR 0001 M1 exception — see `directions/<id>/DESIGN.md` §6.

## States

| `?state=` | What the owner sees | Interactive |
|---|---|---|
| `pending` | Collapsed card, keyboard hints visible on the active card | yes |
| `pending-expanded` | Details open: reasons, evidence, note field | yes |
| `approving` | Chosen button keeps its label and shows a spinner; other controls disabled; `aria-busy`. After 15 s: "Waiting for Codex to confirm…". After 60 s: → `failed` (spinner stops) | no |
| `approved` | Card collapses into a one-line receipt: glyph ✓ · Allowed once · command · agent · time | receipt focusable |
| `denied` | Receipt: glyph × · Denied · command · agent · time, plus the note in quotes if given | receipt focusable |
| `expired` | Card stays where it was, flattened (ring only) and dimmed, `inert`; glyph → clock, tier word neutral; footer: Expired · Codex stopped waiting at 14:32 | no |
| `queued` | Three pending requests: the active one full, the others stacked beneath as one-line peeks (agent, lane, action, chip) | yes |
| `failed` *(added for state coverage)* | Glyph → alert (danger); error line "Allow Once not delivered — approval-relay lane disconnected." + Retry. Never retried automatically (P5) | yes |

> Superseded by states.md §6.2 (decision 7): `denied` is neutral (`ended`, muted `circle-slash`), not an error; `failed` is `approval.delivery_failed` (未送达); the 60 s spinner stop is replaced by states.md §4 and the failure timer lives in the core (§6.3).

Not applicable: **empty** (no card exists without a request) and **loading** (the request arrives complete; the in-flight state is `approving`).

## Transitions

| From → to | Trigger | Motion |
|---|---|---|
| (none) → pending | request arrives | Enter: opacity 0→1 `--ease-out` · `--motion-enter`; translateY 12 px→0 and scale 0.98→1 `--spring-enter`. Items above slide (FLIP) `--spring-default` |
| any state change of an item | — | Status glyph morphs (morphicons, `--morph-*`, ≤ 400 ms) while the card motion below runs |
| pending ↔ pending-expanded | chevron, Space, Esc | Chevron morphs down ↔ up; FLIP + measured clip: card translates and its `clip-path` bottom inset animates from the old to the new height `--spring-default`; old-state ghost fades `--ease-in` · `--motion-base`. No `height` animation; streaming text is never reflowed per frame |
| pending → approving | Allow Once / for Task | Ghost crossfade `--ease-in` · `--motion-base`; button press scale 0.97→1 `--spring-snappy` |
| approving → approved | agent acknowledges | Collapse into receipt: card ghost translates to the receipt position and clips to receipt height `--spring-default` while fading `--motion-base`; receipt revealed beneath |
| pending → denied | Deny, ⌘⌫, ↩ in note | Same as collapse into receipt |
| approving → failed | no ack in 60 s | Ghost crossfade; error line appears |
| pending → expired | agent stops waiting | Ghost crossfade to the inert card |
| queue advance | active card resolves | Receipt settles above the queue; next peek morphs into the full card (ghost + clip) `--spring-default`; remaining peeks slide up `--spring-default` |
| switch active (queue) | click a peek, ↑/↓ | Peek ↔ card morph, `--spring-default` |

## Motion table

Values below are the system baseline; each direction retunes them in its `motion.json` (tables in `directions/<id>/DESIGN.md` §6). Token names and uses are identical.

| Token | Spring (duration, bounce) or curve | Run time | Used for |
|---|---|---|---|
| `--spring-default` | 0.45 s, 0 | 476 ms | expand/collapse, collapse into receipt, queue advance, sibling slide |
| `--spring-enter` | 0.40 s, 0.10 | 327 ms | card arrival |
| `--spring-snappy` | 0.30 s, 0.15 | 214 ms | button press release, chevron rotation |
| `--ease-out` + `--motion-enter` | cubic-bezier(0.16, 1, 0.3, 1) | 250 ms | arrival opacity |
| `--ease-in` + `--motion-base` | cubic-bezier(0.4, 0, 1, 1) | 200 ms | old-state ghost fade |
| `--ease-standard` + `--motion-fast` | cubic-bezier(0.2, 0, 0, 1) | 150 ms | colour/opacity state confirmation; every spring under reduced motion |
| `--ease-linear` + `--motion-spin` | cubic-bezier(0, 0, 1, 1) | 900 ms/rev | spinner (stops at 60 s) |
| `--morph-stiffness` / `--morph-damping` | 0.30 s, 0.10 (k 438.6, c 37.7) | settles 384 ms | icon morphs (morphicons) |

## Keyboard — proposals for the owner to confirm

| Key | Action | Notes |
|---|---|---|
| ⌘↩ | Allow Once (Retry when failed) | Works window-wide on the active request |
| ⌥⌘↩ | Allow for Task | Ignored on tier 3 |
| ⌘⌫ | Deny | Ignored while typing (⌘⌫ deletes text there) |
| ↩ (in note) | Deny with note | Placeholder says so |
| Space | Toggle details | When the card or nothing is focused |
| Esc | Leave note field, then collapse details | |
| ↑ / ↓ | Move between queued requests | When focus is in the queue |
| Tab | Card → its buttons → peeks | Native order, no positive tabindex |

Hints (⌘↩, ⌥⌘↩, ⌘⌫) render inside the buttons of the active card only.

## Accessibility

- Card is an `article` labelled by "agent › lane", described by risk chip + action. Native `button`s throughout; details toggle has `aria-expanded`/`aria-controls`.
- One polite live region (exists before use) announces: sending, waiting, allowed, denied, not delivered. Failure line is `role="alert"`.
- After a decision, focus moves to the next active card, else to the receipt — never lost to `body`.
- Expired card is `inert` and leaves the tab order. Disabled controls are real `disabled`.
- Contrast: all text ≥ 4.5:1 and focus ring / glyphs ≥ 3:1 in both schemes of every direction — gated by `bun run contrast` (44 token pairs incl. the conversation screen, translucent layers composited in WebKit). Keyboard hints on destructive buttons stay neutral because a faded red hint cannot reach 4.5:1. Targets ≥ 28 px.
- Glyphs are `aria-hidden`; the tier word carries the risk for assistive tech (`aria-describedby`).
- Diff lines carry "added/removed" for screen readers, not colour alone.

## Reduced motion

Springs become `--ease-standard` · `--motion-fast` and `--motion-travel` = 0, so: no slide, scale, clip or rotation; ghosts and new content crossfade. The spinner breathes (opacity) instead of rotating. Icon morphs jump to the new icon (morphicons `reducedMotion: "user"`; the dev toggle forces `"always"` / `"never"`). Verified in WebKit: under `reduce`, only opacity animations run and the glyph `d` changes in a single write.

## Edge cases

- Long command: wraps inside the preview (`overflow-wrap: anywhere`); peeks and receipts truncate with an ellipsis.
- Long agent or lane name: lane truncates; chip and time keep their size.
- More than three queued: peeks keep stacking (inset 8 px per depth); the queue is announced as "N approvals waiting".
- Agent leaves while the card is expanded: card goes to `expired`, details close, note is discarded (nothing was sent).

## Open questions for the owner

1. Should **Deny** also show an in-flight state (deny is applied immediately here)?
2. Should "Allow for Task" show its scope (e.g. "push to this branch only") before granting?
3. Expiry timeout per agent, and should an expired request be re-askable from the card?
4. Confirm the shortcut set above, especially ⌘⌫ for Deny.
5. ~~Pick a direction (or a blend)~~ — owner chose `blend` (2026-12-09). Still open: accept or reject the icon-morph exception to ADR 0001 M1.
