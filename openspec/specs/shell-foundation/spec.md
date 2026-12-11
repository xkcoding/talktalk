# shell-foundation Specification

## Purpose

Defines the desktop shell's foundation: the window frame, the owner-channel bridge to the core, the `core.*` connection states, the state and icon components every screen must use, and the design gates that apply to product code. Later screen changes build on it and may not bypass it.

Invariants. Existing: INV-TRANSPORT-001 and INV-TRANSPORT-002 (C5, consumed), INV-PROTOCOL-004 (C0, consumed), INV-CRED-001 (consumer side), INV-ATTN-001 (consumer side). New, proposed for the registry through the C0 follow-up (C0 alone edits `packages/protocol/invariants.json`):

| ID | Statement | Layer |
|---|---|---|
| INV-SHELL-001 | The WebView bundle and WebView memory never hold the owner token or the socket path and never open a network connection; only the Rust host does. | integration |
| INV-SHELL-002 | A command whose result was not received is resent only with its original `commandId`, and only to the same protocol major; it is never re-issued under a new id. | property |
| INV-SHELL-003 | Every state shown anywhere in `apps/shell/src` is drawn by a registry component; no state label, glyph, colour or motion is chosen by a screen. | lint + unit |
| INV-SHELL-004 | While `core.reconnecting` or `core.disconnected`, rows are marked stale with their `asOf` time and every action that needs fresh state is inactive with its reason. | component |
| INV-SHELL-005 | The product state catalogue covers every `StatusKey` in every placement the registry allows, and the registry key set equals the protocol key set. | unit |

## Requirements

### Requirement: App frame and module registry
The shell SHALL render one window frame (title bar, rail, content pane, one banner slot per pane) and SHALL let later changes add rail destinations and panes only through a module registry. The frame hard-codes no destination.

#### Scenario: No module registered
- **WHEN** the shell starts with an empty module registry and the core connected
- **THEN** the content pane shows the first-launch empty state: the slogan 「书上得来，聊中想透，事上躬行」 and the poem line 纸上得来终觉浅，绝知此事要躬行。 with attribution 陆游《冬夜读书示子聿》, at hint level, with no explanatory sentence and at most one primary action

#### Scenario: Module registers a destination
- **WHEN** a module registers a destination with an icon name from `icons.json`, a Chinese label and a pane component
- **THEN** the rail shows it as an icon tile with `aria-label` and tooltip, the current destination is marked by tile plus ink bar, and selecting it renders the pane without a page reload

#### Scenario: Unknown icon name
- **WHEN** a module registers a destination whose icon is not in `icons.json`
- **THEN** registration fails at type-check and, at runtime, the shell refuses the registration and logs the module id

#### Scenario: Window chrome and layout invariants
- **WHEN** the window is resized between its minimum size and a large size
- **THEN** the title bar stays fixed, the transcript-style content never runs under the title bar, and no text truncates a status word or a time

### Requirement: Visible subjects registry
The frame SHALL keep the set of subjects `{entity, id}` currently on screen and the window focus, SHALL let panes register and unregister the subjects they show through `registerVisibleItems(ids)` (released on unmount), and SHALL expose the combined set and focus as a subscribable read-only store. It sends nothing itself.

#### Scenario: Pane registers and unmounts
- **WHEN** a pane registers `[{entity: "approval", id: A}]` and is later unmounted
- **THEN** subscribers see the set gain A and then lose it, and no other pane's subjects change

#### Scenario: Consumers in batch 1.2
- **WHEN** capability `work-surfaces` registers the items a screen shows and capability `attention` subscribes to the store
- **THEN** `attention` builds its `presence` frame from the store alone, and neither capability imports the other

#### Scenario: Nothing registered
- **WHEN** no pane has registered subjects
- **THEN** the store reports an empty set, meaning "not visible" for every item

### Requirement: Owner-channel bridge
The shell SHALL reach the core only through Tauri IPC to its Rust host, and the Rust host SHALL speak the C0 wire protocol over the owner Unix socket in the control directory, authenticated by the owner token read from the control directory.

