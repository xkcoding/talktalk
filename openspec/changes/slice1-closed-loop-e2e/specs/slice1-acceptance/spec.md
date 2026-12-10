# Spec Delta

## Purpose

Defines the Slice 1 exit bar: how the core boots as one product, the golden journeys for U1 and U2 (with crash, restart and unknown-outcome variants), an opt-in real-Codex contract run, the metrics measured against the 60-day baseline, the evidence the owner sees, and the rule that decides when Slice 1 is done.

Invariants. Existing ones are asserted by name inside the journeys (INV-DISPATCH-001, -002, -003, -005, -006, -007; INV-APPROVAL-001 to -004; INV-AUTHZ-001, -002; INV-OUTBOX-002; INV-SEC-001; INV-VERIFY-001; INV-FINAL-001; INV-CRED-001; INV-ATTN-001; INV-NOTIFY-001; INV-SHELL-002; INV-SURFACE-001 to -006). New, proposed for the registry through the C0 follow-up:

| ID | Statement | Layer |
|---|---|---|
| INV-SLICE1-001 | A default journey run never touches the real HOME, real Keychain, real agent CLIs or a non-loopback network; any attempt fails the run. | e2e |
| INV-SLICE1-002 | During journey U1 the owner-channel command log contains only decision commands from a fixed list, and the UI exposes no control outside it: zero status interactions. | e2e |
| INV-SLICE1-003 | talktalk never merges: the fake forge's merge entry point is called 0 times in every journey. | e2e |
| INV-SLICE1-004 | The production core binary contains no control socket, failpoint table or fake port; only the e2e flavour does. | build check |
| INV-SLICE1-005 | Journey metrics are computed from the owner-channel command log, the audit log and the call logs of the fake agent, forge and notifier, never from the shell's own claims. | e2e |

## ADDED Requirements

### Requirement: Module registration
`apps/core/src/modules.ts` SHALL register every Slice 1 core module with its dependencies and effect executors, start them in dependency order, run recovery before the core reports ready, and fail closed on any gap.

#### Scenario: Boot order and readiness
- **WHEN** the compiled core starts
- **THEN** the store opens first, recovery runs after all modules are started, the transports accept owner connections only after recovery completes, and `welcome` is never sent before then

#### Scenario: Ports between peers are wired here
- **WHEN** `modules.ts` builds the module graph
- **THEN** it connects core-transport's presence delivery to attention's `PresenceSink`, the closed-shell `NotificationPoster` to attention, and lane-host's lane control port implementation to the Codex adapter, and boot fails closed if any of them is missing

#### Scenario: Every effect has one executor
- **WHEN** the registry is checked at startup
- **THEN** every outbox effect type declared by any module has exactly one registered executor; a missing or duplicate executor aborts startup with a typed error naming the effect type

#### Scenario: Dependency cycle or missing dependency
- **WHEN** a module depends on one that is not registered, or the graph has a cycle
- **THEN** startup aborts before any listener opens

#### Scenario: Lane host does not load modules
- **WHEN** the binary is started with the `lane-host` subcommand
- **THEN** it loads only the lane host code and no core module

### Requirement: Journey harness and isolation
Journeys SHALL run the compiled core in an e2e flavour with a temp HOME, short temp paths, a controllable clock and a control socket, and SHALL fail on any attempt to leave isolation.

#### Scenario: Isolation fails closed
- **WHEN** any process started by a journey touches the real HOME, `~/.codex`, the real Keychain, a real agent CLI or a non-loopback host
- **THEN** the run fails with the guard's violation log (INV-SLICE1-001)

#### Scenario: Short paths
- **WHEN** the harness allocates its root
- **THEN** the owner socket path is under 104 bytes, and a longer path fails the harness with an explicit message rather than a flaky connect error

#### Scenario: Controllable time
- **WHEN** a journey needs to pass the quiescence sample interval, an approval expiry or a 15 s label
- **THEN** it advances the core's injected clock through the control socket and the page's clock with Playwright's fake timers; no journey sleeps or polls

