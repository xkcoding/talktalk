# Proposal: shell-foundation (C4)

Stage: 05 (acceptance criteria). Slice 1, batch 1.1. Capability: `shell-foundation`.

## Why

Every Slice 1 screen (lanes board, approval card, review, settings) needs the same ground to stand on: a window frame, a way to reach the core that no lane can impersonate, one honest answer to "is the core there", and one way to draw a state so that the same thing in the same state looks the same everywhere. Today none of this exists in product code: `apps/shell` renders an empty root (`apps/shell/README.md`). Without it, each screen change would invent its own connection handling, colours and copy, and the owner could not trust any screen (vision P1, P8, P9).

## Vision sections served

- U1 and U2 (the shell is the only surface through which the owner supervises, answers and accepts, vision §5).
- P1 minimal human attention (the owner never polls: state arrives by push, a connection problem is announced once).
- P3 explicit scope (the shell cannot widen scope; it only carries owner commands over a channel a lane cannot reach).
- P8 quality by mechanism (design gates G1-G5 become checks on product code).
- P9 experience above all (Chinese-only copy, registry-driven states, calm motion, D-016).
- D-013, D-014, D-016 (stack, HeroUI, Chinese-only UI); ADR 0001 §4 (transport amendment), ADR 0002 G1-G5.

## Current workflow and baseline

The owner today supervises through a Claude Code session in a herdr pane: 637 scheduled status wakeups and 55 hand-typed progress asks over 100 lanes (`scripts/baseline/out/baseline.json`: `statusPolls.scheduledStatusCommands`, `statusPolls.ownerFreeTextProgressAsks`), and 42 decisions relayed by hand (`relays.decisionRelays`). There is no app. This change delivers no workflow by itself; it removes the reason a later screen would need a refresh button: state is pushed, and staleness and disconnection are shown by the frame. It targets no baseline number directly. C14 and C16 carry the numeric bars (55 + 637 progress checks to 0 required; 42 relays handled in-app).

## What Changes

- App frame: window, title bar, rail, content pane, one banner slot per pane, a module registry through which later changes add destinations (no destinations are hard-coded here).
- Owner-channel bridge: Tauri IPC (WebView) to a Rust host to the owner Unix socket in the control directory. The WebView never sees the owner token and has no network access.
- Client state: snapshot plus change stream per subscribed topic, `asOf`/`seq` bookkeeping, stale marking, command ingress with stable `commandId` and idempotent resend.
- `core.connected | reconnecting | disconnected` states (the only states the shell owns), the pane banner with a 1 s delay and a 启动 action, stale presentation.
- `StatusIndicator`, `RiskChip`, `CountBadge`, `StatusCapsule` and `<Icon>` in product code, drawn only from `design/system/status.json` and `design/system/icons.json`.
- Design gates G2-G5 applied to product code: token-only styling, registry-only states, icon source rule, contrast, light/dark/reduced-motion baselines, and the state catalogue page for the product.
- Chinese-only copy rules enforced by tests (voice.md, typography.md).

## Capabilities

### New Capabilities
- `shell-foundation`: app frame, owner-channel bridge, `core.*` connection states and banner, registry-driven state components, design gates on product code, state catalogue, Chinese-only copy.

### Modified Capabilities
None.

## Scope and non-goals

In scope: the items under What Changes, in the owned paths `apps/shell/src/{app,status,transport,icons,theme}/**`, `apps/shell/src-tauri/src/channel/**`, `apps/shell/src-tauri/src/main.rs`, `apps/shell/src-tauri/tauri.conf.json` and `apps/shell/src-tauri/capabilities/**`, and the scan-root line in `design/scripts/lint.ts` (overview §11.2). Declared exceptions inside C4's files (overview §11.2): C6 adds one `daemon::register` line to `main.rs` (and the permission entries for its commands in `capabilities/`); C15 adds one notifier command registration line to `main.rs`, its permission entry, and one `bundle.macOS.files` entry in `tauri.conf.json` for the nested notifier helper. No new rule in `scripts/lint-rules/**` (design.md D9).

