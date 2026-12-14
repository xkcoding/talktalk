## MODIFIED Requirements

### Requirement: WebView isolation
The WebView SHALL have no network access and SHALL never receive the owner token or the socket path. Its content security policy SHALL allow no origin except the app origin and IPC. Its Tauri capabilities SHALL grant exactly the following, and only to the `main` webview: `core:default`, `core:window:allow-set-badge-label` (the Dock badge label), and one `allow-<command>` permission for each IPC command the app registers and declares in its app manifest. Nothing else SHALL be granted.

#### Scenario: Token never crosses the IPC boundary
- **WHEN** the integration test inspects every IPC payload, every frame delivered to the WebView and the built frontend bundle
- **THEN** none contains the token bytes, the token file path or the socket path (INV-SHELL-001)

#### Scenario: Network attempt from the WebView
- **WHEN** WebView code calls `fetch`, opens a WebSocket or an `XMLHttpRequest` to any origin except the app origin
- **THEN** the CSP blocks it and the test records a violation event

#### Scenario: Capability audit
- **WHEN** the capability files are parsed
- **THEN** the set of granted permissions equals `{core:default, core:window:allow-set-badge-label}` plus the permissions of the registered app commands, exactly; shell, filesystem, process, opener, HTTP and dialog permissions are absent unless a later change adds a named, reviewed entry to this set

#### Scenario: Badge label permission granted to the main webview
- **WHEN** the main webview calls the window API to set the Dock badge label to the needs-you count, for example `3` or `99+`, or to clear it
- **THEN** the call is permitted and the Dock tile shows that label, or no label when cleared

#### Scenario: Other window permissions stay denied
- **WHEN** a capability file grants `core:window:default`, `core:window:allow-set-badge-count` or any other `core:window:` permission besides `allow-set-badge-label`
- **THEN** the capability audit fails, naming the unexpected permission

#### Scenario: Grant outside the main webview
- **WHEN** a capability file grants any permission, including a `core:` permission, through a `windows` match or to a webview other than `main`
- **THEN** the capability audit fails, naming the file, the permission and the match

## ADDED Requirements

### Requirement: Frame navigation request
The frame SHALL accept an optional navigation request (a registered destination id and a sequence number) from the composition that renders it, and SHALL apply each distinct sequence number once by selecting that destination exactly as a rail click does. A request SHALL NOT remount the frame, reload the page or send anything to the core. Without a request the frame SHALL behave as it does today.

#### Scenario: Navigation request selects a destination
- **WHEN** two destinations A (first) and B are registered, A is shown, and the composition supplies a request for B with a sequence number the frame has not applied
- **THEN** B's tile has `aria-current="page"` and the ink bar, the title bar shows B's label, B's pane is rendered, A's tile is no longer selected, the page did not reload, and no IPC call was made

#### Scenario: Request present at first render
- **WHEN** the frame first renders with a request for B already supplied
- **THEN** B is the selected destination in the first render, not the first registered destination

#### Scenario: Same sequence number does not re-apply
- **WHEN** a request for B with sequence number n has been applied, the owner then clicks A's tile, and the composition re-renders the frame with the same request (B, n)
- **THEN** A stays selected

#### Scenario: Repeated signal for the same destination
- **WHEN** B was selected by a request with sequence number n, the owner clicked A, and the composition supplies a request for B with sequence number n+1
- **THEN** B is selected again

#### Scenario: Unknown destination in a request
- **WHEN** the composition supplies a request with a new sequence number for an id that no registered module has
- **THEN** the selection does not change, nothing is thrown, and the sequence number counts as applied

#### Scenario: Focus after a request
- **WHEN** a request replaces the pane that held keyboard focus and the new pane does not place focus itself
- **THEN** focus moves to the newly selected rail tile and is never left on `body`; when the new pane places focus itself on mount, the frame leaves it there

#### Scenario: No request supplied
- **WHEN** the frame renders without a navigation request, in every existing frame, catalogue and work-surface composition
- **THEN** rail clicks behave as before, and every committed baseline (light, dark and reduced motion) matches without regeneration

### Requirement: Launch-time host plugins on the builder
The Rust host SHALL add every internal plugin that must observe launch-time run events, starting with the notification activation plugin, to the Tauri builder before the app is built and run. It SHALL NOT add such a plugin from a `setup` closure or after the app is built.

#### Scenario: Activation plugin registered on the builder
- **WHEN** the shell host's entry point is inspected
- **THEN** it adds the notification activation plugin exactly once, on the builder chain, before the app runs and outside any closure

#### Scenario: Cold launch by a notification click
- **WHEN** the app is launched by the notification helper opening the activation marker, so the open event arrives before the host's setup runs
- **THEN** the activation plugin receives that open event, because it was initialised when the builder built the app

#### Scenario: Ordinary launch
- **WHEN** the app is launched from the Dock or Finder
- **THEN** the registration changes nothing visible: no event is emitted and the frame shows its default destination

### Requirement: Critical errors of frame navigation and the badge permission
The following SHALL never happen, and the listed checks SHALL always catch them.

#### Scenario: Navigation that acts on the owner's behalf
- **WHEN** a navigation request is applied
- **THEN** the Playwright frame navigation spec, which records every Tauri IPC invocation, records zero invocations (no `command` frame and no other channel call); navigation only selects a destination

#### Scenario: Navigation that loses pane state through a remount or reload
- **WHEN** a navigation request is applied
- **THEN** the page-scoped marker set before the request is still present, so there was no reload, and the frame element is the same element as before, so there was no remount

#### Scenario: Navigation selected from untrusted input
- **WHEN** any code path supplies a navigation request
- **THEN** its destination id comes from shell code, never from an event payload, URL or row field; the request type accepts only a registered destination id and a number, and an unregistered id changes nothing

#### Scenario: Default path changed
- **WHEN** this capability lands
- **THEN** `apps/shell/test/frame.spec.ts`, `shell.spec.ts` and every baseline spec pass unchanged, and no committed baseline PNG is modified

#### Scenario: Capability set drifts from the audit
- **WHEN** a permission is added to or removed from any capability file without the same edit to the audit's expected set
- **THEN** `apps/shell/test/capabilities-csp.test.ts` fails; a misspelt Tauri permission identifier also fails the Rust build of the shell, and a grant that resolves for a webview other than `main` fails the compiled-ACL test

#### Scenario: Activation plugin missing or registered too late
- **WHEN** the registration line is removed, duplicated, or moved into a closure or after `run`
- **THEN** the structural registration test fails