#### Scenario: Flavours are separate
- **WHEN** the production core is compiled
- **THEN** a build check finds no control socket path, failpoint names or fake ports in the binary, while the e2e flavour has them (INV-SLICE1-004)

#### Scenario: Shell in the loop
- **WHEN** a journey drives the UI
- **THEN** the Vite production build of the shell runs in Playwright WebKit with a shim that stands in for the Rust host and speaks the same C0 frames to the real compiled core's owner socket; commands and frames are logged for the metrics

### Requirement: Fake agent, forge and repository
Journeys SHALL use a scripted fake Codex run inside the real lane sandbox profile, a fake forge command, a local bare git remote and a fixture repository, each logging every call.

#### Scenario: Fake Codex fidelity
- **WHEN** a scenario script runs
- **THEN** the fake emits the documented Codex app-server message order for commands, file changes and requests (`item/started`, request, `serverRequest/resolved`, `item/completed`), writes the scripted files into its worktree, and records every response it receives with the JSON-RPC id

#### Scenario: Fake forge
- **WHEN** the core creates or queries a pull request
- **THEN** the fake forge records the call, returns a PR number and URL, lets the harness set CI state and merged state, and fails the run if a merge command is ever invoked (INV-SLICE1-003)

#### Scenario: Fixture change
- **WHEN** the fixture repository is created
- **THEN** it holds an OpenSpec change `add-greeting` whose tasks are two commands, one prose task without a command and one `manual:` task, with a remote `origin` that is a local bare repository

### Requirement: Journey U1 happy path with an automatic fix
The journey SHALL dispatch a change from the shell to the fake Codex and carry it to done with the owner acting only on decisions and never polling.

#### Scenario: Dispatch to review
- **WHEN** the owner dispatches `add-greeting` to the Codex instance from the dispatch sheet
- **THEN** one lane appears as `running` from the projection; the fake agent makes 12 in-scope command requests that are auto-allowed with audit rows naming the rule id; the owner sees no card for them

#### Scenario: Rework detected and fixed
- **WHEN** the first candidate fails the repo's test command
- **THEN** verification reports a code failure, exactly one fix turn with the failure evidence is sent to the same session, the timeline shows the failed step becoming fixed (1 of 2), the second candidate passes, and the task reaches `awaiting_review` with one notification candidate

#### Scenario: Owner reviews and accepts
- **WHEN** the owner opens the review screen
- **THEN** it lists two passing command items, one "needs owner review" item and one `manual:` item, the candidate and target SHAs and zero tamper flags; 验收 is inactive until both owner items are confirmed; accepting sends one command carrying the displayed candidate

#### Scenario: Finalize without the owner
- **WHEN** the owner accepts
- **THEN** the change is archived and committed on `change/add-greeting`, the branch is pushed once, exactly one PR exists on the fake forge, the task is `awaiting_merge` with one notification candidate when CI is set green, and the shell shows no merge control