Non-goals (owned elsewhere): the owner socket server and snapshot producer (C5); LaunchAgent install, repair and `kickstart` (C6; C4 only defines the shell-side port and the banner that calls it); attention queue, needs-you count and notification posting (C10); any screen that shows lanes, approvals, reviews or settings (C14); conversation and schedules (C19); a TCP or WebSocket listener of any kind (ADR 0001 §4 amendment); i18n (D-016); dock badge.

## Guardrails and human review points

- G1: the frame cites the approved title bar and rail in `design/screens/conversation/spec.md` (Anatomy 0-1) and the HeroUI prototype `design/prototypes/heroui`; the state catalogue cites `design/prototypes/heroui/states.html`. The owner reviews the product baselines against these at sign-off of the apply (step 06 demo).
- The owner reviews the product state catalogue (light, dark, reduced motion) once; any later new state goes through `status.json` first.
- Open questions that need an owner decision are listed at the end of this proposal.

## Success criteria

- Every `StatusKey` in `status.json` appears in the product catalogue in every placement the registry allows; the catalogue is baselined in light, dark and reduced motion.
- Zero raw colours, durations or easings, zero icon-package imports, zero state words written outside the registry in `apps/shell/src` (lint).
- Core connection transitions and the 1 s banner delay are verified with an injected clock and a fake owner socket; reconnect yields a full snapshot and no duplicated or lost command.
- The WebView bundle contains no token, no socket path and no network call (test and CSP check).
- Rendered frame text passes the copy rules (Chinese-only, mixed-script spacing, full-width punctuation, no internal terms).

## Security considerations

The owner token and socket live in the control directory that lane sandboxes cannot read (overview §2.6.2). The WebView is untrusted for scope decisions: it holds neither. The Rust host is the only code that touches the socket and token; it exposes a fixed Tauri command surface and nothing else. A compromised WebView can issue only the commands the owner channel already authenticates for the owner's own app; it cannot reach other apps' data or spawn processes (Tauri capabilities allow only the channel commands). Secrets are never rendered or logged (INV-CRED-001 consumer side). `unsafe-inline` styles stay as in the current CSP; script and connect sources are `'self'` and `ipc:` only.

## Risks and dependencies

- Depends on C0 (`packages/protocol`: wire messages, state enums, status key equality). C5 serves the socket; until C5 merges, tests use a fake owner socket built from the same C0 schemas (no dependency on C5 code).
- R1: the protocol major mismatch banner uses C0's `core.disconnected` reason `version_mismatch` (G-17, design.md D5); if the owner rejects G-17 the banner shows `core.disconnected` without a reason, never a state word outside the registry.
- R2: `lint` scan roots currently cover `design/` only; C4 adds `apps/shell/src` with one scan-root line in `design/scripts/lint.ts`, a path recorded for C4 in overview §11.2 (design.md D9).
- R3: Playwright WebKit cannot run the Tauri IPC. Component and screen tests run against a channel fake; the Rust host is tested against a fake socket with shared golden transcripts (design.md D3). The real IPC path is covered by the manual smoke in task 7.3 and by C16's journeys through a shim, which is an honest gap.
- R4: HeroUI is pinned at 3.2.8 (3.2.9 depends on an unpublished package). Bumping it re-baselines everything.

## Open questions for the owner

- Path ownership (former Q1) is recorded in overview §11.2; nothing to decide here.
- Former Q2 is taken up by C0: `core.disconnected` reason `version_mismatch` is gap G-17 (the owner confirms G-13…G-18 at sign-off).
- Q3: Is the conversation prototype's title bar and rail the approved frame design (recommended), or must the frame have its own G1 screen?
- Q4: Pixel tolerance for product-vs-design baselines (design.md D8 proposes 1% of pixels, a single named constant).
