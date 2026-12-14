## MODIFIED Requirements

### Requirement: Click behavior
Clicking a notification SHALL relaunch the helper (macOS delivers the click to the posting app). For the default action only, the helper SHALL ask LaunchServices to open the activation marker of its own enclosing bundle (`Contents/Helpers/Notifier.app/Contents/Resources/notification-activation`) with that enclosing main app, with activation on, without adding to Recent Items and without prompting, and SHALL then exit. It SHALL pass nothing from the notification (identifier, title, body or user info) to the open request. The main app SHALL come forward, and through the notification activation signal it SHALL show the needs-you queue with the oldest open item selected. It SHALL NOT answer or resolve anything.

#### Scenario: Click with no shell running
- **WHEN** the owner clicks a notification while the shell is closed
- **THEN** the main app launches with the marker, the main webview receives `notification-activated` exactly once, no item changes state, and no helper process remains

#### Scenario: Click with the shell running
- **WHEN** the owner clicks a notification while the shell runs with its window minimised behind another app
- **THEN** the main window is unminimised, shown and focused, the main webview receives `notification-activated` exactly once, and no item changes state

#### Scenario: Recognized notification activation
- **WHEN** the shell recognizes notification activation and multiple open items remain
- **THEN** it shows the needs-you queue with the oldest open item selected and no item changes state

#### Scenario: Item already handled
- **WHEN** the owner clicks after the item was resolved elsewhere
- **THEN** the app shows the remaining items, or the empty-state poem if none remain

#### Scenario: Notification dismissed
- **WHEN** the helper receives a response whose action is not the default action
- **THEN** it opens nothing, the shell receives no signal, and the helper exits 0

## ADDED Requirements

### Requirement: Notification activation recognition
The shell's Rust host SHALL recognise a notification activation only from an open-URLs event (`RunEvent::Opened`) containing a `file` URL, with empty or `localhost` host and no query or fragment, whose canonical path equals the canonical activation marker inside the host's own app bundle (derived from the shell executable path). It SHALL treat `RunEvent::Reopen`, launches without the marker and every other URL as ordinary opens, and SHALL read no file content.

#### Scenario: Ordinary opens
- **WHEN** the owner clicks the Dock tile (`RunEvent::Reopen`), opens the app from Finder, or runs `open <App>.app`
- **THEN** no `notification-activated` is emitted and the window behaves exactly as without this change

#### Scenario: Other URL or another bundle copy
- **WHEN** an Opened event carries any other file, an `http`, custom-scheme or `file` URL with a query or fragment, or the marker path of a different copy of the app
- **THEN** nothing is emitted and no window changes

#### Scenario: Not in a bundle
- **WHEN** the shell runs outside an app bundle (development or tests)
- **THEN** no marker is derived and the plugin emits nothing

### Requirement: Notification activation signal
For each recognised activation the host SHALL bring the `main` window forward (unminimise, show, focus) and SHALL emit the Tauri event `notification-activated` with payload `null` to `main` exactly once: immediately when the main webview is ready, otherwise when it becomes ready. The main webview is ready once it has emitted `notification-activation-ready` since its last page-load start. The host SHALL hold at most one pending activation and SHALL have no access to the owner channel.

#### Scenario: Shell already running and ready
- **WHEN** the main webview has signalled readiness and one Opened event with the marker arrives
- **THEN** exactly one `notification-activated` with payload `null` is emitted to `main`, and the main window is unminimised, shown and focused

#### Scenario: Cold launch from a click
- **WHEN** the Opened event with the marker arrives before the main webview has signalled readiness
- **THEN** nothing is emitted until `notification-activation-ready` arrives, and then exactly one `notification-activated` is emitted

#### Scenario: Several clicks during startup
- **WHEN** two Opened events with the marker arrive before readiness
- **THEN** exactly one `notification-activated` is emitted at readiness

#### Scenario: Readiness never received
- **WHEN** one or more Opened events with the marker arrive and the main webview never emits `notification-activation-ready`
- **THEN** no `notification-activated` is emitted, at most one activation stays pending, and the main window is still brought forward for each click

#### Scenario: Readiness repeated without a click
- **WHEN** `notification-activation-ready` arrives again (page reload) and no activation is pending
- **THEN** nothing is emitted

#### Scenario: Page reload between click and readiness
- **WHEN** the main webview starts loading a page, then an Opened event with the marker arrives, then the new page emits `notification-activation-ready`
- **THEN** exactly one `notification-activated` is emitted, after that readiness

### Requirement: Critical errors of notification activation
The listed failures SHALL never happen. Rust unit tests, the compiled-ACL test, or the owner's click check (C15 task 1.2) SHALL catch each of them. Each is a scenario below.

#### Scenario: Activation changes state
- **WHEN** an activation is recognised, emitted, buffered or forged
- **THEN** the host sends no owner-channel frame and changes no attention item, task or lane; the activation module references no channel API

#### Scenario: Duplicate signal for one click
- **WHEN** one click produces one Opened event with the marker
- **THEN** at most one `notification-activated` is emitted for it, whatever the order of readiness and reloads

#### Scenario: Signal without the marker
- **WHEN** the app is launched or reopened by any path other than the marker open
- **THEN** no `notification-activated` is emitted

#### Scenario: Payload carried
- **WHEN** `notification-activated` is emitted
- **THEN** its payload is `null`, and neither the helper's open request nor the event contains a notification identifier, title, body, item id, URL or command

#### Scenario: Non-main webview receives the signal
- **WHEN** the compiled ACL is resolved for `plugin:event|listen`
- **THEN** access is granted to webview `main` in window `main` only, and denied to any other webview label in any window, so no other webview can register a listener

#### Scenario: Forged activation
- **WHEN** another local process opens the marker with the app
- **THEN** the only effect is the same navigation and window focus a click produces; no item, task, lane or setting changes
