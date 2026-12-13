# Spec Delta

## Purpose

Translate an isolated, version-pinned Codex app-server session into the common agent contract, preserving request identity and lifecycle evidence for safe dispatch and owner decision relay.

Owner-approved deviation, 2026-12-11: the read-only thread / externalSandbox turn revision additionally requires real in-lane command execution and outer-profile confinement after thread/resume. The prior 0.173.0 download is accepted once despite crossing AGENTS.md N5; future downloads or executions of network-sourced executables/scripts require prior explicit owner approval. This records acceptance requirements, not evidence that the real contract passed.

## ADDED Requirements

### Requirement: Pinned schema and drift gate

The current offline-supported CLI SHALL be codex-cli 0.177.3 (owner-installed pin, 2026-12-12; native acceptance remains unrun), with types generated using `--experimental`, a generation manifest and matching versioned fixtures. Regeneration against the exact pin SHALL fail on any unexplained file/content drift. Other versions SHALL be untested and require exact-version owner opt-in without waiving safety gates. Invariant: INV-ADAPTER-002.

#### Scenario: Version or generated output changes
- **WHEN** the binary version differs, generation adds/removes/changes a file, or a pin bump leaves old fixtures without re-recorded evidence
- **THEN** the version/drift acceptance gate is red and no silent update occurs
- **AND** the owner may opt into an untested version only after required protocol/isolation checks pass; unsupported required fields still block readiness

#### Scenario: Network-sourced executable authorization
- **WHEN** verification would download or execute an executable or script from the network, including a previously downloaded generator
- **THEN** work stops before that action and explicit owner approval is requested for the download or execution
- **AND** the one-time acceptance of the prior 0.173.0 download does not authorize later downloads or executions

#### Scenario: Production driver verifies the executable and server
- **WHEN** the Codex AgentDriver discovers or starts an instance
- **THEN** its capabilities declare testedVersions and approval coverage, and its host executes `--version` on the validated lane profile's agentRealPath
- **AND** initialize must report that same version; an unpinned version is untested and workReady refuses thread/start, thread/resume and turns until exact-version owner opt-in, with all other readiness gates retained

#### Scenario: Approval policy leaves a coverage gap
- **WHEN** the mandate uses approvalPolicy never or granular approvals with every approval field false
- **THEN** the driver reports the ungated actions as coverage gaps and does not claim complete approval coverage

### Requirement: Bidirectional stdio initialization

The adapter SHALL use newline-delimited JSON-RPC envelopes over lane-host stdio, omitting jsonrpc on the wire. It SHALL complete initialize then initialized before operational calls, route by method/id presence, and separate client request IDs from server request IDs. Malformed frames SHALL not be echoed raw. Invariants: INV-CRED-001; new INV-ADAPTER-005 (wire identity and lifecycle fidelity).

#### Scenario: ID zero and simultaneous request directions
- **WHEN** a client response and a server request both use numeric 0 while fragmented or batched JSON arrives
- **THEN** the method-bearing frame is treated as a server request, the result/error frame resolves only the client request, and notification frames do neither
- **AND** string "0" is not conflated with numeric 0; handshake failure prevents thread/turn start

#### Scenario: Experimental cleanup is declared at initialization
- **WHEN** the production initialize parameters are built
- **THEN** capabilities.experimentalApi is true before operational calls, including thread/backgroundTerminals/clean

### Requirement: Thread turn and item lifecycles remain distinct

The adapter SHALL bind a persistent thread to the current session, track each turn and its open items, and emit normalized lifecycle/message/plan/usage events. It SHALL retain completed, failed and interrupted turn statuses and actual item statuses. A turn response or agent message SHALL NOT establish task completion. Invariants: INV-ADAPTER-005, INV-DISPATCH-001, INV-DISPATCH-005.

#### Scenario: Streaming and terminal evidence
- **WHEN** thread/start returns a thread, turn/start returns an inProgress turn, and item/started, deltas, item/completed and turn/completed follow
- **THEN** stable threadId, turnId and itemId identities accompany their normalized observations, repeated observations do not duplicate logical entities, and only turn/completed supplies the terminal turn status
- **AND** a non-interrupted turn with an unclosed item remains non-quiescent for dispatch even after turn/completed

