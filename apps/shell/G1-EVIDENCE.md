# 躬行 — Shell Frame G1 Evidence (`shell-foundation`)

Screen: `shell-frame` · change: `openspec/changes/shell-foundation` · product code: `apps/shell/src/app/` · date: `2026-12-10`

Every row of `design/system/screen-checklist.md` is answered below as drawn or `n/a — <reason>`.

## 1. Data states (`states.md §1`)

| State             | Drawn as / where                                                                                                                                                                                                                                                                                              | Notes                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| first-use         | Drawn in `EmptyPoem` (`apps/shell/src/app/EmptyPoem.tsx`, baseline `apps/shell/test/baseline/frame-empty-{light,dark,reduced-light}.png`): slogan `说一声，去干活`, poem `未成一篑，止，吾止也；虽覆一篑，进，吾往也。`, attribution `——《论语·子罕》`, hint level, 0 primary actions (no module registered). | Verified by `apps/shell/test/frame.spec.ts` and `apps/shell/test/copy.test.ts`.                  |
| empty             | Drawn as the same `EmptyPoem` when `ModuleRegistry` has zero registered modules.                                                                                                                                                                                                                              | No fabricated placeholder action.                                                                |
| no-results        | `n/a — shell frame has no search or filter controls; owned by future module screens (C10–C14).`                                                                                                                                                                                                               |                                                                                                  |
| loading           | Drawn via `<StatusIndicator>` timing rules (`apps/shell/src/status/model.ts`) and 1 s delay on `core.reconnecting` banner (`apps/shell/src/transport/connection.ts`).                                                                                                                                         | `< 1 s` stays quiet (`connection.spec.ts`).                                                      |
| streaming         | `n/a — shell frame owns no conversation or stream output; owned by conversation screens.`                                                                                                                                                                                                                     |                                                                                                  |
| partial           | Drawn via `AppFrame` (`trailing` title capsule hidden while `stale === true` so untrusted counts never render; existing module rows stay visible and never fall back to an empty state).                                                                                                                      | Verified by `apps/shell/test/connection.spec.ts`.                                                |
| ready             | Drawn with no banner, no stale stamp, and active `StatusCapsule` when supplied (`frame-one-module-{light,dark,reduced-light}.png`).                                                                                                                                                                           | Verified by `apps/shell/test/frame.spec.ts` and `connection.spec.ts`.                            |
| stale             | Drawn via `BannerHost` (`更新于 hh:mm` stamp from `asOf`) + `StaleActionButton` (`aria-disabled="true"`, focusable, tooltip + `aria-label` carrying the `core.disconnected` reason; `frame-disconnected-{light,dark,reduced-light}.png`).                                                                     | Verified by `apps/shell/test/app/banner-stale.test.ts` (INV-SHELL-004) and `connection.spec.ts`. |
| error             | Drawn via `BannerHost` with `role="alert"` for `kind: "error"` states and `core.disconnected` reason (`version_mismatch` etc.) from `status.json`; concise Chinese copy for all 23 C0 error codes in `apps/shell/src/transport/errors.ts`.                                                                    | Verified by `apps/shell/test/app/banner-stale.test.ts` and `apps/shell/test/copy.test.ts`.       |
| offline           | Drawn via persistent `BannerHost` showing `core.reconnecting` (after 1 s) and `core.disconnected` (`核心未运行` + `启动` button when `canStart`; `frame-disconnected-{light,dark,reduced-light}.png`).                                                                                                        | Verified by `apps/shell/test/connection.spec.ts`.                                                |
| permission-denied | `n/a — shell frame does not request macOS TCC permissions; notification/filesystem permission prompts belong to C10/C15.`                                                                                                                                                                                     |                                                                                                  |
| unknown           | Drawn in `StatusIndicator` / `StateCatalogue` (`task.unknown`, `core.disconnected`, `source.unknown` etc.) with registry `unknown` kind glyph and copy; no automatic retry on unknown outcomes.                                                                                                               | Verified by `apps/shell/test/catalogue-coverage.test.ts` (INV-SHELL-005).                        |

## 2. Entities and placements (`states.md §6`)

| Entity / element                                     | StatusKeys shown                                                                                            | Placement (`dot` · `icon` · `label` · `row`)                        | `where` (`R H W I B`) | Aggregates children?                                                                                                 |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `BannerHost` (pane degradation slot)                 | `core.reconnecting`, `core.disconnected` (plus any pane-scoped degradation such as `bot.model_unavailable`) | `row`                                                               | `B`                   | Yes — one banner per pane; highest priority `kind` wins, `core.*` wins ties (`selectTopBanner`).                     |
| `AppFrame` title bar trailing slot (`StatusCapsule`) | Aggregated module statuses (e.g. `task.*`) when fresh; hidden when stale                                    | `icon` + registry counter                                           | `H`                   | Yes — `aggregate()` picks lowest `KINDS[kind].priority`.                                                             |
| `StateCatalogue` (`/states`, dev/test only)          | All 55 `StatusKey` entries in `design/system/status.json`                                                   | `dot`, `icon`, `label`, `row` (every placement allowed by registry) | `R H W I B`           | Shows `KindLegend` and `RiskChip` tiers; verified equal to `status.json` and `@talktalk/protocol` (`INV-SHELL-005`). |

