# Spec Delta: closed-shell-notifications

## Purpose

Posts notifications as the app through a notifier helper inside the bundle, exec'd directly by the
core, whether or not the shell is running, so a decision or result reaches the owner even with no
window open. The helper is the only poster (one permission row); candidates, suppression and content
belong to the attention capability. Mechanism chosen by spike S5, option (d)
(`spikes/s5-closed-shell-notify/REPORT.md`).

Invariants: new INV-CLOSED-001..003. Referenced: INV-NOTIFY-001, -002, -004, -005, -006 (C10),
INV-ATTN-001 (C10), INV-CRED-001 (C3).

## ADDED Requirements

### Requirement: Notifier helper app
The app bundle SHALL contain a notifier helper app with bundle id `<bundle id>.notifier`, `LSUIElement` set, the product's name and icon, signed before the app. It SHALL support exactly three modes: `post --id <identifier> --title <text> --body <text>` (posts one notification, exits), `status` (prints `authorized`, `provisional`, `denied` or `not_determined`, exits 0) and `request` (asks macOS once, prints the state).

#### Scenario: Post and exit
- **WHEN** the core runs `notifier post --id notify:task:task_01…:awaiting_review:2026-12-10T09:04:00.000Z --title … --body …` with authorization `authorized`
- **THEN** one notification request with that identifier is added, the helper exits 0 after the add completes, and no helper process remains

#### Scenario: Status
- **WHEN** the core runs `notifier status`
- **THEN** the helper prints exactly one of the four state words and exits 0 without posting or prompting

#### Scenario: Unknown mode or argument
- **WHEN** the helper is run with any other mode or a missing argument
- **THEN** it posts nothing and exits with the usage exit code

### Requirement: Authorization checked before posting
In `post` mode the helper SHALL read the authorization status before adding a request, because macOS accepts `add()` without error and shows nothing when permission is denied (S5). When the status is `denied` it SHALL exit with the denied exit code, and when it is `not_determined` with the not-determined exit code, posting nothing and never prompting (INV-CLOSED-003).

#### Scenario: Denied
- **WHEN** notification permission for the helper id is denied and the core runs `post`
- **THEN** nothing is added, the helper exits with the denied code, and the core records result `permission_denied`

#### Scenario: Not determined
- **WHEN** the owner has never answered the permission prompt and the core runs `post`
- **THEN** no prompt appears, nothing is added, the helper exits with the not-determined code, and the core records result `permission_not_determined`

#### Scenario: Provisional
- **WHEN** authorization is `provisional`
- **THEN** the helper posts (delivered quietly by macOS) and exits 0

