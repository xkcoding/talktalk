# Design: shell-foundation (C4)

## Context

- `apps/shell` is a skeleton (Tauri 2, React 19, Vite 8, Tailwind v4; `apps/shell/README.md`). `design/prototypes/heroui` holds the approved HeroUI prototype, the `StatusIndicator`/`RiskChip`/`CountBadge`/`StatusCapsule` implementation (`src/status/`) and the `<Icon>` (`src/icons/`) that this change moves into product code.
- The core is a LaunchAgent that outlives the shell. The shell reaches it by an owner Unix socket (ADR 0001 §4, amended 2026-12-10; overview §2.14). Lanes run in a Seatbelt sandbox that cannot read the control directory or connect to the socket (overview §2.6.2), which is what makes the socket an owner-only channel.
- Registry: `design/system/status.json` (states, kinds, placements, risks), generated `status.ts`, `icons.json` to `icons.ts`. Rules: `design/system/states.md`, `voice.md`, `typography.md`, `screen-checklist.md`.
- Proposal: see `proposal.md` for motivation, scope and open questions.

## Goals / Non-Goals

Goals: one connection model, one state renderer, one icon renderer, gates that fail on drift, and a frame that later changes extend without editing.

Non-goals: any product screen; the socket server (C5); the LaunchAgent (C6); notification posting (C10, C15); a TCP listener; dock badge; conversation.

## Interfaces consumed

| From | Interface | Used for |
|---|---|---|
| C0 `protocol` | Wire schemas (`hello`, `welcome`, `subscribe`, `snapshot`, `changed`, `command`, `result`), error code table, ids, `StatusKey` enum, transport client library | Rust host frames, TS client state, typed errors |
| C0 | Registry additions (G-1…G-12; G-17 `core.disconnected` reason `version_mismatch`) | Catalogue coverage, banner reason |
| C5 `core-transport` (later; not a build dependency) | The real owner socket | Conformance only: tests use a fake built from C0 schemas; C16 runs the real pair |
| C6 `daemon-lifecycle` (later) | A Tauri command `core_kickstart` | The 启动 action; C4 defines the TS port `CoreControl` and the default adapter that invokes it |
| `design/system/*` | `theme.css`, `tokens.css`, `motion.ts`, `status.json`/`status.ts`, `icons.json`/`icons.ts` | Styling, states, icons |

## Decisions

### D1. Bridge shape: a dumb frame relay plus a typed command surface

Tauri commands: `channel_connect`, `channel_subscribe(topics)`, `channel_command(frame)`, `channel_close`, and one Tauri `Channel` for downstream frames. The Rust host validates every frame against the C0 schema (generated JSON Schema or Rust types from the same source) before writing to the socket, and validates every inbound frame before handing it to the WebView. It owns hello/welcome, token loading, reconnect with backoff, and the version check.
- Alternative: expose the raw socket as a byte pipe. Rejected: a compromised WebView could send any frame, and the host could not enforce the schema.
- Alternative: loopback WebSocket (ADR 0001 original). Rejected by the owner decision of 2026-12-10 (a TCP port is reachable from every lane).
- Source: overview §2.14, ADR 0001 §4, Tauri 2 capability and IPC model (docs.tauri.app, v2 "Inter-Process Communication", "Capabilities").

### D2. The token stays in Rust

The host reads `<control dir>/run/owner.token` on every connect (not cached across reconnects, so a token rotated by the core is picked up) and never forwards it. The WebView learns only `connected | reconnecting | disconnected` plus typed causes.
- Source: overview §2.6.2, §2.14 (INV-TRANSPORT-001); S3b §10.7.

### D3. Test shape for the bridge

Rust: integration tests with `cargo nextest` against a fake owner socket in a short temp directory (socket path under 104 bytes), driven by golden transcripts (`tests/transcripts/*.ndjson`) of hello, snapshot, change, command and error cases. TypeScript: the same transcripts feed a channel fake that implements the Tauri `invoke` and `Channel` surface, so component tests exercise the real client state code. Playwright WebKit cannot run Tauri IPC; screens run against the channel fake. The remaining gap (real WebView + real IPC) is covered by C16 only through a shim and by the manual smoke (task 7.4).
- Alternative: drive the real app with WebDriver. Tauri 2 docs ("WebDriver", "Mocking", fetched 2026-12-10 via Context7 `/tauri-apps/tauri-docs`): `tauri-driver` alone supports only Windows and Linux because macOS has no WKWebView driver; macOS is supported through the WebdriverIO service's embedded WebDriver server (a debug-only plugin inside the app) or a paid CrabNebula driver. Deferred: it would add a test plugin to the app binary and is a step 09 smoke concern, not a Slice 1 gate. The IPC fake uses `mockIPC` from `@tauri-apps/api/mocks` (documented) with the shared transcripts.
- Source: ADR 0003 §2.4 (layers), Tauri 2 docs "Tests: WebDriver" and "Tests: Mocking".

### D4. Client state is a plain keyed store with `seq` bookkeeping

One store per topic holding rows, `asOf`, `lastSeq`. Applying `changed` is a pure function `(state, message) => state | resubscribe`. No XState in this layer: the connection machine has three states and is a reducer (`core.*` transitions from `status.json`). Rows are never mutated; stale is derived (`connection != connected`).
- Alternative: TanStack Query cache. Rejected: it models request/response with refetch, which is the polling shape P1 forbids.
- Source: overview §2.2 (rows carry `{state, since, reason?, asOf, version}`), §2.14 (snapshot, then changes; reconnect = fresh snapshot).

