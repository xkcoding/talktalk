# Spec Delta

## Purpose

Defines the surfaces on which the owner dispatches, supervises, answers, accepts and configures engineering work: lanes board, approval card, question card, review and acceptance, merge-waiting, unknown-outcome item and settings. It fixes behaviour, states and data shown, not pixels.

Design status: the approval card is an approved design (`design/screens/approval-card/spec.md`, direction `blend`, states from `design/system/states.md` §6.2). Every other surface cites design D1: the screens are drawn under `design/screens/` (lanes-board, lane-detail, needs-you, review, outcome-unknown, settings; commit 4c486dc) and await the owner's approval at step 05 sign-off; behaviour is locked here, layout is locked by that approval (ADR 0002 G1).

Invariants. Existing: INV-AUTHZ-001 (UI side: no "Allow for task" on tier 3), INV-APPROVAL-001, INV-APPROVAL-002, INV-APPROVAL-003 (consumed), INV-DISPATCH-001, INV-DISPATCH-005, INV-FINAL-001, INV-VERIFY-001, INV-CRED-001, INV-ATTN-001 (consumer side), INV-SHELL-002 to INV-SHELL-004 (C4). New, proposed for the registry through the C0 follow-up:

| ID | Statement | Layer |
|---|---|---|
| INV-SURFACE-001 | Every outcome shown (allowed, denied, accepted, done, unknown) comes from a core projection; the shell shows `sending` until the core reports the acknowledgement and never shows an optimistic outcome. | component |
| INV-SURFACE-002 | The "Allow for task" control does not exist on a tier 3 card (absent, not disabled), and an answer command for tier 3 never carries a task-scope choice. | component |
| INV-SURFACE-003 | `task.accept` carries the displayed `candidateSha` and the ids of the owner-confirmed items; a changed candidate discards the owner's confirmations and shows the new evidence. | component |
| INV-SURFACE-004 | No surface offers a merge control or any command that merges; opening a PR page or the owner's terminal is a core effect requested by command. | lint + component |
| INV-SURFACE-005 | A credential value exists in the WebView only inside the masked input until submit, is cleared on submit, cancel and blur-away, and is never rendered, logged or stored. | component |
| INV-SURFACE-006 | Every attention kind (approval, question, review, merge, unknown_outcome, blocked on owner input, credential) has an in-app answer or action path. | component |

## ADDED Requirements

### Requirement: Lanes board
The shell SHALL show every task as one live row built from the core projection, ordered by the registry priority of its state, with change id, repo, agent, state, reason and elapsed time, and SHALL provide no refresh or poll control. Design: D1 (drawn under `design/screens/`, commit 4c486dc; owner approval at step 05 sign-off).

#### Scenario: Live update without action
- **WHEN** the core publishes a change that moves a task from `running` to `waiting_approval`
- **THEN** the row's state changes in place, the row moves to its priority position, and no owner action was needed

#### Scenario: Ordering and aggregation
- **WHEN** tasks in `awaiting_review`, `running`, `queued` and `done` exist
- **THEN** rows are ordered needs_owner kinds first, then active, queued, success, ended, and the title capsule shows the highest-priority kind

#### Scenario: Row content
- **WHEN** a task is `failed` with reason `tests`
- **THEN** the row shows 失败 with the registry reason text, the change id with middle truncation (full value in tooltip and `aria-label`), and the failure time in absolute form

#### Scenario: No refresh control
- **WHEN** the surface is inspected by keyboard and by the accessibility tree
- **THEN** no control labelled to refresh, reload, update or check progress exists

#### Scenario: Empty and first use
- **WHEN** no task has ever existed, or all tasks are cleared
- **THEN** the module poem 行到水穷处，坐看云起时。 with attribution 王维《终南别业》 shows with at most one primary action (派发), final text per D1

### Requirement: Dispatch sheet
The shell SHALL let the owner dispatch a change by choosing repo, change, agent instance and template, SHALL show the core's preflight result, and SHALL list the template's coverage gaps and injected credentials before sending `task.dispatch`. Design: D1 (drawn under `design/screens/`, commit 4c486dc; owner approval at step 05 sign-off).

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

### Requirement: Lane detail timeline
The shell SHALL show, for one task, its timeline of steps, approval and question cards, verification and fix rounds, and finalize steps, in order, with elapsed time on active items. Design: D1 (drawn under `design/screens/`, commit 4c486dc; owner approval at step 05 sign-off).

