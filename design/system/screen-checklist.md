# 躬行 — screen checklist (G1)

Fill this in for every screen's design artifact before it is signed off. Every row is answered or marked
`n/a — <reason>`. Rules live in [`states.md`](states.md) (states and feedback), [`voice.md`](voice.md) (copy),
[`typography.md`](typography.md) (type), `motion.json` (motion). States are the registry's (`status.json`, catalogue:
`prototypes/heroui/states.html`); a screen never invents a colour, glyph, word or motion for a state.

Screen: `<name>` · spec: `screens/<name>/spec.md` · prototype: `<path>` · reviewer: `<name>` · date: `<YYYY-MM-DD>`

## 1. Data states (states.md §1)

Draw each, or `n/a — <reason>`.

| State | Drawn as / where | Notes |
|---|---|---|
| first-use | module poem (voice.md §2) + ≤ 1 primary action | |
| empty | same poem; action only if useful | |
| no-results | search poem + 清除筛选 | |
| loading | thresholds §4 (nothing < 1 s; spinner or skeleton 1–10 s) | |
| streaming | caret + `aria-busy`; never a skeleton or spinner over content | |
| partial | loaded parts render; inline error where it failed; untrusted counts hidden; never an empty state for owner content | |
| ready | no indicator | |
| stale | content stays; `更新于 hh:mm`; fresh-state actions inactive with the reason | |
| error | cause + next step, 1–2 sentences; no invented cause, no apology | |
| offline | persistent banner until resolved (`core.disconnected`, `bot.model_unavailable`) | |
| permission-denied | what is needed + button to the System Settings pane | |
| unknown | own glyph and word; owner actions only, no automatic retry | |

## 2. Entities and placements (states.md §6)

List every entity on the screen by `StatusKey` and the placement it uses. Each must appear in the registry's
`where` for that state; a new state or placement goes into `status.json` first (`bun run status:check`).

| Entity / element | StatusKeys shown | Placement (`dot` · `icon` · `label` · `row`) | `where` (R H W I B) | Aggregates children? (highest priority wins) |
|---|---|---|---|---|
| | | | | |

- [ ] Rendered only through `StatusIndicator` / `RiskChip` / `CountBadge` / `StatusCapsule`; `bun run lint` clean (`status-tone`, `status-primitive`, `status-literal`).
- [ ] `since` passed where elapsed time, the 15 s sending label or the 1 s banner delay matter; `reason` passed for states that carry one.
- [ ] Lifecycle and outcome are separate in the data; the screen shows the one derived state.

## 3. Interaction states per control (states.md §2)

| Control | hover | focus-visible (neutral ink ring ≥ 3:1) | pressed (.97 → 1) | selected (tile + bar, not colour alone) | disabled / inactive-but-focusable (+ reason) | busy (label kept + spinner, siblings disabled) | terminal (`inert`, readable) |
|---|---|---|---|---|---|---|---|
| | | | | | | | |

- [ ] Nothing reachable only by hover; keyboard parity for every action.

## 4. Feedback per event (states.md §3)

| Event | Channel (inline · badge · banner · undo snackbar · alert) | macOS notification? (`notify` in the registry; window unfocused or item not visible) | Copy |
|---|---|---|---|
| | | | |

- [ ] No toasts except the undo snackbar (8 s, paused on hover/focus, ⌘Z).
- [ ] Banners only for system degradation, one per pane, errors carry an action.
- [ ] Badges only for unread and needs-you counts, `99+` cap, cleared on read.

## 5. Destructive actions

| Action | Reversible? | Undo (snackbar + ⌘Z) or confirm (restates the object, verb button, Cancel default and leading) |
|---|---|---|
| | | |

- [ ] Agent approvals follow the approval-card spec, not a confirmation dialog.

## 6. Waits (states.md §4)

| Wait | Expected duration | Indicator (none < 1 s · spinner · skeleton · determinate `第 n/m 步` · spinner + elapsed) | Cancel / stop path | Becomes background + notify? |
|---|---|---|---|---|
| | | | | |

- [ ] One spinner per region; never spinner → bar; no bare 加载中 — the work is named.
- [ ] Long tasks: rotation only while visible and < 60 s, then upright + elapsed (StatusIndicator does this from `since`).

## 7. Formats and overflow (states.md §5)

| Field | Format (time · duration · count · size) | Truncation (trailing · middle for paths, full value in tooltip + `aria-label`) | Longest real case drawn |
|---|---|---|---|
| | | | |

- [ ] Status words and times never truncate.
- [ ] Relative and absolute times are not mixed on one screen.

## 8. Motion (motion.json, ADR 0001 M1–M5, states.md §6.4)

| Change | Motion (token) | Reduced motion |
|---|---|---|
| | | |

- [ ] Only tokens (`bun run lint` clean); icon morphs only via morphicons + `iconSpring()`, ≤ 400 ms.
- [ ] Reduced motion: no travel, scale, clip or rotation; spinners breathe; morphs jump.

## 9. Copy (voice.md)

- [ ] Module poem chosen for each empty state (voice.md §2 table), quoted exactly with attribution, hint level.
- [ ] State words come from the registry (`status.json` labels, reasons, risk words); no state word written in the screen.
- [ ] Mixed Chinese/Latin spacing, full-width punctuation, `“”` quotes, official casing.
- [ ] No internal terms (lane, outbox, generation, receipt) in UI copy.

## 10. Evidence

| Check | Command / artifact | Result |
|---|---|---|
| Baselines, light | `baseline/<state>-light.png` | |
| Baselines, dark | `baseline/<state>-dark.png` | |
| Contrast (text ≥ 4.5:1, glyphs and focus ≥ 3:1, both schemes) | `bunx playwright test -c prototypes/heroui/playwright.config.ts contrast -g warm-coral` | |
| Status registry | `bun run status:check` | |
| Lint | `bun run lint` | |
| State catalogue still covers every key the screen uses | `baseline/states/catalogue-{light,dark}.png` | |