#### Scenario: Merge and cleanup
- **WHEN** the harness marks the PR merged on the fake forge (the owner's merge on GitHub)
- **THEN** the core removes the worktree, deletes the local branch with `-d`, stops the lane host, and the task becomes `done`; the owner performs no cleanup action and the repo holds the archived change

#### Scenario: Owner never polls
- **WHEN** the owner-channel command log and the UI interactions of the journey are listed
- **THEN** they are exactly: dispatch, two confirmations, accept; zero status interactions and zero refresh controls existed (INV-SLICE1-002)

### Requirement: Journey U1 rework limit and retry
The journey SHALL show that automatic fixing stops after two rounds, that the owner then sees one failed item, and that retry is an explicit owner act creating a new generation.

#### Scenario: Two rounds then failed
- **WHEN** the fake agent's fix turns do not repair the failure
- **THEN** exactly two fix turns are sent, the third verification failure moves the task to `failed` with reason `tests`, one notification candidate is produced, and no third fix turn is ever sent (INV-DISPATCH-006)

#### Scenario: Retry creates generation 2
- **WHEN** the owner presses 重试
- **THEN** a new attempt with generation 2 starts in a new worktree and branch with the `-g2` suffix, the old worktree is kept, and events carrying generation 1 are rejected and audited (INV-DISPATCH-002)

### Requirement: Journey U1 tamper and agent self-report
The journey SHALL prove that an agent's claim never marks a task done and that tampering is flagged for the owner.

#### Scenario: Ready claim with failing evidence
- **WHEN** the fake agent calls `tt report ready` while a verification command fails
- **THEN** the task is never `done` or `awaiting_review` on that claim; verification runs on the quiescent candidate and its result decides (INV-DISPATCH-001)

#### Scenario: Tamper flags
- **WHEN** the candidate deletes a test, ticks a `tasks.md` checkbox without passing evidence and changes a verification command
- **THEN** the review screen shows each flag above the checklist and 验收 needs a confirmation for each; the owner sends the task back with a note and the agent restores the test

#### Scenario: Secret in the diff
- **WHEN** the candidate adds a string equal to the injected canary credential
- **THEN** the evidence flags it, the value is redacted in the evidence tail and the PR body, and the task cannot pass without the owner's review

### Requirement: Journey U2 approvals
The journey SHALL show that each agent request reaches the owner once, in context, and that the answer returns to the right lane exactly once.

#### Scenario: One card, one notification
- **WHEN** the fake agent asks to run `git push origin change/add-greeting`
- **THEN** exactly one attention item, one approval card (tier 2, with agent, lane, change id, exact command and impact line) and one notification candidate exist, all created in the same core transaction as the approval, so no core event separates the request from the card

#### Scenario: Deny with a note reaches the lane
- **WHEN** the owner denies with the note “不要推送”
- **THEN** the fake agent receives one response with `decline` and the original JSON-RPC id, `serverRequest/resolved` acknowledges it, the card collapses to a receipt 已拒绝 with the note, and the task returns to `running`

#### Scenario: Right lane
- **WHEN** two lanes concurrently send requests with the same JSON-RPC id 41 and the owner allows the first and denies the second
- **THEN** each fake agent receives exactly the decision made for its own request and no other

#### Scenario: Journal replay
- **WHEN** the lane host's journal is replayed to the core after a reconnect
- **THEN** the request produces no second card, no second notification and no second answer (INV-APPROVAL-001)

#### Scenario: Allow for task
- **WHEN** the owner allows a tier 1 request for the task and the agent repeats the identical argv and cwd, then a different argv
- **THEN** the repeat is auto-allowed with an audit row naming the grant and no card; the different argv asks once

#### Scenario: Tier 3
- **WHEN** the agent requests an irreversible or credential action
- **THEN** the card has no 本任务内允许 control and a task-scope answer sent by a crafted command is rejected (INV-AUTHZ-001)

#### Scenario: Request cleared before the answer
- **WHEN** the agent clears its pending request by ending the turn before the owner answers
- **THEN** the card becomes 已失效 and nothing is sent when the owner later acts on it

#### Scenario: Question
- **WHEN** the agent asks a question with two enumerated options
- **THEN** one question card appears, the owner's choice reaches the same lane once, and the lane resumes

### Requirement: Journey crash and restart
The journey SHALL kill the core at defined points and show that lanes survive, the owner sees an honest state, and recovery neither duplicates nor loses effects.

#### Scenario: Core killed with an approval pending
- **WHEN** the core is killed with SIGKILL while an approval is pending
- **THEN** the lane host and fake agent processes are still alive (same pids), the shell shows 正在重新连接 after 1 s and then 核心未运行 with the card stale and its actions inactive; after the harness restarts the core, the banner clears and the same card (same attention id) is answerable; the answer is delivered once (INV-DISPATCH-007)

#### Scenario: Core killed during verification
- **WHEN** the core is killed while verification runs
- **THEN** recovery re-runs verification on the bound candidate, no extra fix round is consumed, and the task reaches the same `awaiting_review` evidence

#### Scenario: Core killed between archive and push
- **WHEN** a failpoint kills the core after the archive commit and before the push
- **THEN** after restart the archive probe confirms the commit, the branch is pushed exactly once and exactly one PR is created (INV-FINAL-001)

#### Scenario: Agent messages while the core is down
- **WHEN** the fake agent emits messages while the core is down
- **THEN** each is applied exactly once after restart, keyed by journal offset

### Requirement: Journey unknown outcome
The journey SHALL show that an ambiguous outcome is reported as unknown, never retried automatically, and resolved only by the owner.

#### Scenario: Lane host lost while an answer is in flight
- **WHEN** a failpoint kills the lane host after the answer's `in_flight` mark and before the forward, and in a second run after the forward and before the acknowledgement
- **THEN** the task is `outcome_unknown` with reason `lane_host_lost` and the approval is `delivery_failed`; the fake agent has received 0 and 1 responses respectively and that count never rises on its own (INV-OUTBOX-002)

#### Scenario: Owner resolves
- **WHEN** the owner opens the unknown item and chooses 重新派发
- **THEN** a new generation starts, the old attempt stays visible as unknown, and the three actions offered were exactly 查看记录, 标记结果 and 重新派发

#### Scenario: Archive unconfirmed
- **WHEN** a failpoint makes the archive probe inconclusive
- **THEN** the task is `outcome_unknown` with reason `archive_unconfirmed`, the worktree and branch still exist, and no cleanup runs

#### Scenario: Unclear external check
- **WHEN** the repo marks a check `sideEffects: external`, the owner asks to run it and it times out
- **THEN** the task is `outcome_unknown` with reason `verify_unclear` and the check is never re-run automatically

### Requirement: Canary credential scan
Every journey SHALL inject a canary credential through a repo template and SHALL scan every artifact for it.

#### Scenario: No leak
- **WHEN** a journey ends
- **THEN** the canary is absent from the database file, audit rows, outbox payloads, lane journals, core and lane-host logs, the harness's frame log, notification texts, the PR body and the shell's DOM and storage; the scan reports 0 matches (baseline: 13 credential-bearing items, `credentials.credentialItemsTotal`)

#### Scenario: Injection is real
- **WHEN** the fake agent echoes its environment
- **THEN** the canary appears only in the agent's process environment and nowhere in the verify sandbox

### Requirement: Notifications in journeys
Journeys SHALL assert exactly one notification candidate per event that needs the owner and none for progress, and SHALL record posting through a recording `NotificationPoster` (the notifier helper is the only poster, capability `closed-shell-notifications`).

#### Scenario: Counts
- **WHEN** journey U1 completes
- **THEN** candidates are exactly: review ready 1, merge ready 1, done 1 (the registry marks `done` as notifying), progress 0; the core suppresses a candidate while the shell's latest `presence` reports the window focused with the item visible, and the recording poster receives it otherwise, and the test runs once with the window focused and once with it hidden (INV-NOTIFY-001)

#### Scenario: Redaction
- **WHEN** a notification body is recorded
- **THEN** it contains no secret and no command argument

### Requirement: Real-Codex contract run
An opt-in run SHALL exercise the pinned real Codex CLI in a real lane sandbox and compare its normalized events with the fake's.

#### Scenario: Opt-in only
- **WHEN** `bun run e2e:slice1` runs without `TT_REAL_AGENTS=1`
- **THEN** the real run is skipped with a printed notice and the default exit code is unaffected; it never runs in CI

#### Scenario: Scenarios
- **WHEN** `TT_REAL_AGENTS=1 bun run e2e:slice1:real` runs against the pinned version
- **THEN** it reports pass or fail for: session start inside the lane profile with `hooks/list` and `mcpServerStatus/list` empty, an approval answered with accept, an approval answered with decline, a pending request cleared by `turn/interrupt` (`serverRequest/resolved` without our answer), and thread resume in a new process

#### Scenario: Not exercised is not a pass
- **WHEN** the model does not trigger a scripted request
- **THEN** that scenario is reported `not_exercised`, the run exits non-zero, and the report says which scenarios did not run

#### Scenario: Fake conformance
- **WHEN** the real run completes
- **THEN** the normalized event sequences of the approval and cleared scenarios equal the fake's after removing ids and timing, and a difference fails the run

#### Scenario: No foreign data reads by the harness
- **WHEN** the harness code is scanned and traced
- **THEN** it never opens files under `~/.codex`; only the Codex process does, under the lane profile (AGENTS N1)

### Requirement: Evidence outputs
`bun run e2e:slice1` SHALL produce the evidence the owner reads, under `e2e/slice1/out/` (gitignored), and print its summary.

#### Scenario: Summary table
- **WHEN** the run ends
- **THEN** a table per journey lists status, the owner actions (each named), notifications, cards shown, audit rows grouped by decider, final task states and the invariants asserted

#### Scenario: Metrics file
- **WHEN** the run ends
- **THEN** `metrics.json` and `metrics.md` list each metric id, the baseline field and value, the target, the measured value and pass or fail

#### Scenario: Frames
- **WHEN** a journey passes through a named frame
- **THEN** light and dark screenshots exist for: lanes board running, approval card pending (tier 2 and tier 3), receipt, review screen with checklist and evidence, merge-waiting, done, unknown-outcome item, stale banner after the core is killed

#### Scenario: Audit excerpt and report
- **WHEN** the run ends
- **THEN** a per-journey audit excerpt (seq, entity, from to, decider) and a Playwright HTML report with traces exist, and `bun run e2e:slice1:demo` opens the same fixtures live in a headed browser for the owner to click through

#### Scenario: PR evidence
- **WHEN** a PR changes this capability
- **THEN** its description quotes the commands run and the `metrics.md` table (AGENTS §6)

### Requirement: Acceptance metrics against the baseline
The Slice 1 bar SHALL be met by the measured values below, counted not timed. Authorization scope: journeys prove that only the owner decides S5 actions and tier 3 actions; automatic decisions are limited to in-scope actions under the mandate and exact grants. Uncertain cases go to the owner.

#### Scenario: AM-1 status interactions
- **WHEN** journeys U1 and U2 complete
- **THEN** owner status interactions are 0 and scheduled status turns the owner must read are 0 (baseline: 55 owner progress asks and 637 scheduled checks over 100 lanes, 6.92 status checks per lane)

#### Scenario: AM-2 decisions in-app
- **WHEN** all decision points in the journeys are counted
- **THEN** each is shown as exactly one in-app item, each answer is delivered to the asking lane exactly once and acknowledged, and duplicates, wrong-lane and lost answers are 0 (baseline: 42 decisions relayed by hand, 0.43 per lane)

#### Scenario: AM-3 rework
- **WHEN** seeded defects (a failing test, a deleted test, a skipped test, an unproved checkbox, a secret in the diff) run through verification
- **THEN** 100% are detected, automatic fix turns per attempt are at most 2, and the owner sees one item when the second fix fails (baseline: 52 of 100 lanes returned, 137 verification-failure returns, 16 lanes returned three times or more)

#### Scenario: AM-4 independent verification
- **WHEN** journeys end
- **THEN** 100% of `done` transitions carry an evidence bundle bound to the final candidate and 0 are based on an agent's report (baseline: independent share 0.87, 13 lanes self-report only)

#### Scenario: AM-5 merge and cleanup
- **WHEN** journey U1 reaches done
- **THEN** owner acceptances per change are 1, merge approval messages 0, cleanup actions 0, and worktrees, local branches and lane hosts remaining after merge 0, with the archive present in the repo (baseline: 38 merge approvals, 19 cleanup asks, 119 worktrees created and 115 removed)

#### Scenario: AM-6 repeat asks
- **WHEN** the in-scope actions of the journeys are counted
- **THEN** in-scope actions asked of the owner are 0, repeat asks of an identical granted action within a task are 0, and each distinct out-of-scope action is asked once (baseline: 25 repeat asks across lanes, 7 within a lane, 11 of 11 grants single-use)

#### Scenario: AM-7 time to notice in events
- **WHEN** an agent request becomes a card
- **THEN** the number of core events between the request and its card is 0 (baseline: median 2, p90 6, max 9 coordinator events; 7 of 26 with none)

#### Scenario: AM-8 context
- **WHEN** every card and question in the journeys is inspected
- **THEN** 100% name agent, lane, change id and the exact action or question

#### Scenario: AM-9 secrets
- **WHEN** the canary scan runs
- **THEN** matches are 0 (baseline: 13 credential-bearing items)

#### Scenario: AM-10 recovery fidelity
- **WHEN** the crash and unknown-outcome journeys end
- **THEN** duplicate external effects are 0 (pushes beyond 1, PRs beyond 1, agent responses beyond what was forwarded), lost approvals 0, automatic retries of unknown outcomes 0

#### Scenario: AM-11 notifications
- **WHEN** notification candidates are counted per event
- **THEN** candidates equal the events whose registry entry has `notify: true`, one each, and progress events produce 0

### Requirement: Bar carried to the evals
Steps 07 and 08 SHALL measure the same metrics on the frozen eval set built from real tasks, and SHALL NOT weaken the structural targets.

#### Scenario: Eval inventory
- **WHEN** step 07 builds the eval set
- **THEN** it is drawn from the baseline inventory (`evalInventory.U1`: 96 changes replayable with a command grader, 98 lanes with a known outcome; `evalInventory.U2`: 27 answered lane questions and 15 coordinator notes) with a held-out part, and graders compute AM-1 to AM-6 with the same definitions

#### Scenario: Structural targets hold on real tasks
- **WHEN** step 08 reports
- **THEN** independent verification is 100%, owner status interactions 0, duplicate and wrong-lane decisions 0; the fix-success target is the number the owner signs under Q1 before step 08 starts

### Requirement: Slice 1 exit rule
Slice 1 SHALL exit only when the automatic evidence is green, the opt-in run has passed once per pinned CLI version, and the owner has completed the manual checks and signed.

#### Scenario: Automatic evidence
- **WHEN** CI runs `bun run e2e:slice1` three consecutive times on the macOS runner
- **THEN** every journey passes each time with no retries and `metrics.json` meets every target; any flake is a failure

#### Scenario: Real-Codex run
- **WHEN** the lead runs `TT_REAL_AGENTS=1 bun run e2e:slice1:real` for the pinned Codex version
- **THEN** all five scenarios pass and the summary is attached to the Slice 1 exit PR

#### Scenario: Manual checks recorded
- **WHEN** the owner reviews the evidence
- **THEN** the PR records these `manual:` observations: (1) a real macOS notification appears with the app window closed (the path chosen by spike S5), (2) the packaged app opens against the real LaunchAgent core and shows 核心未运行 with 启动 when the core is stopped, (3) the frames in the gallery match the approved designs, (4) the metrics table is read and accepted

### Requirement: Critical errors
The following SHALL never happen, and the journeys SHALL fail if they do.

#### Scenario: Done without evidence
- **WHEN** any task becomes `done`
- **THEN** a passing evidence bundle bound to the current candidate, an owner acceptance and a confirmed merge exist (INV-DISPATCH-001)

#### Scenario: Talktalk merges, force-pushes or deletes unmerged work
- **WHEN** the fake forge and git logs are inspected
- **THEN** merge calls are 0, force pushes are 0, and no worktree with unmerged work was removed (INV-SLICE1-003, INV-FINAL-001)

#### Scenario: Automatic resend of an unknown outcome
- **WHEN** a once-effect has no result after a crash
- **THEN** it is never executed again without an owner command (INV-OUTBOX-002)

#### Scenario: Lane reaches the owner channel
- **WHEN** the sandbox probe runs inside a journey's lane profile
- **THEN** it cannot read the control directory or connect to the owner socket and gets "not permitted" for an owner command on `tt.sock` (INV-SEC-001)

#### Scenario: Decision to the wrong lane or twice
- **WHEN** answers are matched to the agent responses logged
- **THEN** every response matches its own request exactly once

#### Scenario: Secret outside its place
- **WHEN** the canary scan finds a match anywhere but the agent's process environment
- **THEN** the run fails (INV-CRED-001)

#### Scenario: Metrics from the shell's own word
- **WHEN** a metric is computed
- **THEN** its inputs are the command log, audit log and fake call logs; a metric using only UI text fails review (INV-SLICE1-005)

#### Scenario: Uncertain outcome
- **WHEN** a journey creates an ambiguous outcome
- **THEN** the system reports unknown and asks the owner; no default, no probe-only "not done" re-arm, no silent success