#### Scenario: Handshake
- **WHEN** the Rust host connects to the owner socket
- **THEN** it sends `hello` with client id, protocol version and token, accepts `welcome{coreVersion, protocolVersion}`, and only then forwards `subscribe`, `command` and stream traffic

#### Scenario: Fixed command surface
- **WHEN** the WebView calls any Tauri command not in the channel allowlist, or a channel command with a frame that does not validate against the C0 schema
- **THEN** the Rust host rejects it with a typed error and sends nothing to the socket

#### Scenario: Socket path too long
- **WHEN** the resolved owner socket path is 104 bytes or longer
- **THEN** the host reports the typed error `socket_path_too_long` once and the shell shows `core.disconnected` with that cause; it does not retry the same path

#### Scenario: Control directory missing
- **WHEN** the control directory or token file does not exist
- **THEN** the shell reports `core.disconnected` (core not installed or never started) and offers 启动; it creates neither the directory nor the token

### Requirement: WebView isolation
The WebView SHALL have no network access and SHALL never receive the owner token or the socket path. Its content security policy and Tauri capabilities SHALL allow only the channel commands.

#### Scenario: Token never crosses the IPC boundary
- **WHEN** the integration test inspects every IPC payload, every frame delivered to the WebView and the built frontend bundle
- **THEN** none contains the token bytes, the token file path or the socket path (INV-SHELL-001)

#### Scenario: Network attempt from the WebView
- **WHEN** WebView code calls `fetch`, opens a WebSocket or an `XMLHttpRequest` to any origin except the app origin
- **THEN** the CSP blocks it and the test records a violation event

#### Scenario: Capability audit
- **WHEN** the capability files are parsed
- **THEN** they grant only the channel commands and the core-control port commands; shell, filesystem, process and opener permissions are absent unless a later change adds a named, reviewed entry

### Requirement: Snapshot and change stream state
The shell SHALL keep per-topic rows from `snapshot{asOf, seq, rows}` followed by `changed{seq, entity, row}`, SHALL drop changes it already applied (by `seq`), and SHALL replace its rows wholesale on every reconnect.

#### Scenario: Live change
- **WHEN** a `changed` message with the next `seq` arrives
- **THEN** only that row is replaced, each row keeps `{state, since, reason?, asOf, version}`, and a row with an older `version` never overwrites a newer one

#### Scenario: Duplicate or reordered change
- **WHEN** a `changed` message arrives with a `seq` not greater than the last applied
- **THEN** it is ignored and no render occurs

#### Scenario: Reconnect
- **WHEN** the connection is re-established
- **THEN** the shell subscribes again, discards rows of the old session when the new snapshot arrives, and shows no row from a transaction the core rolled back (consumer side of INV-STORE-005)

#### Scenario: Gap in seq
- **WHEN** a `changed` message skips a `seq`
- **THEN** the shell re-subscribes to get a snapshot instead of applying the later change

### Requirement: Command ingress and idempotent resend
The shell SHALL issue each owner command with a client-generated `commandId`, show the pending state on the control that issued it, and, when the connection drops before the result arrives, resend the same command with the same `commandId` after reconnecting.

#### Scenario: Result lost
- **WHEN** a command is sent, the connection drops before `result`, and the connection returns
- **THEN** the shell resends it once with the same `commandId`, and the core's receipt returns the original result (INV-SHELL-002)

#### Scenario: Never re-issued as a new command
- **WHEN** the owner presses the same button again while its command is pending
- **THEN** no second command is sent; the control stays busy (label kept, spinner, siblings disabled)

#### Scenario: Shell quit while pending
- **WHEN** the shell is quit with a command whose result was never received
- **THEN** nothing is persisted or replayed on next launch; the next snapshot shows what the core did

#### Scenario: Typed rejection
- **WHEN** the core answers `result{ok:false, error}`
- **THEN** the issuing control shows the error as cause plus next step in 1-2 sentences from the error-code table, never an invented cause and never an apology

