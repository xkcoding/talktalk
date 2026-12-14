## MODIFIED Requirements

### Requirement: Dispatch sheet
The shell SHALL let the owner dispatch a change by choosing repo, change, agent instance and template, SHALL show the core's preflight result, and SHALL list the template's coverage gaps and injected credentials before sending `task.dispatch`. The changes offered SHALL be exactly the dispatchable changes the core's `repos` projection lists for the selected repo (provided by `core-repo-onboarding`); the shell SHALL NOT invent, remember or carry over a change id from another repo. The 任务 board SHALL show 派发 exactly when some repo lists a change. Design: D1 (drawn under `design/screens/`, commit 4c486dc; 派发 on the board confirmed by the owner 2026-12-14).

#### Scenario: Preflight refusal
- **WHEN** the core refuses a change (fails `openspec validate --strict`, no ready instance, or an active lane exists for the change)
- **THEN** the sheet shows the typed reason from the core in one or two sentences and the dispatch button stays inactive but focusable with that reason

#### Scenario: Coverage gaps and credentials on the card
- **WHEN** the selected template lists action classes the agent cannot gate or credential refs to inject
- **THEN** the sheet lists each gap and each credential name (never a value) before the dispatch button becomes active

#### Scenario: First dispatch to a repo
- **WHEN** the repo has no confirmed default checks
- **THEN** the sheet lists the core's detected checks, requires the owner to confirm them once, and saves the confirmation into the template

#### Scenario: One command
- **WHEN** the owner presses dispatch
- **THEN** exactly one `task.dispatch` command with one `commandId` is sent and the new row appears from the projection, not from local state

#### Scenario: Changes follow the selected repo
- **WHEN** the projection lists `add-greeting` for repo A and `fix-typo` for repo B, and the owner switches the sheet from repo A to repo B
- **THEN** the change list shows only `fix-typo`, the selected change becomes `fix-typo`, and a dispatch sends `repoId` B with `changeId` `fix-typo` and `kind` `change`

#### Scenario: Dispatch entry in the production shell
- **WHEN** the production shell runs over the owner channel and the projection lists at least one change
- **THEN** the 任务 board shows 派发, which opens the sheet, and pressing dispatch sends exactly one `task.dispatch`

#### Scenario: Nothing to dispatch
- **WHEN** the projection lists no change for any repo
- **THEN** no 派发 control exists on the board and no `task.dispatch` can be sent

### Requirement: Needs-you section
The shell SHALL show open attention items grouped by kind in one section, SHALL take the count from the core and never compute it, SHALL show the poem when no item is open, and SHALL mark at most one item as the active item (D1 `design/screens/needs-you/spec.md` anatomy 3: ink bar and `aria-current`). Design: D1 (drawn under `design/screens/`, commit 4c486dc; owner approval at step 05 sign-off).

