# Design

## Context

See `proposal.md` and `specs/codex-adapter/spec.md`. S1 exercised codex-cli 0.173.0 start, streaming, command approval and new-process resume. It did not prove file-change approval, interrupt, OD7 isolation or nested sandboxing. Those remain explicit gates; this document is not a claim that S4 ran.

First-hand inputs, read 2026-12-10:

- `spikes/s1-core-runtime/src/codex-protocol/CODEX_VERSION`, `RequestId.ts`, `InitializeParams.ts`, `ClientRequest.ts`, `ServerRequest.ts`, `ServerNotification.ts`, and `v2/*` generated types; `src/codex-client.ts` and `src/codex.ts` supply the observed wire shape.
- `docs/architecture/overview.md` §2.5/§2.5.1, §2.6.1–2.6.4, §7.2, §8.4–8.5, §10–12, especially OD7 and RC5. These are the controlling product decisions.
- [Official app-server protocol](https://learn.chatgpt.com/docs/app-server): current reference to cross-check lifecycle, not a substitute for the pinned schema.
- [Official configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference) and [0.173.0 config schema](https://raw.githubusercontent.com/openai/codex/rust-v0.173.0/codex-rs/core/config.schema.json): hook/MCP setting names; presence in a schema does not prove override merge behaviour.
- [0.173.0 MCP CLI source](https://raw.githubusercontent.com/openai/codex/rust-v0.173.0/codex-rs/cli/src/mcp_cmd.rs): list/get load configuration; their payload is not safe to log as arbitrary metadata.
- ADR 0001 §4, ADR 0003 §2.4 and `docs/security.md` S1/S5.

## Goals / Non-Goals

**Goals:** pin-correct wire envelopes, durable correlation, exact acknowledgement evidence, enforced OD7 launch preconditions and replayable faults.

**Non-Goals:** reimplement the outbox/authz/attention/store/lane host, silently upgrade the pin, or use new upstream features simply because current docs describe them. No new framework or irreversible architecture choice.

## Decisions

### Version manifest, generated code and drift

Keep `CODEX_VERSION` initially `codex-cli 0.173.0`, generated files under `generated/`, a manifest with generator arguments/source hash, a local `check-drift.ts`, and tests/fixtures under this change's owned adapter directory. The checker verifies the executable's version, runs `codex app-server generate-ts --out <temporary-output>`, canonicalizes only generator-declared formatting/path headers, and compares the complete file set and bytes to the checked-in generated output. Added/deleted files are drift, not just modified tracked files. JSON schema generation can supply runtime validators, with the same pin and fingerprint. No downloading or running third-party install scripts is part of this checker.

Default tests use captured generated schema/fake generator output; a CI/pin-maintenance environment must explicitly supply the approved pinned generator binary. `--check` is read-only for tracked files and never updates snapshots. A pin bump requires schema diff, re-recorded fixtures, replay comparison, S4 compatibility and real contract results in the same change. Owner opt-in for an untested version does not make it tested and cannot waive isolation/schema safety. The generic driver distinguishes that opt-in from its version status.

Observed differences to preserve in tests:

| Local S1 0.173.0 type | Consequence |
|---|---|
| ThreadStartParams/ThreadResumeParams have `sandbox` | Do not send a thread-level `sandboxPolicy` copied from turn/start examples |
| TurnStartParams has `sandboxPolicy` and mutable cwd/policy | Reapply the mandate every new turn; refuse mid-turn send |
| CommandExecutionRequestApprovalParams lacks availableDecisions | Respect it if present as a validated extension; otherwise use only the pinned supported decision subset |
| NetworkApprovalContext has host/protocol, no port | Preserve port as unknown unless a validated source supplies it; never infer a wildcard grant |
| SandboxPolicy has no readableRoots | Do not fabricate the field; S4 must validate a supported configuration path or choose the tested externalSandbox variant |
| PermissionsRequestApprovalResponse requires scope | Send explicit `turn`, even if newer prose permits omission |
| ThreadResumeResponse says disabledPluginIds does not yet filter capabilities | Never use that field as proof that MCP/plugins are disabled |

Alternative: handwritten protocol types or current-docs-only implementation. Rejected because both hide CLI drift. If regeneration contradicts the S1 version label, the manifest fails review and the owner/lead resolves the pin; do not patch generated types by hand.

### Launch isolation recipe and evidence gate

Produce an argv array, never a shell command string. The concrete recipe to certify in S4 begins with:

```text
codex app-server
  -c features.hooks=false
  -c features.plugin_hooks=false
  -c features.plugins=false
  -c features.apps=false
  -c notify=[]
  -c approvals_reviewer="user"
  -c mcp_servers.<validated-server-id>.enabled=false  (one per effective server)
```

The strings after `-c` are individual TOML override arguments; quoted `"user"` is literal TOML content in that argument. Server IDs must be encoded as TOML key segments by a tested encoder, never interpolated into shell syntax. If the pin needs the older `features.codex_hooks` alias, S4 records that exact verified spelling in the manifest rather than sending speculative keys silently.

Do not claim `-c mcp_servers={}` clears merged inherited tables: that replacement behaviour is not established by the evidence read here. S4 must certify a complete pre-launch deny recipe across user, project and plugin sources, including newly introduced server names and feature aliases. A CLI-mediated configuration discovery may supply names to the per-server recipe, but only if the pinned source and S4 prove that discovery itself starts no hooks/MCP/helper commands, writes no config and covers all effective layers. Capture it only in memory, extract safe names, never journal full config/env/headers, and never read the owner's config files directly. If safe exhaustive discovery or an equivalent tested whole-map replacement cannot be proven, C8 stays not ready. This is a precise S4 pass condition, not a fallback to inherited configuration.

The owner/home context remains the CLI's existing login context; no alternate CODEX_HOME, auth-file copy or config/value/write. The host builds an explicit environment from configured PATH/proxy, required OS variables, TT_* identifiers and C3-authorized secret values. No spreading process.env. Only Codex accesses its own login. `account/read {refreshToken:false}` supplies readiness facts; token refresh/login itself remains CLI-owned and requires its normal owner flow.

After initialize/initialized and before work: call hooks/list for the worktree; every returned entry must have an empty hooks array and no unresolved errors. An empty top-level data array is not required when empty cwd entries are returned. Exhaust mcpServerStatus/list pagination and require zero server entries. After thread/start or thread/resume, repeat hooks/list with threadId (omit cwds) and MCP status checks before turn/start. Fail if config reload/change makes the guarantee uncertain. Runtime hook/started, MCP tool activity or elicitation raises isolation_broken, blocks further work and requests host stop; an elicitation is answered with the pinned decline shape. Assertions detect drift but are not substitutes for preventing startup hooks.

Alternative: change CODEX_HOME. Rejected because it loses the owner's login (OD7). Alternative: disable tools only after app-server starts. Rejected because a startup hook/MCP side effect may already have occurred. No network enumeration/startup experiment is run during this authoring task.

### Session and sandbox lifecycle

The adapter consumes the C2 transport port supplied by the lane host; it does not spawn an uncontained child. Initialization is a client request, followed by initialized notification once its response succeeds. Route incoming envelopes by method/id presence, with separate request tables for each direction. ID 0 is valid. Frame size, UTF-8 chunking and error handling are bounded; stderr is a redacted diagnostic stream, not protocol evidence.

thread/start creates a thread for the attempt; turn/start begins only when none is active. Observe thread/started, turn/started, item/started, message deltas, item/completed and turn/completed. A terminal item is not a terminal turn, and a terminal turn with open items is not a quiescent candidate. Text completion reports content, not success. Plan and token usage update their typed projections. Unknown optional usage fields remain absent.

Set approvalsReviewer=user so Codex does not autonomously review requests behind talktalk's authorization path. Use the S4-certified approvalPolicy/sandbox configuration, initially testing the S1 untrusted/read-only path and the intended worktree-write path. `thread/start` and `thread/resume` use sandbox; `turn/start` uses sandboxPolicy. If externalSandbox is selected, only an already verified outer Seatbelt launch may use it. An unsafe or absent outer profile is fatal; dangerFullAccess is not a compatibility fallback. Readable-root limitations and coverage gaps are visible at dispatch. Source: S1 generated types and overview §2.5.1/§11.1.

### Durable requests, resolution and effects

Request mapping persisted through injected ports contains `{laneId, connEpoch, requestId, threadId, turnId, itemId?, method, requestVersion, state, authorizedDecision?, writeEvidence?, resolvedAt?, itemStatus?}`. requestId retains its JSON string/number type. Item and optional approvalId are detail only. Receive records use journal `(laneId, offset)` as dedup key. Store commits request mapping before scheduling an answer; an unanswered item/started observation creates no approval.

| Input/evidence | Normalized result and consumer obligation |
|---|---|
| item/started then requestApproval | Record item first, open request using its own requestKey; fallback to request fields if item missing |
| Authorized decision, current send gate | Response `{id: requestId, result: {decision: accept or decline}}`; once effect with attempt serial key |
| Positively recorded host write then matching serverRequest/resolved | request.resolved answered; C13 completes sending to the chosen allowed/denied state |
| resolved with no write, including cleanup on new/completed/interrupted turn | request.resolved cleared; C13 superseded(cleared), queued response invalidated |
| in_flight write status uncertain | request.resolved ambiguous if resolved arrives; keep outcome unknown, no resend |
| item/completed | Actual execution status recorded separately; no evidence of which unanswered decision the owner chose |

The host needs a durable nonsecret record of successful write acceptance/order, separate from merely scheduling a write. A crash between writing and recording remains ambiguous. Even positive write evidence plus resolved is the architecture's delivery acknowledgement, not proof of tool execution; clear/answer races and actual item outcomes remain separate. Source: overview §2.5.1, §2.2, §7.2, RC5. Alternative: mark allowed when enqueue succeeds. Rejected because it reports delivery before evidence exists.

Allow for task is implemented only by C9's core-held grant and C13's per-request accept. Do not send acceptForSession, exec-policy or network-policy amendments. Respect availableDecisions when supplied; invalid lists cause refusal. Network context changes the action class to network; absent port stays unknown. Permission grants use approved subset plus scope turn. Questions use `{answers: {questionId: {answers: [...]}}}`; no auto-answer from autoResolutionMs. Every decision requires C9/C13's current scope; incomplete action context goes to the owner.

### Interrupt, resume and error containment

Interrupt uses turn/interrupt `{threadId, turnId}` as an idempotent effect after queued sends are superseded. Its RPC success is not a completed cancellation. Wait for turn/completed interrupted, process any cleared requests, and preserve unknown state on EOF without terminal evidence. Do not send the approval decision cancel as task cancellation.

Core restart with a surviving host replays existing journal offsets; it does not start a new app-server, resume or turn. After process loss, an owner-authorized new attempt may initialize a new process and thread/resume by ID only, with a new epoch and rechecked policy/isolation. Compare returned thread ID/cwd/policy with expected values. Hydrated history is historical; it cannot re-open approvals or mark the lost turn successful. A new turn is a separate once effect. No steering, fork or rollback calls exist in the allowlist.

An unknown request gets -32601 on its exact ID within 1000 ms of the injected monotonic scheduler; if transport cannot write within the bound, surface transport failure and stop waiting. Notifications get bounded redacted diagnostics; dangerous isolation events are handled explicitly, not ignored. The outbound allowlist also mechanically rejects config/value/write, config/batchWrite, externalAgentConfig/import and thread/shellCommand. No raw exceptions enter the journal.

### Replay and acceptance matrix

Each row is a required fixture family; each named variant contributes a separate denominator entry. Files use `codex-<scenario>-0.173.0.ndjson` and C2's header/provenance rules. Synthetic mutations are marked synthetic; recorded fixtures require an authorized isolated CLI run. Missing families or variants fail the suite.

| Family | Required variants / decisive observation |
|---|---|
| initialize | success, error, pre-init write refusal, simultaneous numeric 0 in both directions, string/number distinction |
| lifecycle | success, failed, interrupted, open item after turn end, delta chunk splits, duplicate journal offset, mid-turn send refused |
| command approval | item-before-request accept, decline, two requestIds for one item, missing item, unavailable decision |
| file approval | item-before-request accept/decline, grantRoot context, final completed/failed/declined status |
| resolution | answered ack, cleared before answer, queued answer cleared, write-unknown plus resolved, duplicate resolved |
| network | known destination, same host/different ports, missing port, multiple released requests |
| permissions/questions | subset+turn scope, forbidden session scope, question ID routing, autoResolutionMs ignored, late answer |
| interrupt | pending request cleared, queued-send race, interrupt RPC success before terminal event, EOF before terminal |
| resume/recovery | new-process same thread/new epoch, identity mismatch, unknown prior turn, live host catch-up without new process |
| isolation | user/project/plugin sentinels, nonempty hooks, paginated MCP, query error, hook started, MCP elicitation decline, login preserved |
| failure/drift | unknown request bound, unknown notification, malformed/oversized frame, stdout EOF, exit, generated-file add/change/delete, version mismatch, missing fixture |

Real contract evidence must cover answered versus interrupted/cleared resolution, file-change decisions, login-preserving OD7 isolation and S4 sandbox variant. Record observed timings for approval lifetime; the product expiry timer is core-owned. The 15-second UI sending label is not an expiry deadline, and autoResolutionMs is not a command/file approval timeout. No default approval deadline is invented by this adapter; C13 supplies a persisted deadline under accepted Q13. Protocol correctness metrics do not replace step-07 real-task evals.

### Interface assumptions and path ownership

| Capability | Contract |
|---|---|
| agent-adapters (dependency) | C2 session/origin/event/response shapes, fake/replay runner, injected transport/store/scheduler ports |
| protocol (through C2) | Typed request identity, errors and state vocabulary; C0 registers INV-ADAPTER-001/002/003/004 and new INV-ADAPTER-005 |
| lane-host / core-store (injected, no same-batch imports) | Stable epoch/offset journal, redaction before persistence, request-map commit, nonsecret write evidence, current lease/claim fencing |
| authorization / decision-relay | Scope and grants, owner decision, available-decision selection, persisted timeout, current request state and cleared/ack transitions |
| dispatch | Single active turn/attempt, serial key, unknown-outcome policy and owner-authorized resume |
| credentials | Pre-spawn exact-value redactor installation and safe explicit env via host; no value in adapter logs/fixtures |
| slice1-acceptance | Registers modules and performs full core/host/adapter integration after dependencies merge |

Everything implemented by C8, including local drift runner, manifest, generated types, guard tests, fixture corpus and contract runner, remains under `apps/core/src/adapters/codex/**`. C0 registration and CI invocation outside that directory are handoffs, not C8 edits. Run drift from an adapter-local test/runner so existing tests/CI can invoke it without modifying root scripts here.

## Risks / Trade-offs

- No proven exhaustive -c recipe yet → S4 blocks apply/readiness until it proves zero startup/runtime inheritance; no inherited-mode fallback.
- CLI/schema labels can disagree with current docs → generator fingerprint, full-file diff and explicit field-absence tests.
- Same-thread resume can hide unknown effects → never re-arm a once effect; historical data is not fresh completion evidence.
- Login home remains readable by Codex processes → known R-A9; network scope/outer sandbox apply, without claiming the login secret is hidden from Codex itself.

## Migration Plan

After owner acceptance, C2 merge and S4 pass, generate the pinned artifacts and land offline adapter tests before enabling real dispatch. C16 composes it. Upgrade one pin and its fixtures together; rollback selects the last certified version and leaves unresolved attempts unknown rather than replaying them. No live login/config changes or agent launches occur during step 05.

## Open Questions

No renewed owner choice on OD7 or the first adapter is needed. Remaining evidence gates are S4's complete override recipe, peer/sandbox compatibility, and actual approval lifetime observations for C13. If the pinned version cannot satisfy OD7, the owner must approve a revised pin or scope; this change never silently drops that requirement.