### Requirement: Direct exec by the core
The core's poster SHALL run the helper by the absolute path of its executable inside the core's own app bundle (derived from the core's executable path), with an explicit environment and argv only; never via `open`, a shell, configuration text or candidate content. Once per core process it SHALL check the helper's bundle id and signing identity, and it SHALL kill a helper that outlives a fixed bound.

#### Scenario: Path derived from the core
- **WHEN** the core runs from `<App>.app/Contents/MacOS/talktalk-core`
- **THEN** the helper path is the nested helper's executable inside that same `<App>.app`, and no other path is ever executed

#### Scenario: Helper missing or altered
- **WHEN** the helper executable is missing, or its bundle id or signature does not match
- **THEN** it is not run, the poster returns `poster_unavailable`, and the failure is logged without candidate text

#### Scenario: Hung helper
- **WHEN** the helper has not exited within the bound
- **THEN** the poster kills it, returns `poster_timeout`, and starts no other helper for that attempt

### Requirement: Exit codes map to results and permission state
The poster SHALL map exit 0 to `posted`, the denied code to `permission_denied`, the not-determined code to `permission_not_determined` and any other exit to `failed`, return it to C10's worker, and SHALL NOT retry by itself. It SHALL write `settings.notificationPermission` from every post result and from `notifier status`, run at core start, on each new shell connection and on `presence` changes to focused (rate-limited).

#### Scenario: Status at core start
- **WHEN** the core starts
- **THEN** it runs `notifier status` once and writes the printed state into `notificationPermission`

#### Scenario: Permission granted later
- **WHEN** `notificationPermission` was `denied` and `notifier status` now prints `authorized`
- **THEN** the field becomes `authorized` in one transaction and C10's worker posts the still-relevant pending candidates once each

#### Scenario: Unknown exit code
- **WHEN** the helper exits with a code outside the contract
- **THEN** the result is `failed`, the code is logged, and `notificationPermission` is unchanged

### Requirement: One identifier per event
The poster SHALL pass C10's notification key unchanged (including item, episode and CI event keys) as the request identifier, so posting the same event again replaces the delivered notification instead of adding one (S5: same identifier replaces, a new one adds).

#### Scenario: Re-post after a lost result
- **WHEN** the core restarts after the helper posted but before the result was recorded, and the candidate is posted again
- **THEN** macOS shows one notification for the event

### Requirement: Content and attribution
The notification SHALL carry exactly the title and body C10 composed (no agent text, redacted, Simplified Chinese) and SHALL appear as the app: the product name 躬行 and the app icon, not Terminal, `open`, a raw binary name or a generic icon.

#### Scenario: Content passed unchanged
- **WHEN** C10's worker hands the poster a title, body and identifier
- **THEN** the helper's argv carries exactly those three values and nothing else from the core

#### Scenario: Attribution
- **WHEN** a notification posted by the helper is displayed
- **THEN** its source name and icon are the app's, verified by screenshot in the acceptance run

### Requirement: No focus change, no window, no background prompt
Posting SHALL NOT change the frontmost application, SHALL NOT create a window or a Dock tile, and SHALL NOT raise any prompt; the only permission prompt SHALL come from `notifier request` started by the shell while the owner is present (INV-CLOSED-002).

#### Scenario: Frontmost application unchanged
- **WHEN** a notification is posted while another application is frontmost, with the shell closed or open
- **THEN** the frontmost application's bundle id is the same before and after

#### Scenario: No window or Dock tile
- **WHEN** the helper runs
- **THEN** no window becomes visible and no Dock tile appears or bounces

#### Scenario: No prompt from the background
- **WHEN** the helper has never been authorized and the core posts
- **THEN** no prompt appears and the result is `permission_not_determined`

### Requirement: Permission requested from the shell
The shell SHALL expose one Tauri command `notifier_request` that runs the nested helper's `request` mode and returns the resulting state to the WebView; C10's onboarding step SHALL be its only caller. The request SHALL never be awaited by the core or from a background path, because the first prompt blocks until answered (S5 gotcha 3).

#### Scenario: Onboarding approval
- **WHEN** the owner reaches the notification step of onboarding and presses the action that calls `notifier_request`
- **THEN** macOS asks once for the helper id, the owner's answer is returned to the step, and the core's next `notifier status` run records it

#### Scenario: Prompt left open
- **WHEN** the owner leaves the system prompt unanswered
- **THEN** only the onboarding step waits; the core keeps posting attempts returning `permission_not_determined` and the items stay in the count

### Requirement: Helper isolation
The helper SHALL hold no owner token, SHALL open no socket to the core and SHALL read nothing from the control directory; its only inputs are the mode and, for `post`, the identifier, title and body (INV-CLOSED-001). The core, not the helper, reports results.

#### Scenario: Probe
- **WHEN** the helper runs under the sandbox probe from the testkit
- **THEN** it does not open the owner token, does not connect to the owner socket, and reads no file under the control directory

#### Scenario: No owner capability
- **WHEN** the helper's code is scanned
- **THEN** it imports no protocol client and references no owner socket path

### Requirement: Click behavior
Clicking a notification SHALL relaunch the helper (macOS delivers the click to the posting app), which SHALL open the main app by the absolute path of its enclosing bundle and exit. The app SHALL come forward showing the needs-you queue with the oldest open item selected when it can learn that the activation came from a notification; it SHALL NOT answer or resolve anything.

#### Scenario: Click with no shell running
- **WHEN** the owner clicks a notification while the shell is closed
- **THEN** the main app launches, no item changes state, and the helper exits

#### Scenario: Recognized notification activation
- **WHEN** the shell recognizes notification activation and multiple open items remain
- **THEN** it shows the needs-you queue with the oldest open item selected and no item changes state

#### Scenario: Item already handled
- **WHEN** the owner clicks after the item was resolved elsewhere
- **THEN** the app shows the remaining items, or the empty-state poem if none remain

### Requirement: Nested placement verified before use; fallback (b)
Before accepting delivery, the nested helper SHALL be shown on a built product bundle to register its own bundle id and post, and a banner click to relaunch it and open the main app. The owner permits implementation and checks independent of granted permission while these manual checks remain open. If nested placement fails, the apply SHALL stop and the owner SHALL decide on fallback (b), the hidden shell launch of S5 (design D7), specified in a follow-up change, not here.

#### Scenario: Placement verified
- **WHEN** task 1.1 runs on a built bundle
- **THEN** `codesign` reports the helper's identifier as `<bundle id>.notifier`, the nested helper's `status` and `post` work, and `design.md` D1 records "Nested placement: passed" with the evidence

#### Scenario: Placement fails
- **WHEN** the nested helper does not register its own id or cannot post
- **THEN** `design.md` D1 records "Nested placement: failed", no further task is applied, and the decision on fallback (b) goes to the owner

### Requirement: Critical errors
The listed failures SHALL never happen and SHALL be caught by tests or by the acceptance run. Each is a scenario below.

#### Scenario: Duplicate notification
- **WHEN** one event is posted more than once (lease lapse, restart)
- **THEN** one notification is visible, because the identifier is the event's key (INV-NOTIFY-001, INV-NOTIFY-004)

#### Scenario: Poster with owner capability
- **WHEN** the helper runs
- **THEN** it holds no token and has no channel to the core (INV-CLOSED-001)

#### Scenario: Focus stolen, window shown or background prompt
- **WHEN** a notification is posted
- **THEN** no focus change, no window, no Dock tile and no prompt occurs (INV-CLOSED-002)

#### Scenario: Silent drop
- **WHEN** permission is denied or not determined, or the helper is missing, hung or failing
- **THEN** nothing is shown as posted, the candidate carries a recorded result, the item stays in the count, and the shell shows C10's denied banner for the permission cases (INV-CLOSED-003)

#### Scenario: Agent text or secret in a notification
- **WHEN** any notification is posted
- **THEN** its text is exactly C10's composed text (INV-NOTIFY-002, INV-NOTIFY-006)

#### Scenario: Registry test
- **WHEN** the suite runs
- **THEN** every invariant id of this spec is registered and named in a test title

### Requirement: Acceptance metrics
Acceptance SHALL be measured on a built product bundle as counts and rates over at least 20 trials per measure, with the shell closed and with it open but unfocused, never as human time. Baseline context: no notification path exists outside a coordinating session (15 herdr calls in 60 days, `B:lanes.herdr.notificationShowOk`), 3 silent digest failures, 55 manual polls.

#### Scenario: Targets
- **WHEN** the acceptance run completes
- **THEN** the report shows: attribution correct 20 of 20; frontmost application changed 0 of 20; windows or Dock tiles 0 of 20; prompts after the first approval 0 of 20; duplicate notifications 0 of 20 including 20 re-posts of one identifier; candidates without a recorded result 0; helper processes alive after the bound 0; permission rows for the product 1 (the helper id)

#### Scenario: Latency recorded
- **WHEN** the run measures warm time from exec to the notification reaching `usernoted`
- **THEN** the report lists the distribution and its median stays within 1.5 times S5's direct-exec median for the same signing (194 ms authorized self-signed, 149 ms provisional ad hoc); cold starts after a rebuild are reported separately (S5: 680–800 ms to launch)

#### Scenario: Failure injection
- **WHEN** permission is revoked, the helper is removed, and the helper is made to hang, in turn
- **THEN** each case ends with result `permission_denied`, `poster_unavailable` or `poster_timeout` respectively, no retry by the poster, and the item still in the count