#### Scenario: Count from the core
- **WHEN** the core's needs-you count is 3 while the shell holds only 2 rows
- **THEN** the badge shows 3 (the core's value) and the missing row is resolved by the next snapshot

#### Scenario: Empty
- **WHEN** no attention item is `open`, including when the topic still holds `answered` or `superseded` items
- **THEN** only the poem 闲坐小窗读周易，不知春去几多时。 with attribution 叶采《暮春即事》 shows (final per D1): answered and superseded receipts are not listed, no item is active, and no count is shown

#### Scenario: Visible items reported
- **WHEN** a screen shows attention items or their origins
- **THEN** it registers their entity ids with the frame's `registerVisibleItems` (shell-foundation), so the shell's `presence` frame lists them and the core suppresses notifications for items already on screen

#### Scenario: Open an item's origin
- **WHEN** the owner presses an item's action in the section
- **THEN** the shell opens its origin: approval and question to the lane detail with the card focused, review to the review screen, merge to the merge view, unknown_outcome to the unknown-outcome item, credential to the credentials row; a superseded item opens with its superseded state, not a blank

#### Scenario: Open from a notification
- **WHEN** the shell receives the recognised notification activation signal
- **THEN** it behaves as the requirement "Notification activation" states: the section shows with its oldest open item active, and no item changes state

#### Scenario: Active item follows focus
- **WHEN** an item is active and the owner moves focus into another open item
- **THEN** the item holding focus becomes the active item and the previous one loses the ink bar and `aria-current`; resolved items never become active

## ADDED Requirements

### Requirement: Live shell composition
The production shell SHALL compose the work surfaces with one owner-channel client, one visible-subjects registry and one notification controller, SHALL pass the registry to every work surface that shows attention items or their origins, and SHALL report window focus and registered subjects to the core in `presence` frames. Presence is a report, not a decision; the core decides suppression (C10).

#### Scenario: Focused with an item on screen
- **WHEN** the window is focused, the core is connected, and 等你处理 shows an open approval for task T
- **THEN** a `presence` frame with `focused: true` is sent whose `visible` list contains `{entity: task, id: T}` and the approval subject, so the core suppresses the notification for that item

#### Scenario: Window loses focus
- **WHEN** the window is blurred while the same item stays on screen
- **THEN** a `presence` frame with `focused: false` is sent, so the core posts the notification

#### Scenario: Window hidden
- **WHEN** the window is hidden (the native window reports not focused)
- **THEN** the latest `presence` frame has `focused: false`, and the periodic refresh keeps reporting `focused: false` until the window is focused again

#### Scenario: Leaving a screen releases its subjects
- **WHEN** the owner switches from 等你处理 to 设置
- **THEN** the next `presence` frame no longer lists the subjects that only 等你处理 registered

#### Scenario: Disconnected
- **WHEN** the core is not connected
- **THEN** no `presence` frame is sent, and the current presence is sent once the connection and its snapshots are back (C10 controller behaviour)

#### Scenario: One controller
- **WHEN** the production shell has run for any length of time
- **THEN** exactly one notification controller and one visible-subjects registry exist for the shell session, and the onboarding check build (`VITE_NOTIFIER_ONBOARDING=1`) keeps its own separate composition unchanged

### Requirement: Notification activation
On the recognised notification activation signal (design D4) the shell SHALL show the 等你处理 list, SHALL make the oldest `open` attention item (earliest `since`, ties by id) the active item with focus, and SHALL send no command; with no open item it SHALL show the empty state. Activation decides nothing: every answer, accept or resolution remains an owner action.

#### Scenario: Several open items
- **WHEN** the signal arrives while the owner is on 任务 in a task's lane detail, and three open items exist with `since` 10:02 (review), 10:05 (approval) and 10:09 (question)
- **THEN** 等你处理 is the selected destination, its list shows, the 10:02 item has `aria-current` and focus, and the owner channel carries 0 `command` frames caused by the activation

#### Scenario: Activation before the snapshot
- **WHEN** the signal arrives before the first `attention` snapshot after connecting
- **THEN** 等你处理 shows at once, and the oldest open item becomes active once that snapshot is applied, exactly once for that signal

#### Scenario: Item already handled
- **WHEN** the signal arrives and every attention item is `answered` or `superseded`
- **THEN** 等你处理 shows the empty-state poem, no item is active, and no command is sent

#### Scenario: Cold launch handshake
- **WHEN** the native side fired the activation before the shell registered its listener
- **THEN** the shell emits `notification-activation-ready` exactly once after its listener is registered, and the re-emitted activation is applied exactly once; without that ready emission nothing navigates and no command is sent

#### Scenario: Ordinary launch
- **WHEN** the shell starts without the signal, or receives an event with any other name
- **THEN** navigation, selection and focus behave exactly as without this change

#### Scenario: Repeated signal
- **WHEN** a second signal arrives after the owner answered the previously active item
- **THEN** the current oldest open item becomes active; nothing is re-sent and no receipt changes

#### Scenario: Reduced motion
- **WHEN** the system prefers reduced motion
- **THEN** the destination change, the scroll into view and the active-item ink bar appear without translate or scale animation (M1, M5)

### Requirement: Critical errors of composition and activation
The following SHALL never happen, and the listed checks SHALL always catch them.

#### Scenario: Activation sends or changes something
- **WHEN** the activation Playwright tests record every frame the shell sends
- **THEN** no `command` frame is sent between the signal and the next owner input, and every attention item's state is unchanged

#### Scenario: Presence claims focus the window does not have
- **WHEN** the presence tests blur or hide the window
- **THEN** no later `presence` frame reports `focused: true` until a focus event arrives, because a false `true` would suppress a notification the owner needs (INV-NOTIFY-001)

#### Scenario: Dispatch of a change the source did not list
- **WHEN** the dispatch tests switch repos and press dispatch
- **THEN** the sent `changeId` is always one the projection listed for the sent `repoId`

#### Scenario: Activation payload treated as instruction
- **WHEN** the recognised event carries a payload (an id, a URL or a command name)
- **THEN** the shell ignores the payload and behaves as for an empty signal