### Requirement: Core connection states and banner
The shell SHALL own `core.connected`, `core.reconnecting` and `core.disconnected` and SHALL show the registry banner exactly as `status.json` defines it: reconnecting after 1 s, disconnected immediately with a 启动 action.

#### Scenario: Banner delay
- **WHEN** the connection drops and is restored within 1 s on the injected clock
- **THEN** no banner is rendered

#### Scenario: Reconnecting
- **WHEN** the connection has been down for 1 s
- **THEN** one banner in the affected pane shows 正在重新连接 with the active glyph, and it is removed when the new snapshot is applied

#### Scenario: Disconnected
- **WHEN** reconnection fails (core not running)
- **THEN** the banner shows 核心未运行 with the `unplug` glyph and a 启动 button; there is one banner per pane

#### Scenario: Start action
- **WHEN** the owner presses 启动
- **THEN** the shell calls the core-control port exactly once; the button is busy until the port answers; if the port reports the command unavailable, 启动 stays visible but inactive with that reason

#### Scenario: Protocol major mismatch
- **WHEN** `welcome` carries a different protocol major
- **THEN** the shell sends no `subscribe` or `command`, shows the typed error banner with a reason from the registry, and offers no retry loop (INV-PROTOCOL-004)

#### Scenario: Several degradations at once
- **WHEN** more than one banner-class state is active in a pane (for example `core.disconnected` and `bot.model_unavailable`)
- **THEN** only the highest-priority one is shown; the others stay reachable from their own rows

### Requirement: Stale presentation
While the core is unreachable the shell SHALL keep showing the last snapshot marked stale with `更新于 hh:mm`, SHALL keep content readable, and SHALL make every action that needs fresh state inactive but focusable with its reason.

#### Scenario: Disconnect with content on screen
- **WHEN** the connection is lost with rows displayed
- **THEN** the rows stay, the pane shows `更新于 14:02` taken from the last `asOf`, no row is replaced by an empty state, and the needs-you count is hidden rather than shown as zero

#### Scenario: Action while stale
- **WHEN** the owner focuses an action that sends a command (answer, accept, retry) while stale
- **THEN** the control is `aria-disabled`, focusable, and its tooltip says the core is not running

#### Scenario: Recovery
- **WHEN** a new snapshot is applied
- **THEN** the stale stamp disappears, controls return to the state of the new rows, and the owner is not shown a toast

### Requirement: Registry-driven state components
The shell SHALL provide `StatusIndicator`, `RiskChip`, `CountBadge` and `StatusCapsule` built from `design/system/status.json` and its generated types, and every screen SHALL show states only through them.

#### Scenario: Props are closed
- **WHEN** a screen renders `StatusIndicator`
- **THEN** it may pass only `status`, `placement`, `since` and `reason`; type-check rejects colour, icon, label and className props

#### Scenario: Time-driven registry rules
- **WHEN** `approval.sending` has been shown for 15 s on the injected clock
- **THEN** the label becomes the registry's slow label (等待对方确认); when `task.running` has been visible for 60 s the glyph stops rotating and the elapsed time carries liveness, updated each minute

#### Scenario: Aggregation
- **WHEN** a `StatusCapsule` aggregates children in `needs_owner`, `error` and `active`
- **THEN** it shows the highest-priority kind (needs_owner) from the registry order

#### Scenario: Outcome morph
- **WHEN** a row moves from `step.running` to `step.done`
- **THEN** the glyph morphs within 400 ms using the motion tokens; with reduced motion it jumps

#### Scenario: Lint
- **WHEN** product code contains a status colour utility, a HeroUI Spinner, Chip or Badge used as status, or a registry label as a literal outside the registry
- **THEN** `bun run lint` fails with the rule id (`status-tone`, `status-primitive`, `status-literal`) and the file location (INV-SHELL-003)

### Requirement: Icons from the registry
The shell SHALL draw every icon with `<Icon name size?>` from `design/system/icons.json` (sizes 14, 16, 20) and SHALL morph only between declared pairs.

