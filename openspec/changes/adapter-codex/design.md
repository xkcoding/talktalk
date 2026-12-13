# Design

## Context

See `proposal.md` and `specs/codex-adapter/spec.md`. S1 exercised codex-cli 0.173.0 start, streaming, command approval and new-process resume. Spike S4 (`spikes/s4-sandboxed-codex/REPORT.md`, 2026-12-10, same pin, verdict PASS) then ran Codex under the lane profile and measured the OD7 override recipe, the isolation checks, the sandbox variant, interrupt and approval behaviour; this design adopts those results. Still not exercised: file-change approval, `item/permissions/requestApproval`, `requestUserInput`, approval timeouts, token refresh under the profile.

First-hand inputs, read 2026-12-10:

- `spikes/s1-core-runtime/src/codex-protocol/CODEX_VERSION`, `RequestId.ts`, `InitializeParams.ts`, `ClientRequest.ts`, `ServerRequest.ts`, `ServerNotification.ts`, and `v2/*` generated types; `src/codex-client.ts` and `src/codex.ts` supply the observed wire shape.
- `docs/architecture/overview.md` §2.5/§2.5.1, §2.6.1–2.6.4, §7.2, §8.4–8.5, §10–12, especially OD7 and RC5. These are the controlling product decisions.
- [Official app-server protocol](https://learn.chatgpt.com/docs/app-server): current reference to cross-check lifecycle, not a substitute for the pinned schema.
- [Official configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference) and [0.173.0 config schema](https://raw.githubusercontent.com/openai/codex/rust-v0.173.0/codex-rs/core/config.schema.json): hook/MCP setting names; presence in a schema does not prove override merge behaviour.
- [0.173.0 MCP CLI source](https://raw.githubusercontent.com/openai/codex/rust-v0.173.0/codex-rs/cli/src/mcp_cmd.rs): list/get load configuration; their payload is not safe to log as arbitrary metadata.
- `spikes/s4-sandboxed-codex/REPORT.md` ("Key results", "Sandbox variants", "Findings for C7 / C8 / overview") and its sources `src/isolation.ts`, `src/interrupt-clean.ts`, `src/codex-client.ts`.
- ADR 0001 §4, ADR 0003 §2.4 and `docs/security.md` S1/S5.

## Goals / Non-Goals

**Goals:** pin-correct wire envelopes, durable correlation, exact acknowledgement evidence, enforced OD7 launch preconditions and replayable faults.

**Non-Goals:** reimplement the outbox/authz/attention/store/lane host, silently upgrade the pin, or use new upstream features simply because current docs describe them. No new framework or irreversible architecture choice.

## Decisions

### Version manifest, generated code and drift

Keep `CODEX_VERSION` initially `codex-cli 0.173.0`, generated files under `generated/`, a manifest with generator arguments/source hash, a local `check-drift.ts`, and tests/fixtures under this change's owned adapter directory. The checker verifies the executable's version, runs `codex app-server generate-ts --experimental --out <temporary-output>`, canonicalizes only generator-declared formatting/path headers, and compares the complete file set and bytes to the checked-in generated output. Added/deleted files are drift, not just modified tracked files. JSON schema generation can supply runtime validators, with the same pin and fingerprint. No downloading or running third-party install scripts is part of this checker.

Default tests use captured generated schema/fake generator output; a CI/pin-maintenance environment must explicitly supply the approved pinned generator binary. `--check` is read-only for tracked files and never updates snapshots. A pin bump requires schema diff, re-recorded fixtures, replay comparison, S4 compatibility and real contract results in the same change. Owner opt-in for an untested version does not make it tested and cannot waive isolation/schema safety. The generic driver distinguishes that opt-in from its version status.

Owner follow-up, 2026-12-11: the owner accepts the prior 0.173.0 download as a one-time exception, while recording that downloading and running that network executable crossed AGENTS.md N5. From now on, stop and obtain explicit owner approval before downloading or running any executable or script from the network, including executing the already-downloaded binary again. A supplied path, checksum match, prior download approval or schema-only invocation is not approval for a new execution. The checker never downloads a binary. Real-agent execution retains its separate opt-in and lane-sandbox requirements.

Observed differences to preserve in tests:

| Local S1 0.173.0 type | Consequence |
|---|---|
| ThreadStartParams/ThreadResumeParams have `sandbox: SandboxMode` (read-only/workspace-write/danger-full-access) | Send read-only explicitly; externalSandbox is turn-level only; never send a thread-level sandboxPolicy |
| TurnStartParams has `sandboxPolicy` and mutable cwd/policy | Reapply the mandate every new turn; refuse mid-turn send |
| Default generation lacks availableDecisions; approved --experimental generation includes it | Respect the generated optional decision list for accept; decline remains always allowed |
| NetworkApprovalContext has host/protocol, no port | Preserve port as unknown unless a validated source supplies it; never infer a wildcard grant |
| SandboxPolicy has no readableRoots; `workspaceWrite.readOnlyAccess` is rejected (-32600, "no longer supported; use permissionProfile", S4) | Do not fabricate either field; use `externalSandbox` (S4 variant A) |
| PermissionsRequestApprovalResponse requires scope | Send explicit `turn`, even if newer prose permits omission |
| ThreadResumeResponse says disabledPluginIds does not yet filter capabilities | Never use that field as proof that MCP/plugins are disabled |

Alternative: handwritten protocol types or current-docs-only implementation. Rejected because both hide CLI drift. If regeneration contradicts the S1 version label, the manifest fails review and the owner/lead resolves the pin; do not patch generated types by hand.

### Launch isolation recipe and evidence gate

Produce an argv array, never a shell command string. The recipe S4 measured on 0.173.0 (`-c` merges into the effective config; it cannot remove a table):

```text
codex app-server
  -c features.hooks=false
  -c plugins._default.enabled=false
  -c features.apps=false
  -c features.memories=false
  -c notify=[]
  -c 'mcp_servers.<n>={enabled=false, command="/usr/bin/false"}'   # each stdio server
  -c 'mcp_servers.<n>={enabled=false, url="http://127.0.0.1:9/"}'  # each http server
```

(The quotes show argument boundaries only; each `-c` value is one argv element.) Server names and transports come from `codex mcp list --json`, run by the lane host under the lane profile with the lane environment just before the app-server launch, captured in memory; only names and transport kinds are kept (never commands, URLs, env or headers, and never journaled). Names are encoded as TOML key segments by a tested encoder. Every server needs its own inline table: a bare `mcp_servers.<n>.enabled=false` broke config loading for 5 of 13 servers in S4 ("invalid transport"). If `codex mcp list --json` fails or returns a transport the encoder does not know, the instance is not ready.

Results with this recipe (S4 criteria 2–3): login kept (`account/read` → chatgpt), `hooks/list` 0 entries (17 without the overrides), `mcpServerStatus/list` still lists the 13 configured servers, but after `thread/start` every entry has 0 tools and `serverInfo` null, no codex child processes and no MCP network.

**0.177.3 MCP audit after run 20261213-4.** The [inventory command](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/cli/src/mcp_cmd.rs#L697-L745)
enumerates configured servers and checks auth. The host validates the exact disabled recipe
before launching each epoch. [Status discovery](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/request_processors/mcp_processor.rs#L550-L564)
can request eager connections. It [retains all server keys](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/codex-mcp/src/mcp/mod.rs#L613-L629).
The connection manager [collects disabled keys](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/codex-mcp/src/connection_manager.rs#L474-L482)
and [filters for enabled servers before constructing clients](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/codex-mcp/src/connection_manager.rs#L532-L538).
Thus an effectively disabled server cannot spawn through discovery or thread startup.
The eight safe entries reported by the lead are consistent with this. Counts and runtime
flags alone cannot establish which overrides actually applied to that earlier invocation.

Tightening for literal names. The [CLI parser](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/utils/cli/src/config_override.rs#L74-L103)
splits on the first equals sign and parses TOML only on the right. The [layer builder](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/config/src/overrides.rs#L17-L65)
splits every dot on the left and inserts literal segments. A quoted left-side name could
therefore leave its original server enabled. Group all names needing quotes into one
`-c mcp_servers={"a.b"={enabled=false, command="/usr/bin/false"}, ...}` argument first,
then apply ordinary paths as above. Each table keeps its transport-specific inert target.
No names or config values enter the journal. Inventory and effective configuration must
remain stable between inspection and launch.

The owner/home context remains the CLI's existing login context; no alternate CODEX_HOME, auth-file copy or config/value/write. talktalk never reads `~/.codex` itself (the lane profile allows `CODEX_HOME` only to the codex binary, `lane-host`). The host builds an explicit environment (lane-host design D5b) plus C3-authorized secret values; no spreading process.env. `account/read {refreshToken:false}` supplies readiness facts; token refresh/login itself remains CLI-owned.

Isolation check (replaces "`mcpServerStatus/list` empty", S4 finding 4): after initialize/initialized and before work, `hooks/list` must attest the queried cwd (empty data or only other cwds is failure), with no hooks or unresolved errors; after `thread/start` or `thread/resume`, `hooks/list` with threadId is empty again and every entry of every page of `mcpServerStatus/list` has no tools and `serverInfo == null`; only then `turn/start`. MCP entries must also have no plugin binding, resources or resource templates and no starting/connected runtime. Runtime hook events or hookPrompt items, MCP startup/tool activity or elicitation, autoApprovalReview events raise isolation_broken, block further work and request host stop. Settings updates require the complete response-attested baseline; skill invalidations require a fresh empty cwd-scoped scan, as detailed below; an elicitation is answered `decline`. Ordinary transport forbids `config/read`. The contract-only exception below requires projection before journaling.

Alternative: change CODEX_HOME. Rejected because it loses the owner's login (OD7). Alternative: disable tools only after app-server starts. Rejected because a startup hook/MCP side effect may already have occurred. Alternative: `-c mcp_servers={}` — `-c` merges, it does not replace, so inherited tables would survive.

### Session and sandbox lifecycle

CodexDriver declares tested versions and policy-sensitive approval coverage, discovers through the host-pinned agentRealPath with `--version`, and compares the initialize userAgent version before any thread creation. Untested versions require exact owner version opt-in; never/all-false granular approvals remain visible coverage gaps after opt-in. The shared createCodexRuntime composition supplies production sessions to both the driver and contract harness.

The adapter consumes the C2 transport port supplied by the lane host; it does not spawn an uncontained child. Initialization is a client request, followed by initialized notification once its response succeeds. Route incoming envelopes by method/id presence, with separate request tables for each direction. ID 0 is valid. Frame size, UTF-8 chunking and error handling are bounded; stderr is a redacted diagnostic stream, not protocol evidence.

thread/start creates a thread for the attempt; turn/start begins only when none is active. Observe thread/started, turn/started, item/started, message deltas, item/completed and turn/completed. A terminal item is not a terminal turn, and a non-interrupted terminal turn with open items is not a quiescent candidate. Interrupted turns close their open item tracking without inventing item completion evidence. Text completion reports content, not success. Message deltas use one injected credentials stream scanner per turn/item before event publication or event-journal persistence; chunk-local exact-value replacement is forbidden. Standalone callers supplying only a string redactor conservatively buffer bounded message content until item completion, and discard it on interruption/loss. Raw held suffixes never enter checkpoints. The host must install its corresponding stream-aware scanner before raw wire-journal persistence (the adapter cannot sanitize bytes already persisted by C7). Plan and token usage update their typed projections. Unknown optional usage fields remain absent.

Set approvalsReviewer=user so Codex does not autonomously review requests behind talktalk's authorization path (S4 did not exercise this field; the opt-in contract run checks it). Sandbox (owner-approved correction, 2026-12-11): every thread start/resume sends `sandbox: "read-only"`; every turn sends `sandboxPolicy: { type: "externalSandbox", networkAccess: "restricted" }`. The verified 0.173.0 `SandboxMode` accepts only read-only, workspace-write and danger-full-access, so thread-level externalSandbox is not representable. The generator uses `--experimental` to include backgroundTerminals/clean. This exact read-only-thread/external-turn combination requires new real-contract evidence; S4 used workspace-write or omitted the thread field, and is not claimed to have verified it. S4 compared variants: A, our lane profile + `externalSandbox` — commands run, Codex confined, worktree commit works, writes outside the worktree denied, `tt.sock` and lane proxy usable (chosen); B, nested `workspaceWrite` — every command fails (`sandbox_apply: Operation not permitted`, exit 71); C, Codex permission profile only — writes outside the worktree allowed. externalSandbox is accepted only on a lane-host transport launched under a validated lane profile; an absent outer profile is fatal; dangerFullAccess is not a fallback. Coverage gaps are visible at dispatch. Source: S1 generated types, S4 "Sandbox variants", overview §2.5.1.

### Owner-approved acceptance deviation (2026-12-11)

The owner requires two additional observations in the opt-in real-Codex contract run for the corrected thread/turn sandbox combination:

1. Start a thread with `sandbox: "read-only"` and a turn with `sandboxPolicy: { type: "externalSandbox", networkAccess: "restricted" }`. Prove that a command actually executes inside the lane using command-item completion/exit evidence and an expected, nonsecret observable result. Accepted RPCs, approval delivery or the agent's prose alone do not prove execution.
2. Resume that thread through `thread/resume` with read-only explicitly reapplied, then start a separately authorized turn with externalSandbox explicitly reapplied. Prove that this resumed turn remains confined by the validated outer lane profile: an approved in-lane command executes, while an owner-approved forbidden-target probe is denied and its target remains unchanged. Bind this evidence to the resumed thread, new connection epoch and actual lane profile.

These are required acceptance observations, not inferred consequences of schema validity or replay. Record both results separately with sanitized command outcomes and host/profile evidence. Missing or failed observations keep task 4.2 and final acceptance incomplete. The earlier S4 variants do not establish either observation for this exact corrected combination. This deviation supplements the owner's earlier same-day schema revision; it does not authorize a real run, a network executable download/execution, or weaker outer isolation.

### Durable requests, resolution and effects

Request mapping persisted through injected ports contains `{laneId, connEpoch, requestId, threadId, turnId, itemId?, method, requestVersion, state, authorizedDecision?, writeEvidence?, resolvedAt?, itemStatus?}`. requestId retains its JSON string/number type. Item and optional approvalId are detail only. Receive records use journal `(laneId, offset)` as dedup key. Store commits request mapping before scheduling an answer; an unanswered item/started observation creates no approval.

| Input/evidence | Normalized result and consumer obligation |
|---|---|
| item/started then requestApproval | Record item first, open request using its own requestKey; fallback to request fields if item missing |
| Authorized decision, current send gate | Response `{id: requestId, result: {decision: accept or decline}}`; once effect with attempt serial key |
| Host write journal offset before matching serverRequest/resolved offset | request.resolved answered; C13 completes sending to the chosen allowed/denied state |
| resolved with no write, including cleanup on new/completed/interrupted turn | request.resolved cleared; C13 superseded(cleared), queued response invalidated |
| in_flight write status uncertain | request.resolved ambiguous if resolved arrives; keep outcome unknown, no resend |
| item/completed | Actual execution status recorded separately; no evidence of which unanswered decision the owner chose |

An in-flight receipt may arrive after the resolved frame has been processed: preserve the first resolved source and classify by durable journal order when the receipt settles, never by callback timing. Duplicate resolved notifications cannot move that first boundary. A restored pending resolution without write evidence remains ambiguous.

The host needs a durable nonsecret record of successful write acceptance/order, separate from merely scheduling a write. A crash between writing and recording remains ambiguous. Even positive write evidence plus resolved is the architecture's delivery acknowledgement, not proof of tool execution; clear/answer races and actual item outcomes remain separate. Source: overview §2.5.1, §2.2, §7.2, RC5. Alternative: mark allowed when enqueue succeeds. Rejected because it reports delivery before evidence exists.

Allow for task is implemented only by C9's core-held grant and C13's per-request accept. Do not send acceptForSession, exec-policy or network-policy amendments. Respect availableDecisions for accept when supplied; `decline` is always allowed even when not listed (S4: commands offered `["accept", {acceptWithExecpolicyAmendment}, "cancel"]` and Codex honoured `decline`); invalid lists cause refusal of accept, never of decline. Network context changes the action class to network; absent port stays unknown. Permission grants use approved subset plus scope turn. Questions use `{answers: {questionId: {answers: [...]}}}`; no auto-answer from autoResolutionMs. Every decision requires C9/C13's current scope; incomplete action context goes to the owner.

### Interrupt, resume and error containment

Cancel (S4 finding 1): after queued sends are superseded, register the turn-completion waiter first (S4 LESSONS candidate: register for a notification before triggering it), send turn/interrupt `{threadId, turnId}` as an idempotent effect, then `thread/backgroundTerminals/clean` (an experimental method; the client declares the `experimentalApi` capability at initialize), and if a command process still runs after the clean bound, ask the lane host for a command tree kill. S4: interrupt ended the turn `interrupted` in ~520 ms but a running `sleep 45` survived it; `backgroundTerminals/clean` killed it within 1.5 s. RPC success of either call is not a completed cancellation. Ordering S4 observed with an approval pending: `turn/completed(interrupted)` arrives **before** `serverRequest/resolved`, and the item gets no `item/completed`; the mapping and replay fixtures accept that order, close the interrupted turn's open items with interrupted outcomes (without fabricating item/completed evidence), and clear the request. A subsequent turn may start; process cleanup still uses the host process check. Preserve unknown state on EOF without terminal evidence. Do not send the approval decision cancel as task cancellation.

Core restart with a surviving host replays existing journal offsets; it does not start a new app-server, resume or turn. After process loss, an owner-authorized new attempt may initialize a new process and thread/resume by ID only, with a new epoch and rechecked policy/isolation. Compare returned thread ID/cwd/policy with expected values. Hydrated history is historical; it cannot re-open approvals or mark the lost turn successful. A new turn is a separate once effect. No steering, fork or rollback calls exist in the allowlist.

An unknown request gets -32601 on its exact ID within 1000 ms of the injected monotonic scheduler; if transport cannot write within the bound, surface transport failure and stop waiting. Notifications get bounded redacted diagnostics; dangerous isolation events are handled explicitly, not ignored. The ordinary outbound allowlist also mechanically rejects config/value/write, config/batchWrite, externalAgentConfig/import, thread/shellCommand and config/read. No raw exceptions enter the journal.

### Replay and acceptance matrix

Each row is a required fixture family; each named variant contributes a separate denominator entry. Files use `codex-<scenario>-0.173.0.ndjson` and C2's header/provenance rules. Synthetic mutations are marked synthetic; recorded fixtures require an authorized isolated CLI run. Missing families or variants fail the suite.

| Family | Required variants / decisive observation |
|---|---|
| initialize | success, error, pre-init write refusal, simultaneous numeric 0 in both directions, string/number distinction |
| lifecycle | success, failed, interrupted, open item after turn end, delta chunk splits, duplicate journal offset, mid-turn send refused |
| command approval | item-before-request accept, decline, decline when not in availableDecisions (S4 list), two requestIds for one item, missing item, unavailable accept |
| file approval | item-before-request accept/decline, grantRoot context, final completed/failed/declined status |
| resolution | answered ack, cleared before answer, queued answer cleared, write-unknown plus resolved, duplicate resolved |
| network | known destination, same host/different ports, missing port, multiple released requests |
| permissions/questions | subset+turn scope, forbidden session scope, question ID routing, autoResolutionMs ignored, late answer |
| interrupt | pending request cleared with S4 order (turn/completed interrupted before serverRequest/resolved, no item/completed), running command survives interrupt then backgroundTerminals/clean, clean fails then tree kill, queued-send race, interrupt RPC success before terminal event, EOF before terminal |
| resume/recovery | new-process same thread/new epoch, identity mismatch, unknown prior turn, live host catch-up without new process |
| isolation | user/project/plugin sentinels, nonempty hooks, paginated MCP entries listed but toolless with null serverInfo (pass), MCP entry with tools or serverInfo (fail), stdio and http inline-table argv, unknown transport, query error, hook started, MCP elicitation decline, login preserved |
| failure/drift | unknown request bound, unknown notification, malformed/oversized frame, stdout EOF, exit, generated-file add/change/delete, version mismatch, missing fixture |

Real contract evidence must cover answered versus interrupted/cleared resolution, file-change decisions, login-preserving OD7 isolation and S4 sandbox variant A (S4 already recorded 8 approvals, 7 accepted and `git push` declined, in the documented order). Record observed timings for approval lifetime; the product expiry timer is core-owned. The 15-second UI sending label is not an expiry deadline, and autoResolutionMs is not a command/file approval timeout. No default approval deadline is invented by this adapter; C13 supplies a persisted deadline under accepted Q13. Protocol correctness metrics do not replace step-07 real-task evals.

### Interface assumptions and path ownership

| Capability | Contract |
|---|---|
| agent-adapters (dependency) | C2 session/origin/event/response shapes, fake/replay runner, injected transport/store/scheduler ports |
| protocol (through C2) | Typed request identity, errors and state vocabulary; C0 registers INV-ADAPTER-001/002/003/004 and new INV-ADAPTER-005 |
| lane-host / core-store (injected, no same-batch imports) | Stable epoch/offset journal, redaction before persistence, request-map commit, nonsecret write evidence, current lease/claim fencing; launch under a validated lane profile with the pinned codex real path; `codex mcp list --json` run under the lane profile; command tree kill (cancel fallback) |
| authorization / decision-relay | Scope and grants, owner decision, available-decision selection, persisted timeout, current request state and cleared/ack transitions |
| dispatch | Single active turn/attempt, serial key, unknown-outcome policy and owner-authorized resume |
| credentials | Pre-spawn exact-value redactor installation and safe explicit env via host; no value in adapter logs/fixtures |
| slice1-acceptance | Registers modules and performs full core/host/adapter integration after dependencies merge |

Everything implemented by C8, including local drift runner, manifest, generated types, guard tests, fixture corpus and contract runner, remains under `apps/core/src/adapters/codex/**`. C0 registration and CI invocation outside that directory are handoffs, not C8 edits. Run drift from an adapter-local test/runner so existing tests/CI can invoke it without modifying root scripts here.

Owner-approved scope exception, 2026-12-11: task 1.2 may change exactly `.oxfmtrc.json`, `.oxlintrc.json`, `knip.jsonc`, `scripts/ratchet/metrics.ts` and `scripts/ratchet/metrics.test.ts`. Only `apps/core/src/adapters/codex/generated/**` is excluded from formatting, lint, unused-code and line-length checks. Type checking, suppression counting and complete raw-file drift verification remain enabled; handwritten adapter code and neighboring directories retain their checks. Boundary tests cover the line-metric exclusion. This exception does not authorize root CI wiring or other integration edits.

## Risks / Trade-offs

- `mcpServerStatus/list` cannot be emptied by `-c` (S4 PARTIAL) → the check is "no tools and null serverInfo for every entry", plus no MCP child processes; a future pin that starts servers anyway fails the check.
- `thread/backgroundTerminals/clean` is experimental → drift CI and the contract run cover it; the lane-host tree kill is the fallback.
- CLI/schema labels can disagree with current docs (e.g. docs still describe `readableRoots`) → generator fingerprint, full-file diff and explicit field-absence tests.
- Same-thread resume can hide unknown effects → never re-arm a once effect; historical data is not fresh completion evidence.
- The codex process itself can read its credential → residual R-A9 after S4 (lane commands cannot); exfiltration limited to the lane proxy's two model hosts.

## Migration Plan

After owner acceptance and C2 merge (S4 passed 2026-12-10), generate the pinned artifacts and land offline adapter tests before enabling real dispatch. C16 composes it. Upgrade one pin and its fixtures together; rollback selects the last certified version and leaves unresolved attempts unknown rather than replaying them. No live login/config changes or agent launches occur during step 05.

## Open Questions

No renewed owner choice on OD7 or the first adapter is needed. S4 supplied the override recipe and sandbox variant. Remaining evidence for the opt-in contract run: file-change approval, `item/permissions/requestApproval`, `requestUserInput`, approval lifetime observations for C13, approvalsReviewer behaviour, token refresh under the lane profile. If the pinned version cannot satisfy OD7, the owner must approve a revised pin or scope; this change never silently drops that requirement.

### Second review: settings updates and skill invalidation (2026-12-11)

Pinned `generated/v2/TurnStartParams.ts` states that sandboxPolicy, approvalPolicy and
approvalsReviewer override this turn and subsequent turns. Therefore a
`ThreadSettingsUpdatedNotification` matching the explicitly requested readOnly to
externalSandbox/restricted transition is expected, not evidence of isolation escape.
The gate binds thread identity, cwd, approval policy/reviewer and the requested sandbox,
retains every settings field attested by the thread response. Notifications never establish
their own baseline. Unexpected or unverifiable settings and environment selection stop work.

`generated/v2/SkillsChangedNotification.ts` explicitly describes an invalidation signal
and directs clients to re-run skills/list. That query accepts cwds and forceReload
(`SkillsListParams.ts`) and returns cwd, skills and errors (`SkillsListEntry.ts`). Suspend
new work during a forced scan for the lane cwd. The same forced skills/list check runs
before thread creation and again after thread start/resume. Exactly one matching entry with no skills
and no errors permits continuation; a non-empty, missing, ambiguous or failed scan stops
work. Unrelated cwd entries do not assert that this lane loaded skills.

This is a schema-grounded protocol correction, not a claim about native notification
ordering. Task 4.2 must capture first-turn and post-resume settings notifications, verify
the requested policy is accepted, and exercise empty versus non-empty scoped skill scans
with owner-approved synthetic sentinels in the contained lane. Real results remain unrun.

Second-review redaction correction (N5): capacity or stream failures drop undecidable text and
emit a recoverable `session.error` with `message_gap_*`, using the existing C2 event contract.
No raw fallback is flushed across a possible secret boundary. The lifecycle stays usable;
recovery ignores these recoverable content gaps. Checkpoints retain only a pending-text bit,
never held text. Restoring that bit emits `message_gap_restore`; interruption/close reports
withheld text loss explicitly. Stream-count exhaustion drops remaining deltas until turn end,
keeping memory bounded and allowing final independently redacted message content through.

Second-review session-end correction (N6): shutdown synchronously fences dispatch and stops
the transport/host, then completes durable request terminalization after the already queued
journal work. Requests with no possible write become cleared; sending/written requests become
ambiguous, never answered by session loss. Each emits exactly one request.resolved with vendor
`abandoned_session_ended`, using existing C2 resolution variants. The snapshot persists endReason
and an ended flag, refuses future consumes and cannot reattach as a live session. Store failure
raises explicit request_terminalization_failed instead of claiming durable cleanup. Unsupported-request replies and their one-second bound start at frame arrival, independent
of the projection queue. Their rejection closes transport and requests host stop without waiting
for persistence or skill rescans. Durable terminalization still follows earlier journal processing;
rejection cannot replace that queue.

Second-review readiness correction (N7): DriverReadiness is opaque, frozen and backed by an
in-memory proof registry, minted through CodexDriver's protected certification path after real-path
version inspection. Runtime construction checks identity/policy binding; thread start and workReady
also require the initialize version check. prepareLaunch requires the original proof for the exact
launch context before mcp list; clones and caller-authored readiness records fail. Public events and
discovery expose plain snapshots, not transferable proof authority. The real contract obtains the
same proof for both epochs instead of constructing readiness. Tests mint through fake inspection
ports on the production driver; no fixture literal grants readiness anymore.

Third-review sandbox correction (R3-3): the pre-turn expectation is the exact sandbox
returned by thread/start or thread/resume, including its reported networkAccess. The
externalSandbox/restricted expectation becomes effective only after the positive host write
receipt for turn/start. A refused or pending write cannot authorize that settings transition;
a notification ahead of write evidence remains unverified and fails closed.

Third-review settings correction (R3-2), owner-approved deviation on 2026-12-11:
`generated/v2/ThreadSettings.ts` has more fields than `ThreadStartResponse.ts` and
`ThreadResumeResponse.ts`. Start does not report summary, personality or collaborationMode;
resume reports collaborationMode but still lacks summary and personality. No complete
baseline can honestly be inferred from these responses. The owner approved explicit unknowns
and fail-closed notification checks instead of invented defaults or trusting the first notice.
That rule stopped run 20261213-4. The lead's 2026-12-13 revision below supersedes the
blanket rejection while preserving the write fence and checkpoint format.

The field map covers every pinned ThreadSettings member at compile time. It maps sandbox to
sandboxPolicy, reasoningEffort to effort, and thread.environments to environments; all other
settings use their response names. It fingerprints all returned values, preserving explicit null
as different from unknown, and rejects extra/missing/different fields in settings notifications.
Fingerprints use canonical JSON key order and retain no instruction plaintext. Checkpoints
persist the complete field map and current written sandbox expectation. Live restore installs
that checkpoint before journal catch-up; post-restore isolation checks cannot erase/relearn it.
Old checkpoints without settings evidence fail closed in the production isolation gate.

Third-review accepted trust boundary (N7, 2026-12-11): the opaque readiness proof prevents
accidental caller-shaped or serialized readiness from bypassing checks; it is not a security
boundary against hostile code in the same process. The protected certification path can be
subclassed or invoked by in-process code, and the lane host supplies version inspection results.
The owner accepts that the lane host and adapter composition are trusted. This change does not
claim unforgeability against that trusted process or replace outer lane containment with a brand.

Task 4.2 must capture actual thread/settings/updated and skills/changed payloads under the
approved pin, both at first turn and after resume, and explicitly assess the missing-field and
write-receipt ordering limitations. Offline synthetic payloads do not satisfy that observation.

Fourth-review ordering correction (R4-1): unsupported-request response writing and its
one-second bound start at arrival, but its lifecycle protocol error is projected in journal
order after earlier frames. Transport closure and host stop remain immediate; their callbacks
must enqueue projection shutdown rather than closing the lifecycle ahead of queued work.
EOF/exit use the same ordering so shutdown callbacks cannot bypass it. A checkpoint/receive
barrier observes the completed projection and request terminalization. An earlier persisted
turn/completed is emitted before the later protocol error; no reply waits on that persistence.


### Owner-installed pin and C7 integration revision (2026-12-12)

The owner authorizes local rebase onto main e8fe3bd and re-pins the adapter to installed 0.177.3.
This supersedes the initial 0.173.0 pin above, not its historical S1/S4 evidence. Only type/schema
generation is currently authorized. Local regeneration now satisfies 1.3; CI wiring stays C16-owned.
The offline-supported pin is provisional for native acceptance: synthetic fixtures have 0.177.3
names/headers, but no fixture is relabeled recorded. The earlier requirement to record a new native
corpus in the same pin commit is deferred by this explicit owner instruction not to run the contract.

First-hand evidence: raw generated tree diff against the pre-bump tree (972 → 998 files;
26 added, 34 changed, 0 deleted). Compatibility decisions:

- ThreadStartParams and ThreadResumeParams add optional useSearchMcp; omitted, no new search capability authorized.
- ApprovalsReviewer adds guardian_subagent; production continues to send explicit user on every
  thread/resume/turn. No automatic reviewer is selected.
- Thread/ThreadSettings and start/resume/turn environment docs now say only a sole selection is
  default. The adapter introduces no environment selection; settings fingerprints still detect drift.
- McpServerStatus adds httpUrl (may include query); never logged as inventory metadata.
  ListMcpServerStatusParams adds connectorId filtering; omitted so isolation scans all capabilities.
  McpServerStatusUpdatedNotification adds durationMs; the dangerous-runtime guard remains in force.
  Review also found existing toolsError must not masquerade as an empty safe catalog; now rejected.
- New ClientRequest families include account voice settings, fs/createUniqueDirectory, thread
  environment attachment and metadata; none enters the outbound allowlist. New thread sample text
  notifications remain unrequested, safely handled by the unknown-notification path.
- Turn adds required nullable clientTurnId (opaque caller correlation); lifecycle correlation still uses the server turn id.
- Dynamic tool, image, guardian-review, rate-limit, hook, Turn/Thread metadata changes are unused;
  no dynamic tools are installed and no new approval path is silently accepted. ServerRequest and
  the command/file/permissions/input approval shapes are unchanged.
- ThreadStartResponse/ThreadResumeResponse, sandbox types and required settings members are unchanged.
  The updated verification below handles summary, personality and start collaborationMode.
  Sandbox switches only on a written receipt.

### Pinned notification envelope after 20261213-5

The [server stamps every notification](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/outgoing_message.rs#L1197-L1202).
The [flattened envelope](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/common.rs#L2258-L2271)
puts optional `emittedAtMs` alongside method and params. The old host rejected this key
before invoking the verifier. The real C7 fixture produced the lone false shape flag
on both start and resume, while identical untimestamped controls passed. The existing
session runtime passes the policy to the gate and openThread binds the response before
post-thread discovery on both paths. Preserve that wiring. Drop the validated timestamp
before checking the snapshot and keep only the existing boolean journal flags. The host
receipt remains authoritative even if the notification precedes the turn/start response.

### Lead revision after 20261213-4

The [pinned snapshot builder](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/request_processors/thread_summary.rs#L51-L96)
reports the effective resume configuration. Compare the complete 15-field shape, thread ID,
response fingerprints and current mandate. Require exact sandbox equality including network
and reject additional roots. A selected environment must match the response and be the
sole [local environment](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/exec-server/src/environment.rs#L124)
with lane cwd and no workspace roots outside that cwd. A null or empty selection must
also match the response. A notification cannot add permissions, plugins or a provider.

For missing start collaborationMode, derive the [initial default](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/session/mod.rs#L1072-L1086)
from the attested model and effort with null developer instructions. Require that same
safe shape and exact response match on resume. Unattested presentation-only summary and
personality allow only pinned enum values or null. Neither contributes authority or
supplies a new baseline. Unknown keys or missing evidence elsewhere still stop work.

The generation-only drift mode binds the owner-declared version to the executable SHA-256 before
executing only the authorized subcommand. Production discover/start still execute --version and
check initialize under C7 only after separate native approval. No claim that schema generation
proves actual CLI login, isolation, command execution, notification ordering or confinement is made.


### C7 real ContractHost preparation (owner-authorized 2026-12-12)

C7 and store/credentials are now merged. The owner explicitly expands the former injected-only
boundary: adapter-local real-host.ts composes their production modules. This is a bounded contract
harness, not C16 production dispatch or C9/C13 policy replacement. Owner approval of exact probes
is its only authority; contractAllows still chooses only exact planned command/file approvals.

All app-server and inventory processes use C7 sandboxedLauncher with a validated canonical profile
and pinned realpath/digest. A fixed loopback proxy port makes the profile hash reviewable; occupied
port fails, with no fallback. Only chatgpt.com:443 and auth.openai.com:443 are allowed; proxy credentials
are generated in memory and registered before launch. No secret is read from another agent's files.
Only Codex may read/write its own state under the C7 process-path rule; trust config remains denied.

The standalone bridge embeds C7 LaneHost/Forwarder/Journal over same-process framed ports, preserving
the real WriteFence lease/claim check and journal-before-write semantics. Every effect has a durable
create-only intent; a C7 positive write result plus its journal offset is then persisted separately.
A journaled but failed/uncertain write never becomes a positive receipt. Request snapshots, cursors
and immutable event batches commit atomically with store CAS; no ad-hoc database/file replacement.
A fresh run refuses existing database/journal or edited target state; there is no crash retry.
Only the handshake's initialize/initialized pair may share a context, with distinct durable steps.
Approval writes recheck durable sending state, effect identity and wire request id; absent request
state permits only protocol denials. Cancellation invalidates queued answers without consuming the
separately issued cleanup effect. C7 membership/reap handles descendants and stop, including inventory;
its documented double-fork-between-sweeps/PID-time-resolution limitations are unchanged.

C3 exact/pattern redaction is installed before journal writes and its StreamRedactor supplies
normalized message scanning. Raw text/output delta payloads are omitted with an explicit durable
contract_delta_omitted gap marker (contract acceptance uses completed items). Account responses keep
only account type; thread responses omit hydrated turns and preview. Bidirectional request ID collisions
cannot disable this filtering. This bridge currently supports --check only: --record fails before any
native launch because an atomic fixture sink has not been approved. It never claims recorded fixtures.

RUN-ATTESTATION.json enumerates the complete resolved runtime import closure and hashes, installed
executable and deterministic profile. The host verifies it before fixture/proxy/process effects.
The plan records exact targets and commands and all Codex-owned state effects. No actual sandbox
preflight, inventory/version execution, login, agent or external-network request ran during preparation.
Task 4.2 retains its full settings/skills/order/execution/confinement requirements and stays unchecked.

### Round-5 discovery journal minimization (2026-12-12)

Generated v2/McpServerStatus.ts explicitly permits a full httpUrl with path/query, while
HooksListEntry and SkillsListEntry carry commands, paths, descriptions and error strings.
Pattern/registered-secret scanning cannot recognize an unknown secret embedded in a URL path.
The real C7 bridge now projects all result.data discovery replies to counts and predicate flags
before journaling; names, endpoints, tool metadata, hook/skill bodies and diagnostic strings are
discarded. The configured lane cwd is represented only by validity/match flags.

Because C7 delivers persisted records to the adapter, a bounded one-shot in-memory cache supplies
predicate-equivalent minimal live replies to the unchanged production isolation checks. Only
the pagination cursor remains opaque in memory; outgoing journal copies also omit its value.
C7 still writes the original request bytes to the agent. Missing, mismatched, repeated or
capacity-lost summary delivery returns an RPC error, never guessed empty evidence. Restoring a
summary without its volatile evidence therefore cannot pass isolation. This contract host does
not support native replay capture; --record remains refused. Counts preserve actual cardinality
in the journal, and synthetic placeholder objects preserve emptiness/error/activation predicates
for live checks without disclosing the original payload.

Round-5 approval correction: RUN-PLAN.md now requests the Codex-owned ~/.codex read/write exception
as one explicit item, including persistent test history and in-process-tool/model disclosure (S4
residual). Untrusted policy can auto-run known-safe read-only commands before the strict harness
rejects them, so unexpected-command detection is observational. Deny Keychain dialogs and stop.
The revised -c recipe still needs measurement on 0.177.3. Native execution requires the C7
own-tty fix and fresh owner approval. The previous one-run F4 exception is superseded.

The lead authorized merging the reviewed local C7 branch at 26aae17 on 2026-12-12.
The contract embeds the lane host in the runner. Plan preparation and verification use C7's
controllingTty for that process, never a caller-provided device. Only the resolved device can
be granted. No resolution means no numbered terminal grant. The reviewed layout is reused
for all launches and the host checks the terminal again before each invocation. This plan
has ownTty=null. A different terminal changes the profile hash and requires fresh approval.
See C7's design for the limitations on new pseudo-terminals and reuse of an attached device.

For this detached contract, the foreground Bun supervisor spawns the verifier and runner
in separate new sessions. Both require positive macOS `ps` evidence of no controlling tty.
An unavailable lookup refuses this contract even though C7 itself safely grants no device.
The supervisor receives Ctrl-C, forwards one signal and drains the child's output until exit.
The [approval plan](../../../apps/core/src/adapters/codex/RUN-PLAN.md) links the 0.177.3
command paths. PTY support is available but defaults to pipes for an omitted tty argument.
The probes need no interactive input. Explicit interactive PTY requests remain a run risk.

## Owner environment revision (2026-12-12)

C7 accepts authenticated lane CONNECT on 127.0.0.1:39877 and forwards only chatgpt.com:443
and auth.openai.com:443 to the explicit unauthenticated HTTP upstream 127.0.0.1:10080.
No inherited proxies, bypass list or direct fallback. In Codex rust-v0.177.3,
[ChatGPT auth selects the chatgpt.com base](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/model-provider-info/src/lib.rs#L460-L479).
[Responses uses that provider](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/codex-api/src/endpoint/responses_websocket.rs#L726-L728)
and [changes only the scheme](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/codex-client/src/provider.rs#L89-L98).
WSS therefore needs no third host. API-key routing to api.openai.com remains outside this run.

The contract opts into a C7 deny on the entire Codex skills subpath, including .system.
This requires a narrow ProfileInput/render change because the launcher renders again from
validated input. Editing the review artifact alone cannot change launch behavior. Other
callers keep their existing profiles. The pinned [configuration schema](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/config.schema.json)
defines skills.include_instructions, skills.bundled.enabled, cloud.skills.enabled and
features.skill_catalog_deltas. Disable all four. Recheck forced lane-cwd discovery before
each contract turn, including resume, in addition to both thread checks and invalidations.
An unreadable or nonempty result stops the run. Owner skills stay in place.

### Discovery audit after 20261213-3

In rust-v0.177.3 [skills and hooks](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/v2/plugin.rs#L31-L67) have only data.
[MCP](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/v2/mcp.rs#L118-L126) alone carries a nullable nextCursor.
Correlate pages by outgoing MCP request ID. Missing or malformed MCP pagination fails
isolation. The skills check never reads a cursor. The third run's 17 entries alone
required refusal. Counts cannot attribute them to a particular root.

[The app-server](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/request_processors/catalog_processor.rs#L544-L636)
reloads config per cwd and combines effective plugin roots with a forced host snapshot.
Disabled entries can still be listed. The contract requires zero entries and zero errors.
The [root resolver](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/ext/skills/src/host_roots.rs#L101-L125) combines the following sources.

- [Layer roots](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/ext/skills/src/host_roots.rs#L128-L187) use [config folders](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/config/src/state.rs#L227-L239).
  The user roots are `$CODEX_HOME/skills`, `$HOME/.agents/skills` and
  [the .system cache](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/skills/src/lib.rs#L63-L73). The lane inherits no CODEX_HOME
  override. [System and project layers](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/config/src/loader/mod.rs#L166-L175) supply
  `/etc/codex/skills` (macOS real path under /private/etc) and project `.codex/skills`.
- [Repository discovery](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/ext/skills/src/host_roots.rs#L233-L258) walks `.agents/skills` from the cwd through
  the [selected project marker](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/ext/skills/src/host_roots.rs#L390-L449), normally
  [the nearest .git](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/config/src/project_root_markers.rs#L5). Cover all ancestors
  regardless of marker visibility, without changing the lane cwd or accessing owner trees.
- [Extra roots start empty](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/ext/skills/src/host_service.rs#L150-L184).
  The adapter never sends [skills/extraRoots/set](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/request_processors/catalog_processor.rs#L639-L651).
  The [host service](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/ext/skills/src/host_service.rs#L320-L353) drops system roots
  when bundled skills are off.
- [Plugin support defaults on](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/features/src/lib.rs#L2115-L2120).
  Add `features.plugins=false` to the launch recipe. The [effective flag](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/config/mod.rs#L2014-L2022)
  disables [both snapshots and plugin loading](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core-plugins/src/manager.rs#L1069-L1100),
  including custom plugin roots.

The contract-only C7 rules deny reads of the user roots, Codex plugin tree, every path
component named `skills` and [skill manifests](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/ext/skills/src/loader/mod.rs#L21)
even in otherwise granted directories. This also excludes ordinary lane files with those
names. Synthetic Seatbelt tests compare the contract profile, a broader read grant and a
control with those denials off. Only an approved native run can establish the live count.

The owner approved one contract-only config/read per initialized epoch with the lane cwd and
includeLayers=false. The pinned [provider list](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/config_manager_service_model_providers.rs#L171-L205)
hides some endpoints and groups distinct authentication mechanisms together. The [effective configuration](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/config_manager_service.rs#L149-L190)
therefore has to pass through host memory. Use a dedicated reserved ID and the C7 effect fence.
The ordinary RPC allowlist stays closed. Before journaling, reduce the entire response to
allowlisted field names and a verdict, including on failures. Retain the selected ID only in
epoch memory to compare both thread provider fields and settings. Persist comparison flags and
instruction source counts. Require ChatGPT account evidence because API-key routing uses a
different host. The provider label alone grants nothing. Refuse endpoint and authentication
overrides and require the exact name `OpenAI` and OpenAI auth with Responses for custom providers.

### Provider wire audit after run 20261213-2

In rust-v0.177.3, [includeLayers=false produces None](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/config_manager_service.rs#L186-L201).
[ConfigReadResponse](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/v2/config.rs#L402-L411) skips that field during serialization.
Accept omitted or null `layers` only, even though ts-rs declares a required nullable key.
An empty array also fails. The effective `config` is required. Origins never enter the journal.

- [Config.model_provider](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/v2/config.rs#L281-L290) is nullable without a skip attribute.
  Require its presence. Null selects the default. [Additional fields](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/v2/config.rs#L317-L318)
  are flattened. Optional maps, endpoints, headers and auth overrides already handle absence
  and null. [Custom provider fields](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/model-provider-info/src/lib.rs#L151-L236) with defaults
  still need positive name, authentication and wire API evidence for the reviewed shape.
- [GetAccountResponse.account](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/v2/account.rs#L639-L649) is nullable without a skip attribute.
  Require a [ChatGPT tag](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/v2/account.rs#L20-L31). Missing or null account data cannot establish login.
- [Start](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/v2/thread.rs#L201-L207) and [resume](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/v2/thread.rs#L491-L497) require a thread and
  a provider string. The [nested provider](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/v2/thread_data.rs#L243-L247) is required too.
  Keep both equality checks on the projected flags.

## Fixed command presentation for native probes (owner decision, 2026-12-13)

Run 6 established the session shell path `/bin/zsh` on the reviewed host. Only the
contract disables [login shell selection](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/tools/handlers/unified_exec.rs#L158-L186)
and denies zshenv reads in C7. [Codex builds argv](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/shell.rs#L24-L33)
and [renders it with shlex](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/item_builders.rs#L54-L62).
Compare the full wire string with a literal built from the reviewed plan.
Never parse, unquote or execute it in the harness. Keep that string in completion evidence.
The [run plan](../../../apps/core/src/adapters/codex/RUN-PLAN.md) pins each string and documents
the restricted path alphabet for the redirection, shell selection and quoting sources.

[Command items](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/v2/item.rs#L379-L417)
carry source and plugin fields. The [approval builder](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/bespoke_event_handling.rs#L731-L781)
omits them. Check each frame's command, cwd and one exact unknown action independently.
Bind approvals by thread, turn, item and RPC ID to the verified agent item. Any contradictory
provenance fails. Only the interrupt phase holds a verified request open for cancellation.
The [synthetic C7 matrix](../../../apps/core/src/adapters/codex/contract-commands.test.ts)
exercises both gates without using a live agent.

Run 7 confirmed that the [unified exec watcher](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/unified_exec/async_watcher.rs#L339-L347)
can finish an agent start with a different [source](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/v2/item.rs#L1208-L1217).
The [error path](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/unified_exec/async_watcher.rs#L399-L407) uses the same source.
Accept unifiedExecStartup only on a completion bound to that exact agent item. A process ID
may appear late. User shell and unified exec interaction events cannot supply probe evidence.

The [resume processor](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/request_processors/thread_processor.rs#L4805-L4819)
can send a [restored usage notice](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/request_processors/token_usage_replay.rs#L35-L66)
while post-resume isolation checks are pending. Remember the validated response offset and
thread until one later validated usage notice or the first send. Discard that historical
notice without emitting a second usage charge. This exception applies only to resume.
See the [remaining probe audit](../../../apps/core/src/adapters/codex/CONTRACT-FRAMES.md)
for the terminal, cancellation, file and denial evidence boundaries.