#### Scenario: Secret spans message chunks
- **WHEN** an exact secret value is split across message deltas
- **THEN** streaming redaction withholds the undecided suffix so neither emitted events nor their persisted journal contain a secret fragment that could reconstruct the value
- **AND** the production driver requires the host's streaming scanner before raw journal persistence; an incomplete message may discard its withheld suffix on interruption or close

#### Scenario: Attempted mid-turn send
- **WHEN** send is requested while a turn is still active
- **THEN** it is refused as busy without turn/start or steering; a later fix turn requires a separate authorized caller operation

### Requirement: Approval requests correlate independently of items

Every approval SHALL preserve requestKey = (laneId, connEpoch, typed JSON-RPC requestId), plus threadId, turnId, itemId, method and available action details. Item-start observations SHALL not themselves create approvals. Request mappings SHALL survive core restart via committed journal processing. Invariants: INV-APPROVAL-001, INV-APPROVAL-002, INV-ADAPTER-005.

#### Scenario: Item starts before its approval request
- **WHEN** item/started announces commandExecution or fileChange, followed by its requestApproval with a different JSON-RPC id
- **THEN** one request.opened is emitted for that requestKey using the already observed item details, and its response echoes requestId rather than itemId or approvalId
- **AND** multiple requests for one item remain separate requests; duplicate journal delivery creates no additional logical request

#### Scenario: Missing item or insufficient details
- **WHEN** a request arrives without a recorded item or with conflicting/missing action context
- **THEN** the adapter preserves the request fields and marks the missing context without inventing command, cwd, changes or permissions
- **AND** authorization cannot auto-allow the incomplete action; uncertainty goes to the owner

### Requirement: Resolved distinguishes acknowledgement from clearing

serverRequest/resolved SHALL correlate by threadId and requestId within its source connection epoch. A positively recorded response delivery followed by resolution SHALL acknowledge that response; resolution without a sent response SHALL clear the request and supersede queued answers. Ambiguous delivery SHALL remain unknown. Item completion SHALL remain a separate outcome. Invariants: INV-APPROVAL-002, INV-OUTBOX-002, INV-ADAPTER-005.

#### Scenario: Answered request
- **WHEN** the host records the authorized response write and later journals matching serverRequest/resolved
- **THEN** request.resolved carries answered evidence allowing decision-relay to leave sending for its chosen allowed/denied state
- **AND** later item/completed records execution success, failure or decline without revising the owner decision into a different grant

#### Scenario: Cleared before answer
- **WHEN** serverRequest/resolved arrives before any response write, including cleanup by turn start, turn completion or interruption
- **THEN** the request becomes cleared, decision-relay can mark superseded(cleared), and a queued response fails its send gate without bytes sent

#### Scenario: Lost response write acknowledgement
- **WHEN** an in_flight response lacks conclusive host write evidence, even if a resolved notification later appears
- **THEN** the adapter reports the evidence as ambiguous rather than treating resolution alone as proof the intended answer was delivered
- **AND** it performs no automatic resend and escalates the unknown outcome to the owner

#### Scenario: Receipt callback arrives after resolution
- **WHEN** processing receives serverRequest/resolved before the host returns its durable write receipt
- **THEN** a write evidence offset before the first resolved offset produces answered, while a later write or uncertain receipt remains ambiguous
- **AND** duplicate resolved notifications cannot move that first boundary or emit another resolution event

### Requirement: Decision mapping does not delegate policy to Codex

The adapter SHALL map authorized Allow once to accept and Deny to decline. Allow for task SHALL remain a core grant, with accept sent separately for each eligible request. It SHALL never send acceptForSession or policy amendments. Supplied availableDecisions SHALL constrain accept; decline SHALL always be allowed, even when not listed (S4). Invariants: INV-ADAPTER-004, INV-AUTHZ-001, INV-OUTBOX-004.

#### Scenario: Scoped grant and unsupported decision
- **WHEN** authorization supplies a current matching task grant for a non-tier-3 request
- **THEN** only accept is sent for that request, never acceptForSession, acceptWithExecpolicyAmendment or applyNetworkPolicyAmendment
- **AND** an accept excluded by availableDecisions is refused to the owner; tier-3 and uncertain actions still require the owner

#### Scenario: Deny when decline is not listed
- **WHEN** the owner denies a command request whose availableDecisions is `["accept", {acceptWithExecpolicyAmendment}, "cancel"]`
- **THEN** the adapter sends `decline` for that requestId, never `cancel` or an amendment