#### Scenario: Icon source
- **WHEN** product code imports an icon package, contains a raw `<svg>`, or imports morphicons or the icon table outside `apps/shell/src/icons/` and `apps/shell/src/status/`
- **THEN** lint fails with rule `icon-source`

#### Scenario: Undeclared morph
- **WHEN** `<Icon name={flag ? "a" : "b"}>` uses a pair not in `icons.json` `morphs`
- **THEN** lint fails with rule `icon-morph`

#### Scenario: Stroke rule
- **WHEN** an icon renders at 14, 16 and 20
- **THEN** the stroke is 1.25, 1.5 and 1.75 px and the glyph paints with the surrounding text colour

### Requirement: Token-only styling and motion
Product styles SHALL use only the generated tokens (`design/system/theme.css`, `tokens.css`, `motion.ts`) and SHALL follow ADR 0001 M1-M5.

#### Scenario: Raw values
- **WHEN** product code or CSS contains a hex colour, a numeric colour function, a literal duration, a raw easing or a spring literal
- **THEN** the design lint rules `raw-color`, `raw-duration`, `raw-easing`, `raw-spring` fail the run for `apps/shell/src`

#### Scenario: Reduced motion
- **WHEN** the OS or `data-motion="reduced"` requests reduced motion
- **THEN** springs become `--ease-standard` at `--motion-fast`, no element travels, scales, clips or rotates, spinners breathe, and morphs jump

#### Scenario: Layout animation
- **WHEN** a component animates `height`, `width`, `top` or `left` of live content
- **THEN** `talktalk/no-js-animation` or the CSS motion check fails

#### Scenario: Typography
- **WHEN** the frame renders Chinese text
- **THEN** `lang="zh-CN"` is on the root, `--font-sans` starts with `-apple-system`, letter-spacing is 0 on text that may contain Chinese, and sizes come from the typography scale

### Requirement: Product baselines and contrast
Every frame state and every catalogue state SHALL have light, dark and reduced-motion baselines produced by the product in WebKit, and every text and glyph pair SHALL meet WCAG AA in both schemes.

#### Scenario: Baseline match
- **WHEN** the screens test renders a state in light and dark at 1280x900, 2x
- **THEN** the screenshot matches the product's committed baseline and stays within the design-baseline tolerance when compared with the design baseline for the same state (G3)

#### Scenario: Contrast
- **WHEN** the contrast test renders the catalogue and the frame
- **THEN** body and status text are at least 4.5:1, glyphs and focus rings at least 3:1, for every status kind on every surface it can sit on, in light and dark (G4)

#### Scenario: Focus ring
- **WHEN** a control receives keyboard focus
- **THEN** a neutral ink ring of at least 3:1 shows; it is never the accent colour

### Requirement: State catalogue
The product SHALL include a state catalogue page that renders every registry state in every allowed placement, the kind legend, the risk tiers, the timing rules and a transition player, excluded from release builds.

#### Scenario: Coverage
- **WHEN** the catalogue test enumerates `status.json` and the C0 protocol key set
- **THEN** every `StatusKey` is rendered in each placement of its `where`, and the two key sets are equal (INV-SHELL-005)

#### Scenario: Baselines
- **WHEN** the catalogue test runs
- **THEN** it writes light, dark and reduced-motion captures and fails when any differs from the committed baseline

#### Scenario: Release build
- **WHEN** the release bundle is built
- **THEN** it contains no catalogue route; the test inspects the bundle's route table

### Requirement: Chinese-only copy
All user-facing strings in the shell SHALL be Simplified Chinese and SHALL follow `design/system/voice.md`: mixed-script spacing, full-width punctuation, “” quotes, official casing, and no internal terms.

#### Scenario: Language
- **WHEN** the copy test renders every frame and catalogue state and extracts visible text and `aria-label` values
- **THEN** no sentence is English, only code, paths, keys and the official names GitHub, macOS, OpenSpec, PR, Codex, Claude Code are Latin