### D5. Banner and typed errors come from the registry

The banner text is the registry label (`core.reconnecting`, `core.disconnected`). A protocol major mismatch needs a reason that the registry does not have; writing it in a screen would break `status-literal`. C0 adds `core.disconnected` reason `version_mismatch` (G-17); C4 depends on C0, so the banner reads that reason from the registry and no code path writes the sentence.
- Source: states.md §6.2 (Core connection), §6.3 (single source), ST §8 `status-literal`.

### D6. Idempotent resend lives in one place

`CommandClient` keeps a map `commandId -> {frame, state}` for commands in flight in this shell process. On reconnect it resends the frames whose `result` was not received, once, in `createdAt` order, the same ids. The core's receipt table answers duplicates (INV-STORE-001). Commands are not persisted across shell restarts (a quit during flight leaves the truth to the next snapshot).
- Alternative: persist unsent commands and replay at next launch. Rejected: replaying an old accept or answer hours later is a P5 risk (the origin may be stale); the core's route-back check would reject it, but a visible, silent replay is worse than none.
- Source: overview §2.2 receipts, §8.1 first rows, V P5.

### D7. Where state components live, and the product port of the prototype

`apps/shell/src/status/` is a port of `design/prototypes/heroui/src/status/*` (StatusIndicator, RiskChip, Counts, Glyph, registry.ts reading the generated `status.ts`). Generated files are imported from `design/system` (G2), not copied. Colours are the `--status-<kind>-fg` aliases from `theme.css`. `apps/shell/src/icons/` ports `src/icons/` (`Icon`, morph pair wiring, `useConfirm`).
- Source: `design/prototypes/heroui/README.md` ("States", "Icons"), ADR 0002 §2.2 G2, G5.

### D8. Gates on product code

| Gate | Mechanism in product |
|---|---|
| G1 | The change cites approved screens; screens fill `screen-checklist.md` under `design/screens/<name>/` (design lane owns the file) |
| G2 | Lint rules `raw-color`, `raw-duration`, `raw-easing`, `raw-spring`, `private-token`, `status-*`, `icon-*` run over `apps/shell/src` (D9) |
| G3 | Playwright WebKit project in `apps/shell` renders each state at 1280x900, 2x, light, dark, reduced motion; `toHaveScreenshot` against product baselines in `apps/shell/test/baseline/**`; a second assertion compares the same state with the design baseline under a named tolerance constant (proposed 1% of pixels; Q4) and attaches a diff image |
| G4 | The contrast test from `design/prototypes/heroui/tests/contrast.spec.ts` is adapted to run on the product catalogue and frame |
| G5 | Product catalogue page, `status:check` equality with the protocol key set (after C0), baselines in three modes |

Pixel baselines are pinned to one runner (macOS CI) as for the design gates (`docs/dev/README.md`), so `scripts/check --visual` runs them; `check:fast` does not.
- Source: ADR 0002 §2.2, `docs/dev/README.md` "The two gate commands".

### D9. Path ownership and lint scope

The scan roots of `design/scripts/lint.ts` are `screens`, `directions` and the HeroUI prototype; `scripts/lint-rules/` holds the project oxlint rules. Applying G2/G5 to product code needs (a) the same rule set pointed at `apps/shell/src`, (b) `apps/shell/src/icons/**` and `apps/shell/src/theme/**` (the oxlint rule `talktalk/no-js-animation` already confines morphicons to `apps/shell/src/icons/`), (c) the catalogue route. Decision (recorded in overview §11.2): C4 owns all three plus one scan-root line in `design/scripts/lint.ts` adding `apps/shell/src` (no rule change) and no new rule in `scripts/lint-rules/`. C4 also owns `apps/shell/src-tauri/src/main.rs`, `tauri.conf.json` and `capabilities/**` (task 2.4 edits the CSP and capabilities); C6 and C15 each add declared one-line exceptions there (command registration, permission entries, and C15's `bundle.macOS.files` entry).
- Alternative: re-implement the rules as oxlint JS-plugin rules in `scripts/lint-rules/`. More faithful to the repo's lint runner but duplicates 10 rules and doubles maintenance. Rejected for now.

### D10. Catalogue is a dev and test route, not a release route

`/states` is built when `import.meta.env.VITE_CATALOGUE` is set (dev, test, visual CI). Release builds omit it; a test inspects the route table of the production bundle.

### D11. Copy tests

Components keep strings next to them (voice.md). The copy test renders each frame and catalogue state in a DOM, collects `textContent` and `aria-label`/`title` values, and applies the voice.md rules as a pure function. The internal-term list is a constant in the test, not a runtime feature.

## Risks / Trade-offs

- [Registry additions land late] -> tasks that depend on them are marked blocked on C0, and the catalogue test reads the live registry, so a late key breaks the build visibly, not silently.
- [Rust and TS drift on frame schemas] -> both are generated from the C0 schema source and checked against the shared transcripts.
- [Visual baselines are runner-specific] -> same single-runner rule as design gates; local runs are off by default.
- [HeroUI default CSS leaks] -> the prototype's `index.css` overrides (typography, tracking token, radius scale `balanced`) are ported verbatim; the copy and typography tests catch regressions.
- [No Tauri-in-the-loop UI test] -> stated gap; manual smoke plus C16.

## Open Questions (deferrable)

- Whether the frame shows the needs-you count in the title capsule in Slice 1 (C10 provides the count; C4 provides the slot and renders nothing when absent).
- Window restoration (size, last destination) is not specified; default window size from `tauri.conf.json`.