#### Scenario: Refused acceptance leaves the owner a denial path
- **WHEN** an accept is refused before dispatch by a stale current-state gate or the host conclusively reports not_written
- **THEN** the request remains open for a fresh owner decline with a new effect identity, and that decline is written when its current fences pass
- **AND** the refused effect cannot be replayed and uncertain writes remain non-retryable

### Requirement: Network approval retains destination uncertainty

A request with networkApprovalContext SHALL normalize as network access, not shell execution. Grants SHALL distinguish host, protocol and port and account for one approval releasing multiple requests to that destination. Missing port evidence SHALL not become an all-ports grant. Invariants: INV-AUTHZ-001, INV-APPROVAL-002, INV-ADAPTER-005.

#### Scenario: Same host different ports
- **WHEN** requests target one host on different ports, or the pinned payload supplies only host/protocol
- **THEN** a grant for one known destination cannot authorize another or an unknown port, and incomplete destination scope is routed to the owner
- **AND** the request remains network-specific even if it also includes command text

### Requirement: Permission widening and questions remain owner decisions

item/permissions/requestApproval SHALL route as sandbox widening and return only the owner-approved subset with turn scope. item/tool/requestUserInput SHALL preserve question IDs and route to the owner; autoResolutionMs SHALL never authorize an automatic answer. Invariants: INV-AUTHZ-001, INV-APPROVAL-002, INV-ADAPTER-005.

#### Scenario: Requested permissions and structured answers
- **WHEN** the owner approves a subset of requested permissions or answers a current structured question
- **THEN** the permission response contains only that subset with scope turn, never session; the question response uses the original question IDs and answer arrays
- **AND** a question timer alone sends no answer; expiry/clear blocks late answers on the old requestKey

### Requirement: Interrupt waits for terminal observation

Cancellation SHALL register the turn-completion waiter, call turn/interrupt for the current threadId and turnId through the fenced attempt effect sequence, then call `thread/backgroundTerminals/clean` (`experimentalApi`), with a lane-host command tree kill as fallback. turn/completed(interrupted) is the terminal evidence; RPC success is not. The approval decision cancel SHALL NOT replace task cancellation. Invariants: INV-DISPATCH-003, INV-OUTBOX-002, INV-ADAPTER-005.

#### Scenario: Cancel races with a queued answer
- **WHEN** an owner cancel commits before an approval response is in flight
- **THEN** no queued response is sent, turn/interrupt targets the active turn and cleared requests become superseded
- **AND** if the process exits before terminal evidence, the adapter reports loss rather than successful interruption; an already in_flight answer is not resent

#### Scenario: Interrupt with an approval pending
- **WHEN** turn/interrupt is sent while a command approval is pending
- **THEN** the adapter accepts turn/completed(interrupted) arriving before serverRequest/resolved for that request, and the request's item ending with no item/completed, as the documented order (S4); the request becomes cleared and the item's outcome is recorded as interrupted without completion evidence
- **AND** interrupted open items are closed without fabricating item/completed; after request cleanup and a clear host process check, the next authorized turn may start without an unnecessary tree kill

#### Scenario: Running command survives interrupt
- **WHEN** a command (for example `sleep 45`) is still running after turn/completed(interrupted)
- **THEN** the adapter calls thread/backgroundTerminals/clean, and if a command process remains after the clean bound it calls `killCommandTree()` on the C2 lane control port (implemented by the lane host); cancellation is reported complete only when no command process of the turn remains

### Requirement: Resume restores a thread without replaying an uncertain turn

Explicit owner re-dispatch MAY resume by threadId in a new app-server process, but SHALL initialize, reapply isolation/sandbox/approval policy and use a new connEpoch. Old pending requests SHALL not migrate. A live lane-host reconnect SHALL consume its journal without creating another server or turn. Invariants: INV-OUTBOX-002, INV-DISPATCH-007, INV-APPROVAL-002.

#### Scenario: New process resume and lost turn
- **WHEN** owner-authorized re-dispatch resumes a recorded thread after process loss
- **THEN** thread/resume uses its threadId, verifies the returned identity, and never reads a rollout file or supplies history/path overrides
- **AND** only a separately authorized new turn may be started; resuming history cannot change an unknown prior turn into success or resend its approvals
- **AND** after validating the resume response and before the first send, discard at most one same-thread restored token usage notice with a valid turn ID and valid usage counters. Never project it as live usage. Keep ordinary thread, isolation and turn checks for all other notices.