- [x] Rendered only through `StatusIndicator` / `RiskChip` / `CountBadge` / `StatusCapsule`; `bun --cwd=design run lint` clean (`status-tone`, `status-primitive`, `status-literal`).
- [x] `since` passed where elapsed time, the 15 s sending label, or the 1 s banner delay matter; `reason` passed for states that carry one.
- [x] Lifecycle and outcome are separate in the data; the screen shows the one derived state.

## 3. Interaction states per control (`states.md §2`)

| Control                                        | hover                                     | focus-visible (neutral ink ring ≥ 3:1)              | pressed (`.97 → 1`)             | selected (tile + bar, not colour alone)                                       | disabled / inactive-but-focusable (+ reason)                                                 | busy (label kept + spinner, siblings disabled)                                | terminal (`inert`, readable)                |
| ---------------------------------------------- | ----------------------------------------- | --------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------- |
| Rail tile (`AppFrame` `.shell-rail__tile`)     | Surface hover fill (`--surface-tertiary`) | 2 px `--focus` ring ≥ 3:1 (`contrast.spec.ts`)      | HeroUI / CSS active scale token | Surface tile fill + 2 px leading ink bar (`::before`) + `aria-current="page"` | `n/a — registered modules are always navigable`                                              | `n/a — switching panes is synchronous`                                        | `n/a — navigation tiles are never terminal` |
| Banner action button (`启动` in `BannerHost`)  | HeroUI `secondary` button hover           | 2 px `--focus` ring ≥ 3:1                           | HeroUI button pressed           | `n/a — action button`                                                         | `n/a — hidden when `!canStart`(e.g.`version_mismatch`)`                                      | `StartActionController` sets `busy: true` while `core_kickstart` is in flight | `n/a — banner disappears on recovery`       |
| Stale fresh-state action (`StaleActionButton`) | Suppressed when stale                     | Focusable (`tabIndex={0}`) with 2 px `--focus` ring | Suppressed when stale           | `n/a — action button`                                                         | `aria-disabled="true"` + tooltip & `aria-label` naming `core.disconnected` (`INV-SHELL-004`) | `n/a — busy state owned by command control in C10–C14`                        | `n/a — action control`                      |

- [x] Nothing reachable only by hover; keyboard parity for every action.

## 4. Feedback per event (`states.md §3`)

| Event                           | Channel                                             | macOS notification? | Copy                                                            |
| ------------------------------- | --------------------------------------------------- | ------------------- | --------------------------------------------------------------- |
| Connection drop (< 1 s)         | Silent (content stays, actions stale)               | No                  | None                                                            |
| Connection reconnecting (≥ 1 s) | `BannerHost` (`B`, `<output>`)                      | No                  | Registry `core.reconnecting` + `更新于 hh:mm`                   |
| Core disconnected               | `BannerHost` (`B`, `<output>`) + polite live region | No                  | Registry `core.disconnected` + reason + `更新于 hh:mm` + `启动` |
| Error-kind pane degradation     | `BannerHost` (`B`, `role="alert"`)                  | No                  | Registry label + reason                                         |
| Connection recovered            | Banner & stale stamp cleared inline                 | No                  | None (no toast)                                                 |

- [x] No toasts exist (`apps/shell/test/connection.spec.ts` asserts zero toast elements).
- [x] Banners only for system degradation, one per pane (`selectTopBanner`), errors/disconnected carry action when actionable.
- [x] Badges only for unread and needs-you counts, `99+` cap (`CountBadge` / `badgeCount`).

## 5. Destructive actions

| Action                                                                             | Reversible? | Undo or confirm |
| ---------------------------------------------------------------------------------- | ----------- | --------------- |
| `n/a — shell foundation defines no destructive actions; owned by C10–C14 screens.` | `n/a`       | `n/a`           |

- [x] Agent approvals follow the approval-card spec (C10), not a confirmation dialog.

## 6. Waits (`states.md §4`)

| Wait                                          | Expected duration          | Indicator                                                                       | Cancel / stop path       | Becomes background + notify?                 |
| --------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------- | ------------------------ | -------------------------------------------- |
| Core reconnect                                | < 1 s to 5 s backoff       | None < 1 s; `core.reconnecting` banner ≥ 1 s                                    | `启动` once disconnected | No                                           |
| Sending approval/question (`StatusIndicator`) | < 15 s normal, ≥ 15 s slow | Switches to registry slow label at 15 s (`status.test.ts`)                      | Owned by caller screen   | No                                           |
| Long running task (`StatusIndicator`)         | > 60 s                     | Rotates while visible < 60 s, then upright + `formatElapsed` (`status.test.ts`) | Owned by caller screen   | Registry `notify` on terminal/waiting states |

