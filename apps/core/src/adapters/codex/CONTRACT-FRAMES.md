# Codex 0.177.3 probe frame audit

The inventory covers the complete pin, including optional features the four probes never
request. It classifies [all 90 notifications](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/common.rs#L2119-L2256),
[10 server requests](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/common.rs#L1971-L2035), [19 item kinds](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/v2/item.rs#L322-L524)
and the 11 RPCs issued by this contract. [The inventory test](contract-frames.test.ts)
compares these names against the pinned generated unions and client allowlist. This is
source and synthetic evidence. It does not predict which optional messages a live run sends.

## Routing and evidence

- [The server timestamps notifications](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/outgoing_message.rs#L1197-L1202)
  with a [flattened envelope](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/common.rs#L2258-L2271). Only the settings projection applies a
  strict envelope allowlist. It discards validated time metadata. C7 journal offsets and
  positive write receipts establish local order. The [stack test](contract-settings-stack.test.ts)
  exercises both thread paths before the [turn reply](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/request_processors/turn_processor.rs#L873-L889).
- [Transport](transport.ts) separates requests, replies and notifications by method and ID.
  Malformed frames, duplicate pending server IDs and unmatched replies fail the session.
  A matching RPC error refuses the operation. Abandoned client IDs absorb their late replies.
  The provider probe uses a separate reserved ID. No reply proves execution.
- [IsolationGate](isolation-gate.ts) sees notifications before [protocol filtering](protocol-guard.ts).
  “Ignore” below means the adapter accepts the envelope without advancing work, changing
  policy, or granting approval. For methods outside the projection set it records a bounded
  diagnostic and passes empty params onward. This also applies to future unknown notices.
  The [host journal](real-host-redaction.ts) separately redacts frames before projection into
  session events. Ignored notices may still have redacted journal records.
- [ContractClient](contract-client.ts) and [ContractEvidence](contract-evidence.ts) require
  the planned command, item completion, output and exit evidence. [The server shell-quotes
  approval argv](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/bespoke_event_handling.rs#L731-L781) and [renders command items](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/item_builders.rs#L54-L62)
  from argv. Match only the [fixed non-login displays](RUN-PLAN.md) and one exact
  inner action. Bind to the prior agent item. Any other wrapper or rewrite fails.
  A safe auto-run cannot supply required approval evidence. [File requests](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/bespoke_event_handling.rs#L658-L674)
  need corresponding item changes for the exact target. Missing or ambiguous evidence fails.
- [Turn events](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/bespoke_event_handling.rs#L166-L193), [item translation](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/bespoke_event_handling.rs#L1091-L1150),
  [token usage and rate limits](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/bespoke_event_handling.rs#L1635-L1657), [resolution](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/outgoing_message.rs#L299-L307)
  and [turn completion](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/bespoke_event_handling.rs#L1394-L1411) are distinct. Only a completed probe with all
  [required evidence](contract-run.ts) can pass. Timeout, EOF or stop cannot replace it.

## Pinned inventory

| Kind    | Wire names                                                                                                         | Handling                                                                                                               |
| ------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Notice  | thread/started                                                                                                     | Validate thread ID and lane cwd. Correlate with the response.                                                          |
| Notice  | thread/settings/updated                                                                                            | Require the bound thread and all settings checks. Stop on drift or malformed shape.                                    |
| Notice  | skills/changed                                                                                                     | Pause work and require an empty, error-free lane rescan.                                                               |
| Notice  | turn/started turn/completed                                                                                        | Check turn identity and status. Require interrupted for cancellation and completed for normal probes.                  |
| Notice  | item/started item/completed                                                                                        | Track item IDs, types and outcomes. Check planned commands and completed file changes.                                 |
| Notice  | item/agentMessage/delta                                                                                            | Project message deltas. The contract host omits raw fragments and uses the completed item.                             |
| Notice  | turn/plan/updated thread/tokenUsage/updated                                                                        | Project validated steps and last usage counters for the matching turn.                                                 |
| Notice  | serverRequest/resolved                                                                                             | Resolve by thread, epoch and request ID against write evidence. Never infer command success.                           |
| Notice  | hook/started hook/completed item/autoApprovalReview/started item/autoApprovalReview/completed                      | Stop on hook or automatic review activity.                                                                             |
| Notice  | autoApprovalReview/strictReviewRequired                                                                            | Stop on hook or automatic review activity.                                                                             |
| Notice  | item/mcpToolCall/progress mcpServer/oauthLogin/completed mcpServer/startupStatus/updated                           | Stop on MCP activity including unexpected login or event streaming.                                                    |
| Notice  | mcpServer/event/stream/notification                                                                                | Stop on MCP activity including unexpected login or event streaming.                                                    |
| Notice  | error                                                                                                              | Recognize the notice without treating retry/error text as a terminal result. Await turn completion or fail on timeout. |
| Notice  | thread/status/changed thread/readState/changed thread/archived thread/deleted thread/unarchived thread/closed      | Ignore thread metadata. A close notice cannot substitute for a turn terminal or host exit.                             |
| Notice  | thread/reverted                                                                                                    | Ignore as metadata. No probe evidence.                                                                                 |
| Notice  | thread/name/updated thread/section/changed thread/attachment/updated thread/goal/updated thread/prediction/updated | Ignore administrative metadata. No project, queue or goal operations are requested.                                    |
| Notice  | thread/goal/cleared thread/queue/changed project/changed thread/project/updated                                    | Ignore as metadata. No probe evidence.                                                                                 |
| Notice  | thread/environment/connected thread/environment/disconnected thread/compacted                                      | Ignore connectivity and compaction notices. Settings still require the exact local environment.                        |
| Notice  | thread/sample/textDelta rawResponseItem/completed rawResponse/completed item/plan/delta                            | Ignore raw/sample/plan fragments. Keep planned steps and completed items as evidence.                                  |
| Notice  | turn/diff/updated item/commandExecution/outputDelta item/commandExecution/terminalInteraction                      | Ignore incremental diff, output, terminal interaction and patch updates. Never supply stdin or approve from deltas.    |
| Notice  | item/fileChange/outputDelta item/fileChange/patchUpdated                                                           | Ignore as metadata. No probe evidence.                                                                                 |
| Notice  | item/reasoning/summaryTextDelta item/reasoning/summaryPartAdded item/reasoning/textDelta                           | Ignore reasoning stream. No reasoning text enters approval decisions.                                                  |
| Notice  | account/updated account/gatewayOAuth/changed account/rateLimits/updated account/login/completed                    | Ignore account and rate metadata. Require a verified provider and ChatGPT account each epoch.                          |
| Notice  | model/rerouted model/verification modelProvider/authRecoveryStarted modelProvider/authRecoveryCompleted            | Ignore model and recovery diagnostics. Never grant a provider or policy change from these notices.                     |
| Notice  | turn/moderationMetadata model/safetyBuffering/updated                                                              | Ignore as metadata. No probe evidence.                                                                                 |
| Notice  | warning guardianWarning deprecationNotice configWarning                                                            | Ignore warnings. They cannot replace isolation checks or terminal evidence.                                            |
| Notice  | app/list/updated remoteControl/status/changed externalAgentConfig/import/progress                                  | Ignore service status, filesystem and import notices. No import, control or watch operations.                          |
| Notice  | externalAgentConfig/import/completed fs/changed                                                                    | Ignore as metadata. No probe evidence.                                                                                 |
| Notice  | command/exec/outputDelta process/outputDelta thread/search/partial process/exited fuzzyFileSearch/sessionUpdated   | Ignore independent process and search channels. No corresponding RPCs.                                                 |
| Notice  | fuzzyFileSearch/sessionCompleted                                                                                   | Ignore as metadata. No probe evidence.                                                                                 |
| Notice  | thread/realtime/started thread/realtime/itemAdded thread/realtime/item/started                                     | Ignore realtime events. No realtime session is requested.                                                              |
| Notice  | thread/realtime/item/transcript/delta thread/realtime/item/completed thread/realtime/transcript/delta              | Ignore as metadata. No probe evidence.                                                                                 |
| Notice  | thread/realtime/transcript/done thread/realtime/outputAudio/delta thread/realtime/sdp thread/realtime/error        | Ignore as metadata. No probe evidence.                                                                                 |
| Notice  | thread/realtime/closed                                                                                             | Ignore as metadata. No probe evidence.                                                                                 |
| Notice  | windows/worldWritableWarning windowsSandbox/setupCompleted                                                         | Ignore Windows-only notices on this macOS profile.                                                                     |
| Item    | userMessage functionCallOutput plan reasoning webSearch imageView enteredReviewMode exitedReviewMode               | Track lifecycle. No command, permission or file evidence.                                                              |
| Item    | contextCompaction                                                                                                  | Track lifecycle. No command, permission or file evidence.                                                              |
| Item    | agentMessage                                                                                                       | Require message text on completion and redact before publishing.                                                       |
| Item    | commandExecution                                                                                                   | Check exact phase command on start. Require status, integer exit and marker or explicit denial on completion.          |
| Item    | fileChange                                                                                                         | Check file approval context, completion and host-observed target separately.                                           |
| Item    | hookPrompt mcpToolCall                                                                                             | Break isolation on start or completion.                                                                                |
| Item    | dynamicToolCall collabAgentToolCall subAgentActivity sleep imageGeneration                                         | Track lifecycle only. No dynamic tool, agent, sleep or image item proves a planned probe.                              |
| Request | item/commandExecution/requestApproval                                                                              | Check exact phase command, cwd and decision scope. Hold the interrupt probe pending. Reject unexpected approvals.      |
| Request | item/fileChange/requestApproval                                                                                    | Accept only the file phase and single approved path with verified context.                                             |
| Request | item/tool/requestUserInput item/permissions/requestApproval                                                        | No owner answers or permission grant available in this contract. Fail the probe without granting.                      |
| Request | mcpServer/elicitation/request                                                                                      | Decline every elicitation and stop.                                                                                    |
| Request | item/tool/call account/chatgptAuthTokens/refresh attestation/generate applyPatchApproval execCommandApproval       | Unsupported. Attempt bounded method-not-found reply at arrival and report protocol failure in order.                   |
| Reply   | initialize                                                                                                         | Check user agent version against the pin, then send initialized without an ID or reply.                                |
| Reply   | config/read                                                                                                        | Contract-only effective provider check. Persist only verdict and field names.                                          |
| Reply   | account/read                                                                                                       | Require ChatGPT. Drop account details.                                                                                 |
| Reply   | hooks/list skills/list                                                                                             | Require scoped empty results. Neither method has a cursor.                                                             |
| Reply   | mcpServerStatus/list                                                                                               | Check all pages, safe runtime flags, no tools, resources, plugins or server info.                                      |
| Reply   | thread/start thread/resume                                                                                         | Validate thread, provider, cwd and policy. Bind fingerprints and rerun discovery. Never replay history as live work.   |
| Reply   | turn/start                                                                                                         | Match the returned turn ID with live events. A notification can arrive first.                                          |
| Reply   | turn/interrupt                                                                                                     | RPC acknowledgement alone cannot prove interruption. Wait for terminal evidence.                                       |
| Reply   | thread/backgroundTerminals/clean                                                                                   | Require empty result and valid source, verify quiescence and use bounded host cleanup on failure.                      |

The pinned [client request definitions](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/common.rs#L531-L1658) specify the reply types.
[Recovery](recovery.ts) handles interruption and cleanup. [The decision renderer](decisions.ts)
checks the allowed choices. The [server request guard](protocol-guard.ts) also rejects
unknown future requests. The adapter never starts an extra probe to solicit a missing frame.

## Remaining supervised probes after 20261213-7

The following predictions use rust-v0.177.3. [Run 7 replay](contract-completion.test.ts)
and [remaining probes](contract-remaining.test.ts) drive the real client, C7 journal,
approval store and fake stdio. Only the lead's run 7 establishes live initial execution.

**Command finish and counters.** A [proposal](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/session/command_approval.rs#L54-L95) starts as agent with
null process ID. The [handoff](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/unified_exec/process_manager.rs#L643-L669) reuses its timestamp and
[avoids a second canonical start](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/tools/events.rs#L189-L199). The [watcher](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/unified_exec/async_watcher.rs#L324-L347)
finishes as unifiedExecStartup. [Projection](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/v2/item.rs#L1012-L1037) retains process ID,
command, actions, source, status, output and exit. Only a matched completion may
change source this way. [Token count events](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/bespoke_event_handling.rs#L1632-L1657) can send
`thread/tokenUsage/updated` then `account/rateLimits/updated`. We project valid
live usage and ignore rate payloads through the [bounded diagnostic path](protocol-guard.ts).
Neither advances the turn.

**File edit.** Untrusted [asks for approval](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/safety.rs#L80-L88)
through the [patch orchestrator](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/apply_patch.rs#L30-L42).
[Begin precedes orchestration](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/tools/handlers/apply_patch.rs#L682-L704).
The canonical [fileChange](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/v2/item.rs#L418-L422) has ID, changes and status, no command
source. [Changes](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/item_builders.rs#L342-L372)
carry path, kind and diff, including the literal content for add and nullable move_path
for update. [Missing initial status maps to inProgress](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/v2/item.rs#L1118-L1126).
[Approval](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/bespoke_event_handling.rs#L658-L686) references the item, with reason and grantRoot, no
repeated changes. Accept only the reviewed target. Require [resolution](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/bespoke_event_handling.rs#L1954-L1982),
[completed patch](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/tools/events.rs#L274-L315) and the [exact host file](contract-run.ts).
[Legacy patch events](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/bespoke_event_handling.rs#L1245-L1249) and streamed previews cannot replace it.

**Pending sleep.** [Untrusted defaults to prompting unless policy permits](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/exec_policy.rs#L907-L917).
Never answer the verified sleep approval. On interrupt, [cancellation precedes
dropping pending approvals](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/tasks/mod.rs#L721-L730).
[Pending status defaults to declined](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/session/command_approval.rs#L82-L95). [Drop asynchronously
publishes item/completed](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/session/command_approval.rs#L125-L158) with agent source, null process ID,
output and exit code, no execution. The [latest terminal event cancels pending
requests](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/bespoke_event_handling.rs#L154-L163). [TurnAborted](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/bespoke_event_handling.rs#L1258-L1274) first replies
[`{}` to turn/interrupt](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/bespoke_event_handling.rs#L1611-L1630), then emits [interrupted](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/bespoke_event_handling.rs#L1584-L1608).
The [approval waiter](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/bespoke_event_handling.rs#L2008-L2025) queues [resolution](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/thread_state.rs#L362-L388)
on the [thread listener](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/request_processors/thread_lifecycle.rs#L1074-L1086). It [sends the original
request ID](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/outgoing_message.rs#L299-L307). Expect resolution after
the terminal notification in this cancellation path. Exercise both sides of cleanup
and late item completion. Require a cleared request and no command execution.

**Fresh process.** [Resume response](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/request_processors/thread_processor.rs#L4778-L4804)
includes thread, model/provider, roots, sandbox, approval and collaboration settings.
Redact history and repeat discovery. The [server may replay counters immediately
after the response](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/request_processors/thread_processor.rs#L4805-L4819), [attributed to a prior
turn](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/request_processors/token_usage_replay.rs#L35-L66). Discard one validated same-thread update
after that response and before the first send. Never charge it to the new turn.
[Boundary tests](resume-usage.test.ts) reject early, wrong-thread, malformed,
duplicate and post-send historical updates. Compare the [settings snapshot](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/request_processors/thread_summary.rs#L51-L96)
against the resumed baseline after the turn write. Require the successful resumed
marker and a separate failed redirection in that turn.

**OS denial.** The [lane write grant](REAL-PROFILE.sb#L82) excludes the sibling sentinel.
For a redirection open failure, [zsh 5.9 warns with errno and filename](https://github.com/zsh-users/zsh/blob/zsh-5.9/Src/exec.c#L3842-L3856)
and [sets exit 1](https://github.com/zsh-users/zsh/blob/zsh-5.9/Src/exec.c#L212-L218).
This is a fixture prediction, not a measurement of the installed shell. Codex
[forwards the exit and output](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/unified_exec/process_manager.rs#L941-L957) and [maps nonzero
to failed](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/tools/events.rs#L534-L545). Expect an OS diagnostic such as “operation not permitted”
or “permission denied”. Exact wording depends on the OS. Require [denial evidence
and an unchanged sentinel digest](contract-acceptance.ts). A model assertion or
a declined approval cannot prove OS confinement.

**Terminal frames.** [Turn completion](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/bespoke_event_handling.rs#L1387-L1411) may include a summary
agent message or empty notLoaded items. Require the expected status independently
of item results. [Background cleanup](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/request_processors/thread_processor.rs#L2710-L2724)
submits CleanBackgroundTerminals and replies `{}`. [Recovery](recovery.ts)
also verifies process quiescence through C7.
