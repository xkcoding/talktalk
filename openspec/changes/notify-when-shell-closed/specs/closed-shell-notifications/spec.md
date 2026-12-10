# Spec Delta: closed-shell-notifications

## Purpose

Posts a pending notification candidate as the app when the shell is not running, under the same
claim, content and one-per-event rules as the open-shell path of the attention capability, so a
decision or result reaches the owner even with no window open.

Invariants: new INV-CLOSED-001..003. Referenced: INV-NOTIFY-001, -002, -004, -005, -006 (C10),
INV-ATTN-001 (C10), INV-TRANSPORT-001 (C5), INV-CRED-001 (C3), INV-SEC-001 (C7).

The mechanism is chosen by spike S5 between path (b), a hidden shell launch, and path (d), a notifier
helper app. Requirements without a path label apply to both. Requirements labelled "Path (b)" or
"Path (d)" apply only to the path the S5 report selects, recorded in `design.md` D1; the labelled
requirements of the other path are removed in the first apply task.

## ADDED Requirements

### Requirement: Closed-shell trigger
When a notification candidate is `pending` and no shell client is connected to the owner socket, the core SHALL wait a short grace period for a shell to claim it, then act as poster `closed-shell`: claim the candidate through C10's protocol and invoke the selected path. It SHALL NOT act when a shell is connected, when the candidate has expired, or when it is already claimed or posted.

#### Scenario: Shell closed
- **WHEN** a candidate for `task.awaiting_review` is created and no shell is connected after the grace period
- **THEN** the core claims it as `closed-shell` and invokes the selected path once

#### Scenario: Shell connects during the grace period
- **WHEN** a shell connects and claims the candidate before the grace period ends
- **THEN** the closed-shell notifier does nothing

#### Scenario: Entity already left the state
- **WHEN** the owner accepted the task through another surface before the grace period ended
- **THEN** the candidate is `expired` and nothing is posted

#### Scenario: Shell running but disconnected
- **WHEN** the shell process is running but reconnecting and the grace period passes
- **THEN** the notifier may claim the candidate and the path is invoked; the shell's later claim of the same candidate fails and posts nothing

### Requirement: One poster per candidate across both paths
The closed-shell notifier SHALL use only the claim protocol of C10 and SHALL post a candidate only after its own successful claim (INV-NOTIFY-004, INV-CLOSED-003). A candidate posted by either poster SHALL NOT be posted again by the other, including after the shell starts.

#### Scenario: Race with a starting shell
- **WHEN** the shell starts at the same instant the notifier claims
- **THEN** exactly one claim succeeds and exactly one notification is visible

#### Scenario: Shell starts after a closed-shell post
- **WHEN** the shell opens after the notifier posted
- **THEN** its snapshot shows `posted` and it posts nothing for that event

#### Scenario: Lease lapse
- **WHEN** the notifier's claim lapses without a result
- **THEN** the candidate returns to `pending`, a later post reuses the same notification identifier so macOS replaces rather than duplicates, and the count of attempts is bounded

### Requirement: Content and attribution
The notification SHALL carry the title and body composed by C10's content rules (no agent text, redacted, Simplified Chinese) and SHALL appear as the app: name 躬行 and the app icon, not Terminal, `open`, a helper's raw binary name or a generic icon.

#### Scenario: Same content as the shell path
- **WHEN** the same candidate is composed for the shell path and the closed-shell path
- **THEN** title, body and identifier are identical

#### Scenario: Attribution
- **WHEN** a closed-shell notification is displayed
- **THEN** its source name and icon are the app's, verified by screenshot in the S5-chosen path's acceptance run

### Requirement: No focus change, no window, no extra prompt
Posting with the shell closed SHALL NOT change the frontmost application, SHALL NOT create or show a window, SHALL NOT bounce the Dock icon, and SHALL NOT raise any macOS prompt after the one-time notification permission approval (INV-CLOSED-002).

#### Scenario: Frontmost application unchanged
- **WHEN** a closed-shell notification is posted while another application is frontmost
- **THEN** the frontmost application's bundle id is the same before and after

#### Scenario: No window
- **WHEN** the path runs
- **THEN** no window of the app becomes visible and no Dock icon appears or bounces during or after

#### Scenario: Prompts
- **WHEN** the path has been approved once and runs again 20 times
- **THEN** no permission, Gatekeeper, firewall or other system prompt appears

#### Scenario: First use
- **WHEN** the path posts for the first time after install
- **THEN** macOS asks for notification permission once, and the owner's approval is recorded as the app's permission state

### Requirement: Permission denied or notifications unavailable
When the notification permission is denied, or posting fails for any reason, the notifier SHALL record a reason on the candidate and SHALL NOT drop it silently, SHALL NOT retry beyond a fixed bound, and SHALL leave the item in the needs-you count. The next time the shell opens it SHALL show the permission-denied banner of C10.

#### Scenario: Permission denied
- **WHEN** the system reports denied permission
- **THEN** the candidate shows reason `permission_denied`, no retry loop starts, and the count includes the item

#### Scenario: Path executable missing or altered
- **WHEN** the selected executable is missing, or its bundle identifier or signature does not match the app's
- **THEN** it is not run, the candidate shows reason `poster_unavailable`, and the failure is logged without text from the candidate

#### Scenario: Bounded attempts
- **WHEN** posting fails three times for one candidate
- **THEN** no fourth attempt is made automatically and the candidate keeps its recorded reason

### Requirement: Poster process lifetime
The process started for a post SHALL exit after reporting its result, or after a fixed idle bound if the result cannot be reported, and SHALL NOT remain resident or restart itself.

#### Scenario: Normal exit
- **WHEN** a post completes
- **THEN** the started process has exited within the bound and no process of the path remains