#### Scenario: Spacing and punctuation
- **WHEN** extracted text mixes Han and Latin or digits
- **THEN** there is a half-width space between them, none before `%` or `°`, none next to full-width punctuation, and no straight `"` quotes

#### Scenario: Internal terms
- **WHEN** extracted text is scanned
- **THEN** it contains none of: lane, outbox, generation, receipt, attempt, mandate, quiescence (the Chinese names for these concepts come from the registry)

#### Scenario: Empty-state poems
- **WHEN** any empty state renders a poem
- **THEN** the line is exactly the voice.md text with `作者《篇名》` attribution, in the poem face at hint tone, and reduced motion shows it statically

### Requirement: Keyboard and accessibility of the frame
The frame SHALL be fully operable by keyboard, SHALL expose one polite live region that exists before use, and SHALL never leave focus on `body` after a state change.

#### Scenario: Live region
- **WHEN** the connection state changes
- **THEN** one polite announcement is made (for example 核心未运行) and a banner carrying an error has `role="alert"`

#### Scenario: Hover is never the only path
- **WHEN** a rail tile or action exposes information on hover
- **THEN** the same information is reachable by focus

#### Scenario: Targets
- **WHEN** controls render
- **THEN** each target is at least 28 px

### Requirement: Critical errors
The following SHALL never happen, and the listed checks SHALL always catch them.

#### Scenario: Token or socket leak to the WebView
- **WHEN** any build artifact, IPC payload or WebView storage is scanned
- **THEN** token bytes, token path and socket path are absent (INV-SHELL-001)

#### Scenario: Wrong or invented state presentation
- **WHEN** a screen shows a state whose label, glyph, colour or motion is not from the registry, or shows a state that the projection did not report
- **THEN** lint, the copy test or the catalogue coverage test fails (INV-SHELL-003); the shell never infers an outcome locally

#### Scenario: Stale shown as live
- **WHEN** the core is unreachable
- **THEN** no row is presented without the stale stamp, no fresh-state action is enabled and no empty state replaces owner content (INV-SHELL-004)

#### Scenario: Duplicate or re-minted command
- **WHEN** the connection flaps repeatedly during one pending command
- **THEN** at most one command with that `commandId` is accepted by the core and none with a new id (INV-SHELL-002)

#### Scenario: Secret rendered or logged
- **WHEN** a row carries a credential reference
- **THEN** only the reference and its state are rendered; the shell never prints a value to the DOM, console or logs

#### Scenario: Uncertain decisions
- **WHEN** the shell cannot tell whether an owner command reached the core
- **THEN** it takes no automatic decision: it resends the same command id or shows the unknown state; the authoritative answer is the next snapshot, and any ambiguity goes to the owner as visible state (P5)

### Requirement: Acceptance metrics
The change SHALL meet measurable targets, counted not timed. Authorization scope: the shell takes no automatic decisions; owner commands are carried verbatim.

#### Scenario: Catalogue and registry coverage
- **WHEN** `bun run check` runs
- **THEN** 100% of `StatusKey` x allowed placement pairs are rendered and baselined in light, dark and reduced motion; the count in the catalogue equals the count in `status.json`

#### Scenario: Discipline counts
- **WHEN** lint runs over `apps/shell/src`
- **THEN** violations of `raw-*`, `status-*`, `icon-*` are 0 and contrast failures are 0 across both schemes

#### Scenario: Connection fidelity
- **WHEN** the connection test suite runs with a fake socket over at least 50 generated flap sequences (fixed seeds)
- **THEN** duplicated commands accepted by the fake core is 0, lost commands is 0, applied out-of-order changes is 0, and every sequence ends with rows equal to the final snapshot

#### Scenario: Contribution to the baseline bar
- **WHEN** C14 and C16 measure owner status interactions
- **THEN** the frame offers 0 refresh, poll or "check progress" controls (baseline: 55 hand-typed progress asks and 637 scheduled status checks over 100 lanes, `statusPolls.*`)