- [x] One spinner per region; never spinner → bar; no bare `加载中`.
- [x] Long tasks freeze rotation at 60 s and switch to elapsed text (`StatusIndicator` from `since`).

## 7. Formats and overflow (`states.md §5`)

| Field                                      | Format                                                     | Truncation                                                         | Longest real case drawn                                                 |
| ------------------------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Stale clock (`BannerHost`)                 | `更新于 hh:mm` (`formatStaleClock`)                        | Never truncates (`whitespace-nowrap`, `flex-none`, `tabular-nums`) | `更新于 14:02` (`frame-disconnected-*.png`)                             |
| Durations / elapsed / counts (`format.ts`) | `0.8 秒` / `3 分 12 秒` / `1 小时 1 分` / `1.2 万` / `99+` | Never truncates (`tabular-nums`)                                   | Covered in `apps/shell/test/status/status.test.ts` and `StateCatalogue` |
| Title bar heading (`AppFrame`)             | Plain Chinese module label                                 | Trailing `truncate` (`min-w-0`), never overlaps trailing slot      | Tested at 720×520 and 1280×900 in `frame.spec.ts`                       |

- [x] Status words and times never truncate (`frame.spec.ts` asserts `scrollWidth <= clientWidth`).
- [x] Relative and absolute times are not mixed on one screen.

## 8. Motion (`motion.json`, ADR 0001 M1–M5, `states.md §6.4`)

| Change                    | Motion (token)                                                          | Reduced motion                                     |
| ------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------- |
| Empty poem reveal         | `--motion-enter`, `--ease-out`, `--motion-travel` (4 px)                | `--motion-travel: 0`, opacity-only / instant       |
| Active status spinner     | CSS `@keyframes status-spin` (`--motion-spin`)                          | `status-breathe` (opacity only, `transform: none`) |
| Icon / status glyph morph | `morphicons` + `iconSpring()` (≤ 400 ms) inside `apps/shell/src/icons/` | Single `<path d>` write jump (`motion.spec.ts`)    |

- [x] Only tokens (`bun --cwd=design run lint` clean, `talktalk/no-js-animation` clean); icon morphs only via `morphicons` + `iconSpring()`, ≤ 400 ms.
- [x] Reduced motion verified in WebKit (`apps/shell/test/motion.spec.ts`).

## 9. Copy (`voice.md`)

- [x] First-launch poem (`未成一篑，止，吾止也；虽覆一篑，进，吾往也。`, `——《论语·子罕》`) quoted verbatim from `voice.md §2`.
- [x] State words come from `design/system/status.json` via `StatusIndicator` / `RiskChip`; zero state literals in components.
- [x] Mixed Chinese/Latin spacing, full-width punctuation, `“”` quotes, official casing verified by `apps/shell/test/copy.test.ts`.
- [x] No internal terms (`lane`, `outbox`, `generation`, `receipt`) in UI copy (`apps/shell/test/copy.test.ts`).

## 10. Evidence

| Check                                                       | Command / artifact                                                                                       | Result                                                                    |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Baselines, light                                            | `apps/shell/test/baseline/{catalogue,frame-empty,frame-one-module,frame-disconnected}-light.png`         | Pass (`baseline.spec.ts`, 12/12)                                          |
| Baselines, dark                                             | `apps/shell/test/baseline/{catalogue,frame-empty,frame-one-module,frame-disconnected}-dark.png`          | Pass (`baseline.spec.ts`, 12/12)                                          |
| Baselines, reduced motion                                   | `apps/shell/test/baseline/{catalogue,frame-empty,frame-one-module,frame-disconnected}-reduced-light.png` | Pass (`baseline.spec.ts`, 12/12)                                          |
| Design-baseline diff gallery                                | `apps/shell/test-results/diff-gallery/index.html` vs `design/prototypes/heroui/baseline/states/`         | Generated & attached (22.0–22.2% delta due to post-baseline C0 additions) |
| Contrast (text ≥ 4.5:1, glyphs & focus ≥ 3:1, light + dark) | `bunx playwright test -c apps/shell/playwright.config.ts contrast`                                       | Pass (2/2, both schemes)                                                  |
| Status registry & parity                                    | `bun --cwd=design run status:check` + `bun test apps/shell/test/catalogue-coverage.test.ts`              | Pass (`INV-SHELL-005`)                                                    |
| Lint (oxlint + design tokens/status/icons)                  | `bun run lint && bun --cwd=design run lint`                                                              | Pass (0 errors, 0 warnings)                                               |
| State catalogue coverage                                    | `apps/shell/test/baseline/catalogue-{light,dark,reduced-light}.png`                                      | Covers all 55 states & 5 risks                                            |