#### Scenario: Fix round visible
- **WHEN** verification fails with a code failure and the core starts a fix turn
- **THEN** the timeline shows a failed step turning into a fixed step, the round used and the maximum (for example 1 of 2), and the task stays `running` for the owner

#### Scenario: Long wait
- **WHEN** a step has been active for more than 60 s in view
- **THEN** its glyph stops rotating, elapsed time updates each minute, and a stop control is present

#### Scenario: Open lane
- **WHEN** the owner presses 打开终端 on a lane
- **THEN** the shell sends the open-lane command and shows no embedded terminal; terminal output is never presented as a result

#### Scenario: Cancel
- **WHEN** the owner cancels a running task
- **THEN** the control becomes busy until the core reports `cancelled`, and a committed cancel makes pending approval cards on that task `superseded` as the projection reports

### Requirement: Needs-you section
The shell SHALL show open attention items grouped by kind in one section, SHALL take the count from the core and never compute it, and SHALL show the poem when empty. Design: D1 (drawn under `design/screens/`, commit 4c486dc; owner approval at step 05 sign-off).

#### Scenario: Count from the core
- **WHEN** the core's needs-you count is 3 while the shell holds only 2 rows
- **THEN** the badge shows 3 (the core's value) and the missing row is resolved by the next snapshot

#### Scenario: Empty
- **WHEN** no attention item is open
- **THEN** the poem 闲坐小窗读周易，不知春去几多时。 with attribution 叶采《暮春即事》 shows (final per D1)

#### Scenario: Visible items reported
- **WHEN** a screen shows attention items or their origins
- **THEN** it registers their entity ids with the frame's `registerVisibleItems` (shell-foundation), so the shell's `presence` frame lists them and the core suppresses notifications for items already on screen

#### Scenario: Open from a notification
- **WHEN** a notification for an attention item is activated
- **THEN** the shell opens its origin: approval and question to the lane detail with the card focused, review to the review screen, merge to the merge view, unknown_outcome to the unknown-outcome item, credential to the credentials row; a superseded item opens with its superseded state, not a blank

### Requirement: Approval card
The shell SHALL render each approval as the approved card: header (tier glyph, agent › lane, tier word, time), exact action with one impact line, three actions, details below the actions. Design: approved, `design/screens/approval-card/spec.md` (blend).

#### Scenario: Tier 1 and 2
- **WHEN** an approval of tier 1 (超出范围) or tier 2 (外部) is pending
- **THEN** 允许一次 is the single accent action, 本任务内允许 shows its exact grant (argv, cwd, and content digest for interpreter actions) in the details, and 拒绝 is neutral

#### Scenario: Tier 3 has no task scope
- **WHEN** an approval carries an irreversible, credential or trust-config reason
- **THEN** 本任务内允许 is absent from the DOM, 允许一次 has a destructive style without the accent fill, and the answer command carries no task-scope choice (INV-SURFACE-002)

#### Scenario: Multiple reasons
- **WHEN** an approval has reasons external and credential
- **THEN** the header shows the highest tier as glyph plus one word and the details list every reason as a chip with one line each

#### Scenario: Context completeness
- **WHEN** a card renders
- **THEN** it shows the agent, the lane, the change id, the exact command or file change (wrapping long commands inside the preview, `overflow-wrap: anywhere`) and one factual impact line

#### Scenario: Network request
- **WHEN** the approval action is `network{host, protocol, port}`
- **THEN** the card shows the destination and a note that a grant covers that destination only

### Requirement: Approval answer and receipts
The shell SHALL send the owner's choice with the attention id and show the registry states `sending`, then the outcome the core reports, and SHALL collapse an answered card into a one-line receipt only after the core's acknowledgement.

#### Scenario: Sending and acknowledgement
- **WHEN** the owner chooses 拒绝 with a note
- **THEN** the chosen button keeps its label with a spinner, other controls are disabled, the card has `aria-busy`, and only when the projection reports `denied` does the card collapse to a receipt with glyph, 已拒绝, command, agent, time and the note in quotes (INV-SURFACE-001)

#### Scenario: Slow acknowledgement
- **WHEN** `sending` has lasted 15 s
- **THEN** the label becomes 等待对方确认 from the registry; the shell does not retry or time out locally

#### Scenario: Delivery failed
- **WHEN** the core reports `delivery_failed`
- **THEN** the card shows 未送达 with the registry reason and an owner-only 重试 button that issues a new command; nothing is resent automatically (INV-APPROVAL-003)

#### Scenario: Agent cleared the request
- **WHEN** the projection reports `superseded` before the owner answered
- **THEN** the card is flattened and inert with 已失效 and its reason, the typed note field is discarded, and no command is sent

#### Scenario: Expired
- **WHEN** the projection reports `expired`
- **THEN** the card stays in place, flattened and dimmed, `inert`, with 已过期 and the registry reason and the time; it cannot be re-asked in v1

#### Scenario: Not answerable while stale
- **WHEN** the core is not connected
- **THEN** the three actions are inactive but focusable with the reason, because the card may already have been resolved

### Requirement: Approval queue, keyboard and focus
The shell SHALL show the active approval in full and the others as one-line peeks, SHALL support the proposed keyboard set, and SHALL move focus to the next active card or the receipt after a decision.

#### Scenario: Queue
- **WHEN** three approvals are pending
- **THEN** one card is full, two stacked peeks show agent, lane, action and chip, and the queue is announced as 3 个待审批

#### Scenario: Keyboard
- **WHEN** a card is active
- **THEN** ⌘↩ allows once (retry when delivery failed), ⌥⌘↩ allows for task (ignored on tier 3), ⌘⌫ denies (ignored while typing), ↩ in the note denies with the note, Space toggles details, Esc leaves the note then collapses details, ↑ and ↓ move through the queue

#### Scenario: Focus after a decision
- **WHEN** a card resolves
- **THEN** focus moves to the next active card, else to the receipt; it never falls to `body`

#### Scenario: Accessibility
- **WHEN** a card renders
- **THEN** it is an `article` labelled "agent › lane", a polite live region announces sending, waiting, allowed, denied and not delivered, the failure line has `role="alert"`, and glyphs are `aria-hidden` with the tier word carrying the risk

#### Scenario: One card per request
- **WHEN** the same request appears again after a core restart or journal replay
- **THEN** the projection carries the same attention id and the shell shows one card (INV-APPROVAL-001)

### Requirement: Question card
The shell SHALL render an agent question with its code-enumerated options and a free-text field, its state from the `question` entity (G-18, approved by the owner 2026-12-10), and SHALL send the answer once to the same lane. Design: D1 (`design/screens/needs-you/spec.md`).

#### Scenario: Answer an option
- **WHEN** the owner chooses an option
- **THEN** one `attention.answer` command with that option is sent, the card shows the answer as a quoted receipt with time, and the task row returns to `running` only when the projection says so

#### Scenario: Context
- **WHEN** a question renders
- **THEN** it names agent, lane and change id and quotes the question text exactly as the agent asked

#### Scenario: Question cleared
- **WHEN** the projection reports `question.superseded` (reason `task_ended` or `cleared`)
- **THEN** the card becomes an inert receipt with 已失效 and its reason, and no answer can be sent

#### Scenario: Question sending and acknowledged
- **WHEN** the owner sends an answer
- **THEN** the button keeps its label with a spinner while the projection is `question.sending` (label 等待对方确认 after 15 s from the registry), and the receipt 已回答 appears only when the projection reports `question.answered`

#### Scenario: Question not delivered
- **WHEN** the projection reports `question.delivery_failed` (reason `agent_disconnected`)
- **THEN** the card stays with 未送达 and the reason, and 重新发送 sends one `question.resend` command only on owner action; nothing is resent automatically

### Requirement: Review and acceptance screen
The shell SHALL show, for a task in `awaiting_review`, the checklist, the evidence bundle and the diff of the candidate, and SHALL send acceptance only for the displayed candidate with the owner's confirmations. Design: D1 (drawn under `design/screens/`, commit 4c486dc; owner approval at step 05 sign-off).

#### Scenario: Checklist content
- **WHEN** the evidence has task commands that passed, one that failed, a `manual:` item and a task without a command
- **THEN** each command item shows command, exit code, duration and an expandable redacted tail; the `manual:` item and the task without a command are marked as needing the owner's confirmation, each with a checkbox

#### Scenario: Accept gating
- **WHEN** some confirmation items are unchecked
- **THEN** 验收 is inactive but focusable with the reason 还有 N 项需要你确认, and becomes active when every item is checked

#### Scenario: Tamper flags
- **WHEN** the evidence lists tamper flags (tests removed or skipped, verification commands changed, checkboxes ticked without evidence, files outside the worktree, secret patterns in the diff)
- **THEN** each flag appears above the checklist with its reason and needs its own confirmation before 验收 is active

#### Scenario: Bound candidate
- **WHEN** the owner presses 验收
- **THEN** `task.accept` carries the displayed `candidateSha` and the confirmed item ids (INV-SURFACE-003)

#### Scenario: Candidate changed under the screen
- **WHEN** the projection reports a new candidate or `verifying` while the screen is open
- **THEN** the owner's checkmarks are discarded, the screen shows the new evidence when ready, and a stale accept (typed error `precondition_failed` with `details.reason: stale_candidate`) shows the new state, not an error apology

#### Scenario: Evidence binding shown
- **WHEN** the bundle renders
- **THEN** it shows candidate, head, target short SHAs (full values in tooltip), whether ignored files were reused, counts of denied paths and hosts, and the fix rounds used

#### Scenario: Large diff
- **WHEN** the diff has more than 500 changed lines
- **THEN** it is virtualized with dynamic measurement and scrolling stays responsive (M4)

### Requirement: Send back and discard
The shell SHALL let the owner send a task back to its lane with a note and SHALL require a confirmation dialog to discard unmerged work. Design: D1 (drawn under `design/screens/`, commit 4c486dc; owner approval at step 05 sign-off).

#### Scenario: Send back
- **WHEN** the owner sends back with the note “补上失败用例”
- **THEN** one `task.sendBack` command is sent with the note and the task row shows the projection state that follows (`running`)

#### Scenario: Discard confirmation
- **WHEN** the owner presses 放弃
- **THEN** a dialog restates the change id, branch and unmerged commit count, its button is the verb 放弃任务, Cancel is the default and leading, and dismissing sends nothing

### Requirement: Finalizing and merge-waiting views
The shell SHALL show the finalize steps after acceptance and, in `awaiting_merge`, the PR reference and CI state, and SHALL NOT offer any merge control. Design: D1 (drawn under `design/screens/`, commit 4c486dc; owner approval at step 05 sign-off).

#### Scenario: Finalize steps
- **WHEN** the task is `finalizing`
- **THEN** archive, push and PR-creation steps appear as step rows with their projection states, and a `blocked(merge_conflict)` shows its reason and the lane actions

#### Scenario: Waiting for the owner's merge
- **WHEN** the task is `awaiting_merge`
- **THEN** the view shows the PR number, CI state from the core, and a 打开 PR action that sends the open-PR command; no merge, close or approve control exists (INV-SURFACE-004)

#### Scenario: CI failed
- **WHEN** the task is `awaiting_merge` with reason `ci_failed` (G-15)
- **THEN** the view shows the failure and offers 退回修复, which sends `task.sendBack`; no automatic fix starts

#### Scenario: Merge detected
- **WHEN** the core reports the PR merged and cleanup complete
- **THEN** the row shows 已完成 and no cleanup action exists anywhere

#### Scenario: PR closed unmerged
- **WHEN** the core reports `failed` with reason `pr_closed`
- **THEN** the view shows the reason and offers 重试 and 放弃

### Requirement: Unknown-outcome item
The shell SHALL present `outcome_unknown` with its reason and the three owner actions 查看记录, 标记结果, 重新派发, and SHALL never retry or resolve it automatically. Design: D1 (drawn under `design/screens/`, commit 4c486dc; owner approval at step 05 sign-off).

#### Scenario: Presentation
- **WHEN** a task is `outcome_unknown` with reason `lane_host_lost`, `verify_unclear` or `archive_unconfirmed`
- **THEN** the item shows the unknown glyph and word, the reason text from the registry, any evidence the core attached, and exactly the three actions

#### Scenario: Mark result
- **WHEN** the owner chooses 标记结果
- **THEN** a dialog restates the change and offers 已完成 and 失败 as verb buttons with Cancel as default, and sends `task.resolveUnknown` only on confirmation

#### Scenario: Re-dispatch
- **WHEN** the owner chooses 重新派发
- **THEN** the shell sends the re-dispatch command and shows the new attempt from the projection; the old attempt stays visible as unknown or marked

#### Scenario: No cleanup shown
- **WHEN** the reason is `archive_unconfirmed`
- **THEN** the item states the worktree is kept and offers no cleanup control

### Requirement: Failed, blocked and cancelled presentation
The shell SHALL show `failed`, `blocked` and `cancelled` with their registry reasons and only the actions the registry and the core allow. Design: D1 (drawn under `design/screens/`, commit 4c486dc; owner approval at step 05 sign-off).

#### Scenario: Retry
- **WHEN** a task is `failed`
- **THEN** 重试 is available and sends one command; the shell shows the new attempt from the projection

#### Scenario: Blocked
- **WHEN** a task is `blocked` with reason `dependency`
- **THEN** it shows the reason and no owner action; with reason `owner_input` it shows the question card

### Requirement: Settings for agents
The shell SHALL show each agent instance with its registry readiness, version, pinned versions, approval coverage gaps and isolation status, SHALL let the owner set the binary path, model and the PATH and proxy used for agents, and SHALL require an explicit confirmation to use an untested version. Design: D1 (drawn under `design/screens/`, commit 4c486dc; owner approval at step 05 sign-off).

#### Scenario: Readiness states
- **WHEN** the instance is `not_installed`, `not_logged_in`, `untested` or `ready`
- **THEN** the row shows the registry word and, for the first two, what the owner must do: set a path, or log in with the CLI's own login; the shell never reads agent credentials

#### Scenario: Untested opt-in
- **WHEN** the owner opts in to an untested version
- **THEN** a dialog restates the detected version and the pinned set, its button is the verb 仍然使用, and the choice is sent as one command and shown as the owner's decision

#### Scenario: Coverage gaps
- **WHEN** the adapter declares action classes it cannot gate
- **THEN** each is listed as a gap, never as gated (INV-AUTHZ-008 consumer side)

#### Scenario: Environment
- **WHEN** the owner edits the agent PATH or proxy
- **THEN** the change is saved through the settings command and the page states it applies to lanes started afterwards

### Requirement: Settings for repo templates
The shell SHALL let the owner edit, per repo and kind, the mandate template the core instantiates: worktree root, default instance, default checks, exec allow and deny lists, network hosts and methods, read and write paths, credential injection list and budgets, and SHALL show the core's validation. Design: D1 (drawn under `design/screens/`, commit 4c486dc; owner approval at step 05 sign-off).

#### Scenario: Budget limit
- **WHEN** the owner sets fix rounds to 3
- **THEN** the field is limited to 2 and shows why; the core also rejects values above 2 (INV-DISPATCH-006)

#### Scenario: Interpreter in the prefix list
- **WHEN** the owner adds `bun` or `python` to the prefix allowlist
- **THEN** the core's rejection is shown as the cause (interpreters are never auto-approved by prefix) and the entry is not saved

#### Scenario: External effects not editable
- **WHEN** the template is shown
- **THEN** external effects (push, merge, send) appear as always owner-decided and have no input

#### Scenario: Credential injection
- **WHEN** the owner lists a credential ref for injection
- **THEN** a confirmation (tier 3) restates the name and the environment variable it will be passed as, the list is shown on every dispatch sheet, and each entry is revocable

#### Scenario: Versioning
- **WHEN** a template is saved
- **THEN** it becomes a new version and the page states that running tasks keep the version they started with

### Requirement: Settings for credentials
The shell SHALL show credential references and their registry states, SHALL accept a value only in a masked field sent once, and SHALL require an alert confirmation to remove one. Design: D1 (drawn under `design/screens/`, commit 4c486dc; owner approval at step 05 sign-off).

#### Scenario: States
- **WHEN** credentials are `not_set`, `checking`, `valid`, `invalid` or `keychain_denied`
- **THEN** each row shows the registry word, `invalid` raises a needs-you item, and `keychain_denied` shows the D1 permission block with the instruction to allow 躬行核心 in Keychain Access (no button and no core command; banner versus rows is an open owner question, `design/screens/settings/spec.md` question 3)

#### Scenario: Entering a value
- **WHEN** the owner submits a value
- **THEN** it is sent in one command, the input is cleared at once, no copy remains in WebView state, console or logs, and the row shows only the state (INV-SURFACE-005)

#### Scenario: Never shown back
- **WHEN** a credential exists
- **THEN** no control reveals or copies its value

#### Scenario: Remove
- **WHEN** the owner removes a credential
- **THEN** an alert restates the reference and its dependents, its button is 删除, Cancel is default and leading, and nothing is sent on dismiss

### Requirement: State coverage and degraded behaviour
Every work surface SHALL define the data states of `design/system/states.md` §1 and the stale and offline behaviour of the frame, drawn or marked `n/a` with a reason in its screen checklist.

#### Scenario: Partial data
- **WHEN** the evidence for a task failed to load but the task row loaded
- **THEN** the row renders, the evidence region shows an inline error with cause and next step, counts that cannot be trusted are hidden, and no empty state replaces owner content

#### Scenario: Stale
- **WHEN** the core is not connected
- **THEN** every work surface shows `更新于 hh:mm`, keeps its content readable, and every action that sends a command is inactive but focusable with its reason

#### Scenario: Reduced motion and dark
- **WHEN** baselines render each surface state in light, dark and reduced motion
- **THEN** they match the committed baselines and meet the contrast gate

### Requirement: Critical errors
The following SHALL never happen, and the listed checks SHALL always catch them.

#### Scenario: Outcome shown that the core did not report
- **WHEN** a card or row shows allowed, denied, accepted or done
- **THEN** the same state exists in the projection; tests assert no optimistic receipt (INV-SURFACE-001)

#### Scenario: Allow for task on tier 3
- **WHEN** a tier 3 card renders
- **THEN** the control is absent and the command cannot carry a task scope (INV-SURFACE-002)

#### Scenario: Acceptance of something not shown
- **WHEN** an accept is sent
- **THEN** its `candidateSha` equals the displayed one and every required item is confirmed; otherwise the core rejects and the screen shows the new state (INV-SURFACE-003)

#### Scenario: Merge control or automatic retry
- **WHEN** the UI is scanned for commands it can send
- **THEN** none merges, none retries an undelivered answer automatically, and none retries an unknown outcome (INV-SURFACE-004, INV-APPROVAL-003)

#### Scenario: Secret rendered
- **WHEN** evidence tails, the diff and settings are scanned for the canary credential used in tests
- **THEN** the canary never appears in the DOM, the console or any stored value (INV-SURFACE-005)

#### Scenario: Question reaching no one or twice
- **WHEN** an attention item is open
- **THEN** exactly one in-app path answers it and exactly one card or item shows it (INV-SURFACE-006, INV-APPROVAL-001)

#### Scenario: Uncertain decisions go to the owner
- **WHEN** the shell cannot tell whether an answer was delivered or what the outcome of a task was
- **THEN** it shows the core's unknown or delivery-failed state and offers owner actions only; it applies no default and no automatic retry

### Requirement: Acceptance metrics
The surfaces SHALL meet measurable targets, counted not timed. Authorization scope: every decision is the owner's; the shell sends them, the core re-checks the origin. Baseline fields refer to `scripts/baseline/out/baseline.json`.

#### Scenario: No polling surface
- **WHEN** the accessibility tree of every surface is enumerated
- **THEN** refresh or poll controls number 0 (baseline: `statusPolls.ownerFreeTextProgressAsks` 55, `statusPolls.scheduledStatusCommands` 637)

#### Scenario: Every decision answerable in-app
- **WHEN** one fixture per attention kind is rendered
- **THEN** 7 of 7 kinds (approval, question, review, merge, unknown_outcome, blocked on owner input, credential) have an answer or action path (baseline: `relays.decisionRelays` 42 relayed by hand)

#### Scenario: Context on every question
- **WHEN** the approval and question fixtures render, including the longest agent, lane and change names in the fixtures
- **THEN** 100% show agent, lane, change id and exact action or question (baseline: questions delivered without lane context unknown, `current-state.md` §3)

#### Scenario: One card per request
- **WHEN** replay fixtures deliver the same request 3 times
- **THEN** cards shown for it number exactly 1 (baseline: `repeatedQuestions.repeatAsksWithinSameLane` 7)

#### Scenario: Owner actions per accepted change
- **WHEN** the golden journey U1 (C16) completes
- **THEN** owner actions in-app are dispatch, answers to raised items, confirmations and one accept; cleanup actions are 0 and merge-approval messages are 0 (baseline: `cleanup.ownerCleanupAsks` 19, `cleanup.ownerMergeApprovalsInDispatchSessions` 38)

#### Scenario: State coverage and gates
- **WHEN** `bun run check` runs
- **THEN** screen-checklist coverage is 100% of rows drawn or `n/a` with a reason, contrast failures 0, lint violations 0, and baselines exist in light, dark and reduced motion for every state in this spec