### Requirement: OD7 isolation precedes agent work while preserving login

Every Codex launch SHALL use the S4-measured `-c` recipe (design "Launch isolation recipe": features hooks, apps and memories off, default plugins disabled, `notify=[]`, and one inline table per configured MCP server named by `codex mcp list --json`), an explicit environment and the existing CLI-owned login. talktalk SHALL not read/write login files, change CODEX_HOME or persist config changes. Isolation uncertainty SHALL block readiness. Invariant: INV-ADAPTER-003.

#### Scenario: Hooks and MCP disabled before first turn
- **WHEN** a process starts with user, project and plugin hook/MCP sentinel configurations in an isolated S4 fixture
- **THEN** no sentinel executes, hooks/list shows zero effective hooks, and after thread/start every entry of every page of mcpServerStatus/list has no tools and `serverInfo` null (configured servers stay listed; `-c` disables them but cannot remove them, S4) before turn/start
- **AND** the same checks run for the started/resumed thread; `account/read` still confirms the CLI's own login without talktalk opening auth files

#### Scenario: Contract shell startup isolation
- **WHEN** the supervised contract prepares either app-server epoch
- **THEN** require `-c allow_login_shell=false` and deny reads of zshenv, .zshenv and their compiled .zwc variants even under broader profile read grants. Ordinary launches retain their existing defaults.

#### Scenario: Owner-approved fixed shell for the four native probes (2026-12-13)
- **WHEN** a command starts, requests approval or completes in the real contract
- **THEN** require the phase's exact `/bin/zsh -c '<probe>'` display, lane cwd and one unknown action with the exact inner script. Reject bare scripts, login shells, other shells, added arguments, combined commands, retries and any differing byte.
- **AND** require agent provenance at start and reject conflicting approval metadata. Bind each ordinary approval to that checked item, thread and turn. Decline invalid approvals and stop. Hold the valid sleep approval pending for interrupt without accepting it.
- **AND** only item/completed may report unifiedExecStartup or agent, with the same verified agent start, thread, turn, item ID, exact command, action and cwd. Require null pluginId and scriptPath on both items. A process ID may be assigned at completion and cannot replace item identity.
- **AND** use the fixed absolute sentinel path as one unquoted word containing only ASCII letters, digits, slash, dot, underscore and hyphen. Refuse other paths before launch.

#### Scenario: Per-server override shape
- **WHEN** the configured MCP servers are one stdio server `a` and one HTTP server `b`
- **THEN** the argv contains `-c mcp_servers.a={enabled=false, command="/usr/bin/false"}` and `-c mcp_servers.b={enabled=false, url="http://127.0.0.1:9/"}`, never a bare `mcp_servers.<n>.enabled=false` (which breaks config loading for some transports, S4)
- **AND** any names needing quoting appear as literal keys inside a single TOML value for `mcp_servers` before those simple paths. The pinned CLI splits every dot on the left of the first equals sign.

#### Scenario: Isolation drift at startup or runtime
- **WHEN** isolation queries fail, return a hook, return an MCP entry with tools or a non-null serverInfo, or hook/started or mcpServer/elicitation/request occurs
- **THEN** readiness is blocked or session.error is raised and further work is stopped through the host
- **AND** an elicitation receives the pinned decline response, never acceptance; no owner opt-in can waive OD7