#### Scenario: Hung start
- **WHEN** the started process does not report within the bound
- **THEN** the core ends it, records `poster_timeout`, and does not start another for that attempt

### Requirement: Click behavior
Clicking a closed-shell notification SHALL bring the app forward showing the needs-you queue with the oldest open item selected. It SHALL NOT answer or resolve anything.

#### Scenario: Click with no shell running
- **WHEN** the owner clicks the notification
- **THEN** the app launches or comes forward showing the queue, and no item changes state

#### Scenario: Item already handled
- **WHEN** the owner clicks after the item was resolved elsewhere
- **THEN** the queue shows the remaining items and the empty-state poem if none remain

### Requirement: Path (b) hidden shell launch
Under path (b) the core SHALL start the shell with `/usr/bin/open -g -j` on the app bundle derived from its own executable path, passing a notify-only argument. In notify-only mode the shell SHALL create no visible window, SHALL send only the claim and report commands, SHALL post, and SHALL exit when no claim is pending and no owner interaction has occurred (INV-CLOSED-002).

#### Scenario: Notify-only launch
- **WHEN** the core launches the shell in notify-only mode
- **THEN** the shell connects, posts the claimed candidate, reports `posted`, and exits within the bound with no window created

#### Scenario: Restricted commands
- **WHEN** a notify-only shell attempts any owner command other than claim and report
- **THEN** the command is not sent

#### Scenario: Owner opens the app meanwhile
- **WHEN** the owner activates the app while it runs in notify-only mode
- **THEN** it becomes a normal shell and does not exit on its own

#### Scenario: App already running
- **WHEN** the shell is already running when `open` is invoked
- **THEN** no second instance starts and the normal shell path handles the candidate

### Requirement: Path (d) notifier helper app
Under path (d) the bundle SHALL contain a helper application with its own bundle identifier, signed with the app's identity, that receives a title, a body and an identifier, posts one notification and exits. It SHALL hold no owner token, open no socket to the core, and read nothing from the control directory (INV-CLOSED-001). The core, not the helper, reports the result to C10.

#### Scenario: Post through the helper
- **WHEN** the core runs the helper for a claimed candidate
- **THEN** one notification appears attributed to the app and the helper exits with a status the core maps to `posted` or a reason

#### Scenario: Helper isolation
- **WHEN** the helper is run under a probe
- **THEN** it cannot read the owner token, cannot connect to the owner socket, and its inputs are limited to the three fields

#### Scenario: Helper permission
- **WHEN** the helper posts for the first time
- **THEN** the permission request names the app, and after approval later posts raise no prompt

#### Scenario: Click through the helper
- **WHEN** the owner clicks a notification posted by the helper while no shell runs
- **THEN** the main app is launched to the queue

### Requirement: Critical errors
The listed failures SHALL never happen and SHALL be caught by tests or by the S5 acceptance run. Each is a scenario below.

#### Scenario: Duplicate notification
- **WHEN** the shell and the closed-shell notifier both act on one event
- **THEN** one notification is visible (INV-NOTIFY-001, INV-NOTIFY-004, INV-CLOSED-003)

#### Scenario: Poster with owner capability
- **WHEN** a closed-shell poster runs
- **THEN** it can send no owner command beyond claim and report (INV-CLOSED-001, INV-CLOSED-002)

#### Scenario: Focus stolen or window shown
- **WHEN** a closed-shell notification is posted
- **THEN** no focus change and no window occurs (INV-CLOSED-002)

#### Scenario: Silent drop
- **WHEN** posting is impossible
- **THEN** the candidate carries a recorded reason and the item is in the count

#### Scenario: Agent text or secret in a notification
- **WHEN** any closed-shell notification is composed
- **THEN** it passes the same content rules as the shell path (INV-NOTIFY-002, INV-NOTIFY-006)

#### Scenario: Registry test
- **WHEN** the suite runs
- **THEN** every invariant id of this spec is registered and named in a test title

### Requirement: Path selection per S5
The selected path SHALL be the one the S5 report marks as passing its criteria: an app-attributed notification with no focus change and no extra prompt after the first approval. If both pass, path (b) SHALL be chosen unless S5 shows a measured difference in attribution, prompts or focus favouring (d). If neither passes, this change SHALL NOT be applied and the owner SHALL be told that a closed shell means the notification waits.

#### Scenario: Recorded choice
- **WHEN** the first apply task completes
- **THEN** `design.md` D1 names the chosen path with the S5 report section, and the tasks and requirements of the other path are removed

#### Scenario: Neither path passes
- **WHEN** the S5 report lists no passing option
- **THEN** the apply stops at the first task and the open question goes to the owner

### Requirement: Acceptance metrics
Acceptance SHALL be measured on at least 20 trials per measure with the shell closed, as counts and rates, never as human time. Baseline context: no notification path exists outside a coordinating session (15 herdr calls in 60 days), 3 silent digest failures, 55 manual polls.

#### Scenario: Targets
- **WHEN** the acceptance run completes on the chosen path
- **THEN** the report shows: attribution correct 20 of 20; frontmost application changed 0 of 20; windows created 0 of 20; extra prompts after the first approval 0 of 20; duplicate notifications 0 of 20 including 20 shell-start races; candidates left pending without a recorded reason 0; processes of the path alive after the bound 0

#### Scenario: Latency recorded
- **WHEN** the same run measures the time from candidate commit to visible notification
- **THEN** the report lists the distribution and it stays within 1.5 times the p95 recorded in the S5 report

#### Scenario: Failure injection
- **WHEN** permission is revoked, the executable is removed, and the Mac's notifications are blocked in turn
- **THEN** each case ends with a recorded reason, a bounded number of attempts, and the item still in the count