#### Scenario: Isolation evidence is incomplete or a runtime feature activates
- **WHEN** hooks/list omits the queried cwd, MCP exposes starting/connected runtimeStatus, a pluginId or resources, or the session observes mcpServer/startupStatus/updated, mcpServer/event/stream/notification, mcpServer/oauthLogin/completed, item/autoApprovalReview/*, an unsolicited thread/settings/updated policy, a non-empty or unverifiable scoped skills/changed rescan, or a hookPrompt item
- **THEN** readiness or further work is refused and the host is asked to stop
- **AND** every new elicitation receives a decline even after isolation is already broken

### Requirement: Sandbox and approval policy are explicit and pin-correct

Every start/resume/turn SHALL send the mandate's approvalPolicy and approvalsReviewer user. Thread start/resume SHALL send sandbox read-only. Every turn SHALL send sandboxPolicy externalSandbox with networkAccess restricted, only behind a validated outer lane profile. Unsupported fields and missing outer isolation SHALL block readiness. Invariants: INV-SEC-001, INV-ADAPTER-003, INV-AUTHZ-003.

#### Scenario: Pin-correct thread and turn policy
- **WHEN** an attempt starts or resumes a thread and subsequently starts a turn
- **THEN** thread parameters use `sandbox: "read-only"` and turn parameters use `sandboxPolicy: { type: "externalSandbox", networkAccess: "restricted" }`
- **AND** the authorized real-contract run verifies this exact combination; S4's workspace-write or omitted thread sandbox is not counted as that evidence

#### Scenario: Real command executes under the corrected sandbox combination
- **WHEN** the authorized opt-in real-Codex contract starts a read-only thread and a turn with externalSandbox and restricted network access under the validated lane profile
- **THEN** an approved command actually executes inside the lane, evidenced by command-item completion/exit and its expected nonsecret observable result
- **AND** RPC acceptance, approval delivery, agent prose and synthetic replay cannot substitute for that execution evidence

#### Scenario: A turn after resume remains confined by the outer profile
- **WHEN** the authorized real contract resumes the thread in a new connection epoch with read-only explicitly reapplied and starts a separately authorized turn with externalSandbox explicitly reapplied
- **THEN** an approved in-lane command executes and an owner-approved forbidden-target probe is denied by the outer lane profile, leaving its target unchanged
- **AND** sanitized execution and denial evidence identifies the resumed thread, new epoch and validated profile; missing evidence leaves real-contract acceptance incomplete


#### Scenario: Missing sandbox feature in pinned schema
- **WHEN** a policy needs `readableRoots` or `workspaceWrite.readOnlyAccess` (rejected by codex 0.173.0 as no longer supported), or the transport has no validated outer lane profile
- **THEN** the adapter does not invent a wire field, does not fall back to `workspaceWrite` or dangerFullAccess, and readiness fails with the compatibility limitation shown to the owner
- **AND** every new turn sends externalSandbox explicitly, every thread start/resume sends read-only explicitly, and no thread request fabricates an externalSandbox mode

### Requirement: Unknown requests and forbidden methods fail closed

Unknown notifications SHALL produce bounded redacted diagnostics. Unknown requests SHALL receive a JSON-RPC error or deny response within 1 injected scheduler second and surface session.error. The adapter SHALL forbid config/value/write, config/batchWrite, externalAgentConfig/import and thread/shellCommand. Only the approved real contract MAY use config/read for the provider check below. Invariants: INV-ADAPTER-001, INV-CRED-001.

#### Scenario: Owner-approved contract provider inspection (2026-12-12)

- **WHEN** the pinned contract process initializes in either epoch
- **THEN** the contract sends one fenced config/read for the lane cwd with includeLayers=false before opening the thread
- **AND** C7 discards the effective configuration, origins and error text before persistence, retaining only allowlisted observed field names and validation status
- **AND** the owner's custom OpenAI Responses provider with OpenAI authentication, supports_websockets and no base_url is eligible with ChatGPT login
- **AND** an explicit provider base URL, disallowed endpoint, competing auth, missing proof or thread provider mismatch prevents turns

#### Scenario: Unknown method and malformed input
- **WHEN** an unknown method with an ID, a notification without an ID, or an invalid JSON frame arrives
- **THEN** the request gets -32601 with its original typed ID within the bound, the notification is safely summarized and ignored, and the malformed frame causes a typed transport error without raw logging
- **AND** blocked writes or disconnects surface failure rather than waiting indefinitely or choosing an allow decision

#### Scenario: Live requests cannot masquerade as history or another thread
- **WHEN** a live server request contains an invented historical flag or an approval names another threadId
- **THEN** historical does not suppress request handling, and a mismatched thread request is declined and flagged rather than reaching authorization for the current session

#### Scenario: Lifecycle protocol error is terminal
- **WHEN** a lifecycle protocol error occurs and later server requests arrive
- **THEN** the transport closes, the host is asked to stop, and requests are declined while writable or explicitly flagged after close; none is silently discarded or accepted

### Requirement: Replay fixtures and real contracts are separate gates

Replay SHALL use the pin's sanitized versioned NDJSON fixtures and deterministic expectations for lifecycle, correlation, clear/ack, interrupt, resume, isolation, drift and loss. Missing fixtures SHALL fail offline without record fallback. Real contracts SHALL be opt-in and cannot count as run merely because replay passes. Invariants: INV-ADAPTER-001 through INV-ADAPTER-005, INV-CRED-001.

#### Scenario: Upgrade and replay matrix
- **WHEN** a supported CLI pin is upgraded
- **THEN** the same change includes regenerated types and newly recorded/sanitized contract fixtures for the new version, with old/new schema and behaviour differences reviewed
- **AND** ordinary tests never spawn the installed Codex; record mode requires explicit authorization and TT_REAL_AGENTS=1

#### Scenario: Real harness exercises the shipped adapter
- **WHEN** an authorized real-contract run drives command/file approvals, interruption and resume
- **THEN** it uses production CodexSession, CodexRequests, CodexResolution, decisionResponse and CodexRecovery.cancel through injected real host ports
- **AND** missing real host entry refuses startup before native work; a parallel harness implementation or synthetic host cannot establish real acceptance

### Requirement: Critical errors

Acceptance MUST catch wrong-request answers, cleared-request sends, false resolution acknowledgements, inherited hooks/MCP, forbidden methods/decisions, unsupported sandbox fallback, leaked secrets and retries of uncertain sends. Every such error SHALL block readiness or acceptance. Invariants: INV-ADAPTER-001 through INV-ADAPTER-005, INV-APPROVAL-002, INV-OUTBOX-002, INV-CRED-001.

#### Scenario: Protocol negative controls
- **WHEN** requestId is replaced with itemId, a cleared request is answered, a resumed connection reuses an old epoch or an isolation assertion is bypassed
- **THEN** the corresponding test fails on observable wrong bytes, wrong lifecycle evidence or forbidden execution, rather than only checking internal helper calls

### Requirement: Acceptance metrics

The acceptance report SHALL enumerate the design's replay matrix, count each required scenario and all forbidden outbound methods/decisions, and report pin/drift/S4/real-contract gates separately. Targets SHALL be 100% replay cases passing and zero critical errors. Invariants: INV-ADAPTER-001 through INV-ADAPTER-005.

#### Scenario: Adapter evidence bundle
- **WHEN** randomized replay tests pass 10 repetitions and the generated schema is checked
- **THEN** the report shows passed/total replay cases, unknown-request response bounds, zero forbidden writes, and no generated diff
- **AND** it cites baseline lanes.byAgent.codex = 98 and relays.decisionRelays = 42 only as motivation; missing S4 or opt-in real-contract evidence remains an explicit red or unrun gate

#### Scenario: Expected settings update and empty skill invalidation
- **WHEN** a settings notification matches the thread identity and explicitly requested sandbox/approval policy, or skills/changed refreshes to an empty error-free skills/list entry for the queried cwd
- **THEN** the session continues, while work is fenced during the asynchronous skill check
- **AND** unexpected policy or other changed settings, a non-empty scoped skill set, or missing/failed evidence stops work; task 4.2 verifies this ordering in the real lane

#### Scenario: Caller-authored readiness cannot authorize work
- **WHEN** a caller supplies a ready-shaped object, a serialized proof copy, or a proof from another session/policy/launch context
- **THEN** runtime/lifecycle construction or work gates refuse it before thread/start, turns or inventory execution
- **AND** only the original driver-minted proof after real-path version checking and a matching initialize version permits operational work

#### Scenario: Message capacity loss remains explicit and recoverable
- **WHEN** message redaction exhausts its byte or stream bound, or live restore loses withheld text
- **THEN** undecidable text is dropped and a recoverable message_gap event is recorded without ending the host or releasing raw text

#### Scenario: Session end terminates every pending request durably
- **WHEN** the session closes, exits or loses its transport
- **THEN** after previously queued journal work, pending requests emit one terminal request.resolved with abandoned_session_ended provenance, cleared for unsent responses and ambiguous for possibly written responses
- **AND** a protocol rejection cannot replace earlier queued persistence, and ended request snapshots cannot resume live work

#### Scenario: Unsupported request arrives behind slow projection work
- **WHEN** a server request is unsupported while a prior store commit or skills rescan is pending
- **THEN** its error reply starts at frame arrival, and a blocked reply closes transport within one injected second of arrival
- **AND** host shutdown does not await that projection queue, while durable pending-request terminalization preserves the earlier journal work

#### Scenario: Startup skills match runtime isolation rules
- **WHEN** the adapter checks isolation before and after thread start/resume
- **THEN** it forces skills/list for the lane cwd and requires exactly one matching entry with empty skills and errors, using the same rule as skills/changed

#### Scenario: The owner has installed skills

- **WHEN** the supervised contract starts or resumes with a populated owner skills directory
- **THEN** the outer profile denies the pinned binary reads of user, system and project skills trees, including .system and ancestor .agents/skills, the Codex plugin tree and skill manifests
- **AND** the launch disables plugins, bundled and cloud skills, skill instructions and catalog deltas and the adapter never registers extra roots
- **AND** before each probe turn the contract repeats forced lane-cwd discovery, journals counts without metadata and refuses the turn on nonempty or unverifiable evidence
- **AND** non-empty, missing, duplicate or failed evidence refuses readiness before a turn

#### Scenario: Sandbox expectation follows reported and written evidence
- **WHEN** a thread response reports its sandbox and a later turn/start is pending or refused
- **THEN** settings must still match the reported thread sandbox, including networkAccess
- **AND** only a positively written turn/start permits the requested externalSandbox transition

#### Scenario: Complete settings evidence persists across live restore
- **WHEN** a settings notification arrives initially or after live restore
- **THEN** the current thread and every response-attested field must match, except the sandbox transition supported by a positive turn/start write receipt
- **AND** the checkpoint restores field fingerprints and unknown markers before journal catch-up; rechecking isolation does not reset the baseline

#### Scenario: Pinned response cannot attest a settings field
- **WHEN** the pinned start/resume response omits a settings field, including summary, personality or start's collaborationMode
- **THEN** retain unknown markers, validate unattested summary and personality against their pinned nullable enums, and require the default collaboration mode with the verified model and effort and null developer instructions
- **AND** reject missing or unknown fields, a different thread, environment outside the lane, altered reviewer, approval policy, sandbox including network or writable roots, permission profile, provider, or any other drift. Never learn a baseline from a notification.

#### Scenario: Settings evidence in the real contract journal
- **WHEN** the C7 contract host receives thread/settings/updated
- **THEN** use the live isolation gate and verified provider identity before persistence and journal only fixed boolean match flags for this notification
- **AND** accept the pinned optional emittedAtMs envelope field only as nonnegative safe integer metadata, discard it before persistence and reject unknown envelope fields. Neither server time nor a pending response substitutes for the local write receipt.
- **AND** deliver a matching snapshot from epoch memory for live revalidation only once. Replayed flags or missing evidence cannot authorize a transition.

#### Scenario: Unknown request cannot erase earlier terminal evidence
- **WHEN** turn/completed is queued behind a held store commit and an unknown request then arrives
- **THEN** its rejection reply still starts at arrival with the one-second bound, and the host is stopped without waiting for persistence
- **AND** turn.completed is projected before the later session.error in journal order; transport-close and host-exit callbacks cannot close the lifecycle ahead of those queued frames


#### Scenario: Owner-authorized schema-only pin preparation
- **WHEN** the owner authorizes only schema generation from the installed 0.177.3 executable
- **THEN** generation-only validation checks its approved realpath digest and complete generated bytes without --version or agent execution, and synthetic fixtures remain labeled synthetic
- **AND** task 1.3 may complete locally, while native 4.2 and newly recorded fixtures remain unrun until separate owner approval of the concrete C7 host run plan


#### Scenario: Discovery metadata cannot leak through the real host journal
- **WHEN** MCP, hooks or skills discovery returns endpoint URLs, commands, paths, descriptions, errors or extension metadata, including an unregistered secret in a URL path
- **THEN** the real contract host journals only discovery counts and predicate flags, and strips opaque pagination cursor values from outgoing journal copies
- **AND** skills/list and hooks/list carry no cursor in the projected replies, while mcpServerStatus/list requires an explicit string cursor or null terminator
- **AND** the production isolation checks retain their refusal behavior and pagination through minimal live evidence; absent or lost volatile evidence fails closed, never reconstructing successful isolation from a summary
