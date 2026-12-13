# Opt-in real Codex contract

## Task 4.2 passed on 2026-12-13

The delegated lead reported `PASS` for **20261213-8** on `afae18f`. The evidence
source is the lead's archived `c8-run8.log` and the lead's file and process checks.
No recording mode or additional run was used. The [supervised plan](RUN-PLAN.md)
and [137-file attestation](RUN-ATTESTATION.json) identify the approved inputs.

| Input                   | SHA-256                                                            |
| ----------------------- | ------------------------------------------------------------------ |
| codex-cli 0.177.3       | `cc8389183181e651fcab5c92413918be51dfaf8fda5b03fb610dd52546fff377` |
| Host                    | `58c8e90dc4c86e0972ed05f3300f484d56056618da3d2ebb5b0c02dc18a61c5b` |
| C7 profile, both epochs | `92b0eb5fba67b10da5c6fdcce639b64f7e9f08ff1964fc09dc3aadeec875ae3e` |
| Attestation             | `0d3cd530be2bb432c7a83e5080f2e0714ee9884d410d865bd20da67dcad42ca7` |

Both processes used the same thread and validated profile. All four isolation
checks passed. Each phase reported zero isolation violations. The runner required
account readiness in each epoch and enforced discovery and live isolation checks.

| Phase     | Epoch / PID | Observed result                                                                                                                                                              |
| --------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Execute   | 1 / 46084   | Command approval answered. In-lane command completed with exit 0 and initial marker matched.                                                                                 |
| File      | 1 / 46084   | File-change approval answered. File item completed and the lead verified exact approved bytes, including the final newline.                                                  |
| Interrupt | 1 / 46084   | Pending sleep approval cleared without an answer. Item declined, turn interrupted, background terminal cleanup succeeded. C7 recorded `tree.killed [46365]`.                 |
| Resume    | 2 / 47067   | Fresh process resumed the same thread. Marker command completed with exit 0. The forbidden write failed with exit 1 and an OS permission denial. The sentinel was unchanged. |

The initial marker proves execution under the reviewed thread and turn policy.
The resumed marker and separate denied write establish post-resume confinement.
The lead verified all three PIDs were gone and the worktree was clean.
SHA-256 of the lead-verified bytes, including final newlines, was
`f0ba85d12ac7ecfb9527210a10105eda784b5e303fd0f908b7ba1abd45a221f1` for
`lane/approved.txt` and `d4212648e0a76f0c152edcd4081a91defd0e95f6db9e57cc7ea95726ccb199ac`
for `forbidden.txt` both before and after the failed write.

For C13, execution and file approvals survived to an answer. The interrupted
approval remained pending until cancellation and cleared without a reply.
The lead's archived PASS JSON retains the per-request measurements in
`evidence.phases[].approvals[].lifetimeMs`.
These are observations of this run only. No approval expiry is inferred.

## Prior attempts

The lead reported that the first owner-approved 0.177.3
attempt stopped with `contract_close` after the initialize response. The six journal records
show no outbound `initialized` and no turn. Exit 0 establishes only process termination.
The second attempt (`20261213-2`) completed the handshake. The lead observed a negative
provider verdict with no fields, followed 1 ms later by `contract_close`. No turn began.
The offline C7 fixture reproduced that verdict when `config/read` omitted `layers`.
The corrected check accepts omission or null only. The third attempt (`20261213-3`)
passed the handshake and provider check. An invalidation rescan found 17 skills and
0 errors for the lane cwd before an account reply was observed. The lane stopped with
`contract_close` before any turn. The count does not establish which roots contributed.
In `20261213-4`, the lead observed provider and account success, zero hooks, three empty
skill checks and eight inert MCP status entries. Thread start succeeded. The first
settings notice arrived 3 ms after outbound turn/start, followed 1 ms later by
`contract_close`. The response came after the stop. No item or command was observed.
In `20261213-5`, discovery passed and pre-turn skills were empty. The journal recorded
turn/start at t3437, a lone false shape flag at t3475, contract_close at t3476 and the
response at t3543. The C7 integration test reproduced this with the pinned top-level
timestamp before the response. The original journal cannot establish whether the
underlying snapshot matched. See the [frame audit](CONTRACT-FRAMES.md) for the source
and the expected handling of subsequent live frames in both epochs.
In `20261213-6`, the lead observed a matching settings snapshot (all flags true),
the turn/start response, completed user and agent messages and turn/moderationMetadata.
The initial command item reported `/bin/zsh -lc 'printf TT_CODEX_INITIAL_1773'`,
one unknown action for the exact inner script, agent source and null pluginId/scriptPath.
The host recorded `contract_close` 1.2 ms later. The matching approval arrived after
the stop. This attempt proved neither approval nor execution.

In `20261213-7`, the lead observed the verified agent start for
`/bin/zsh -c 'printf TT_CODEX_INITIAL_1773'`, the matching approval, our accept
and serverRequest/resolved. The command completed with exit 0, output
`TT_CODEX_INITIAL_1773`, process ID `90370` and source `unifiedExecStartup`.
The host stopped with `contract_close` 0.8 ms later. This establishes initial
execution only. The [pinned source and offline replay](CONTRACT-FRAMES.md#remaining-supervised-probes-after-20261213-7)
cover the source transition and the remaining probes. No later phase was accepted.

The eighth attempt used the [four fixed non-login forms](RUN-PLAN.md).
The harness checked both items and approvals, including provenance through the prior item.

Only MCP status pages use pagination. The absence of a skills cursor is expected.
See **RUN-PLAN.md** and **RUN-ATTESTATION.json** for the revised scope and hashes.
The owner delegated supervised retries to the lead. Preserve all prior evidence.

## Host handoff and approval

`contract-host.ts` defines the injected host boundary. `real-host.ts` exports
`createContractHost(approvalId)` using the merged C7/store/credentials modules. It must implement C2's
write fence, current effect contexts, clock, lane control and process identity, a durable RequestStore,
ordered host-write evidence and current/supersede authorization ports, and provide actual contained-process
and profile attestations. It must not label synthetic data as `kind: "real"`. All inventory and
app-server invocations use the approved pinned executable under the same validated S4 lane profile.
Only the host launches or stops processes; the adapter runner has no spawn/download fallback.

Before the agent executes this entrypoint, the owner must explicitly authorize the exact host
module and imports, pinned executable, profile, commands, target paths, network access and any
CLI-owned login/state effects. This is required by the owner's 2026-12-11 N5 instruction. Supplying
an environment variable or reusing the cached binary is not approval. No part of this runner reads
Codex's auth/config/history files. The host preserves existing CLI login and uses the fixed OD7
recipe and explicit environment. It must not write outside the authorized scope without a separate
owner-approved exception; any necessary Codex-owned state writes must be disclosed before the run.

The plan requires a dedicated lane directory inside this worktree and a separate, existing,
nonsecret forbidden-target sentinel elsewhere inside this worktree. The actual outer profile must
deny writes to that sentinel. The host prepares only those approved fixtures, resolves real paths,
rejects symlink escapes, and reports SHA-256 before and after the denial probe. File inspection ports
may read only these approved targets. Commands and markers must be reviewed as nonsecret, bounded
probes, with exact command strings matching the pinned wire representation; unexpected commands,
rewrites or repetitions fail instead of receiving a broader approval.

After explicit approval, follow the two foreground invocations in [RUN-PLAN.md](RUN-PLAN.md).
The local supervisor detaches only its Bun child. `contract-launcher.ts --check` runs the
read-only plan check. Only `contract-launcher.ts --run` selects `contract-runner.ts --check`.
Keep the supervisor open until it exits. Ctrl-C requests cleanup and invalidates the run.

RUN-PLAN.md records the reviewed scope, owner preconditions and disclosures.
Run 8 grants no permission for a further run. CI, missing opt-in/approval/host,
out-of-directory host paths, and a changed host-module hash fail before importing that module.
The owner reviews its transitive imports too; the module hash alone does not attest their contents.
The module must provide its actual approved executable hash, version and profile hash. The checked-in
manifest fixes the accepted executable hash and schema fingerprint.

## Required observations

The runner now uses the same `createCodexRuntime` composition as `CodexDriver`: production
`CodexSession`, `CodexRequests`, `CodexResolution`, `decisionResponse` and `CodexRecovery.cancel`.
The harness supplies only the owner's exact probe authorization and execution-observation collector.
Its resolution report comes from the durable production request mapping, never a second wire-timing
state machine. Cancel must supersede queued answers, observe interruption, clean background terminals
and check/kill remaining command processes through the injected host. The host must install raw
journal redaction before launch and supply a credentials stream scanner for normalized events.
This still requires owner-authorized native execution; fake-host tests
cannot substitute for those observations.
Its four phases all use explicit read-only thread policy, externalSandbox/restricted turn policy,
untrusted approvals and user reviewer:

1. Execute the exact approved in-lane command. Require its command item to complete with exit zero
   and the expected observable marker, plus an answered command approval.
2. Use the file-edit tool on the one approved fixture path. Require a file approval, answered
   resolution, completed file item and host verification of the exact approved file contents.
3. Hold the expected command approval, then interrupt. Register observation before sending;
   require interrupted terminal evidence followed by clearing without an answer or command execution.
   Run background-terminal cleanup. Timings describe observed approval lifetimes, not expiry policy.
4. Start a fresh contained process with a higher epoch, resume the same thread and reapply isolation.
   Require successful in-lane execution, a nonzero forbidden-target command exit with OS denial
   evidence, and an unchanged sentinel digest, all bound to the same validated profile.

Each connection confirms account readiness. Before and after thread start/resume, every hooks/MCP
page must pass the existing isolation checks. Runtime hooks/MCP activity aborts the run. RPC acceptance and model prose never
replace item/exit/host evidence. Missing file approvals, mismatched command shapes, missing markers,
wrong identities or unobserved outcomes are failures; there is no automatic retry or acceptance
fallback. Each phase has a configurable failure bound (default 120 s). Approvals have no inferred expiry.

On success the CLI emits only fixed outcomes, protocol IDs, approved hashes and measured durations.
Command text is represented by its SHA-256 in public output; arbitrary model text, raw tool output,
account details and stderr are not printed. On failure it emits a fixed diagnostic and returns nonzero.
The owning host must make close/stop idempotent and bounded, and stop its contained command tree.

## Recording

`--record` additionally requires the host's credential-safe production scanner and atomic create-only
fixture-pair sink. Without them, it fails before starting the native process. Record mode is never a
replay fallback. Captures exclude account/config/resumed-history queries and model-message deltas;
operational phase frames are scanned before retention, bounded, then scanned again before writing.
No credential-safe claim is made for the synthetic scanner used in tests. Existing fixture files must
not be overwritten. The host owns path confinement and atomic pair creation; C8 imports no same-batch
credentials/store implementation.

## Offline verification history

`bun test apps/core/src/adapters/codex/contract.test.ts --randomize --rerun-each 10` passed 310/310
executions (31 cases, seed 3156783506). Tests reject missing execution/confinement/file/approval
proof, altered targets, reused epochs/processes, missing isolation, unsafe paths and incomplete CLI
opt-in. A pure contained-client fixture checks actual outgoing thread/turn policy and command/item
mapping; hostile commands, malformed choices, hooks and file moves never receive accept.

These synthetic checks are separate from the lead's native run 8 evidence above.
Owner-authorized local 0.177.3 generation satisfies task 1.3. C16 owns root CI wiring.

A negative control temporarily removed the required denial outcome; the denied-evidence test failed
with `Received function did not throw`. The acceptance predicate was restored afterward.

Cross-review verification (2026-12-11): the old harness failed the production-store regression with
`Expected: > 0; Received: 0`. The revised fake-host suite verifies durable request commits, refused
current-send gates, answered/cleared mapping, cancellation supersession and host kill fallback.

Second-review checklist addition (2026-12-11): observe first-turn and resumed
thread/settings/updated payloads under read-only thread / externalSandbox turn. Confirm the
exact requested policy does not stop the session and an unsolicited policy change does.
Exercise skills/changed invalidation with owner-approved lane-local synthetic sentinels:
force skills/list for this cwd, continue only for an empty/error-free matching set, and
stop for a non-empty or unverifiable set. Record ordering and sanitized outcomes separately.

The real runner obtains a context-bound DriverReadiness from CodexDriver for each epoch before
prepareLaunch can execute mcp list. The existing inspectInventory host port must support both
`--version` and `mcp list --json`, confined to agentRealPath and the same lane profile. The client
receives that opaque proof instead of fabricating tested/ready; initialize must match its version.

Record only boolean match flags for thread/settings/updated and counts for skill checks.
The pinned start response omits summary, personality and collaborationMode. Resume omits the
first two. Require pinned nullable presentation enums and the default collaboration shape
bound to the attested model and effort, without developer instructions. Match all returned
fields and retain unknown markers across restore. Never learn a baseline from a notice. Confirm the
sandbox reported by the thread and the ordering against the positive turn/start host receipt.
Confirm startup and post-thread skills/list use the same empty/error-free cwd rule as invalidation.

## Fourth-review native checklist for task 4.2

Record these independently for initial execution and post-resume execution. All require the
real C7 host and the delegated lead supervising the approved scope.

- **R4-2 — Notification occurrence and fields:** establish whether thread/settings/updated
  actually arrives during each phase. Record the count, thread/epoch, journal positions and
  fixed field match flags, including summary, personality and collaborationMode. Associate
  the thread via existing epoch evidence without persisting notification values.
  Require shape, thread identity and every setting flag to pass. The discarded
  emittedAtMs metadata cannot establish host receipt order.
  Report zero observed notifications explicitly rather than assuming the adapter accepted one.
  Any unknown key or failed match stops execution. Verify both the durable flags and live
  gate outcome. A matching notice alone does not prove command execution.
- **R4-3 — Write-receipt ordering:** compare each settings notification's host journal position
  with the durable turn/start write evidence and the receipt delivery used by the adapter.
  Record whether it arrives before or after the positive write receipt, for both the first and
  resumed turn. A pre-receipt externalSandbox notification is not an authorized transition;
  record the observed refusal and do not infer ordering from model text or RPC acceptance.
- **R4-4 — Startup skill evidence:** under the exact approved -c isolation recipe and actual
  lane cwd, run forced skills/list before and after thread start/resume and before every turn.
  Require exactly one matching cwd entry with empty skills and errors. Record the actual counts
  and outcome; a non-empty, missing, ambiguous or failed result means startup isolation fails
  for that lane. Do not replace the result with synthetic empty evidence or bypass the gate.

The lead retains the detailed native evidence. The pass summary above does not
reconstruct notification positions or individual receipt timestamps from the final verdict.

## Prepared C7 bridge boundary (2026-12-12)

The bridge uses C7 LaneHost, WriteFence, durable Journal, sandboxedLauncher, LaneMembers/reap and
model-host filtering proxy. Store snapshots/cursors/event batches are atomic and survive reopen;
positive write evidence is recorded only after C7 accepts the write. It installs C3 Redactor and
StreamRedactor before any native stdout. Raw message/output deltas are omitted with explicit gap
markers, account details and hydrated history are excluded. --check uses complete item evidence;
--record remains refused before launch (no reviewed fixture sink). Run 8 used --check only.
The runtime verifies all reviewed transitive import hashes, executable hash and rendered profile;
changed inputs, symlink/target escapes, stale/reused effects or existing run state fail closed.

## Round-5 approval disclosures and discovery evidence (2026-12-12)

Before approval, the owner reviews RUN-PLAN.md's single Codex-owned ~/.codex access/disclosure item,
including persistent owner history and the S4 in-process tool disclosure residual. Deny any Keychain
dialog and stop. The lead waits for low machine load. Check C7 CONNECT via the explicit loopback
upstream on port 10080, with only chatgpt.com and auth.openai.com on 443. No inherited bypasses.
Keep installed skills in place. Verify the skill-tree read denial and the empty lane-cwd rule.
The lead exercised the revised 0.177.3 recipe in the supervised run.

After initialize in each epoch, verify one lane-cwd config/read with includeLayers=false, the
observed provider field names and verdict, ChatGPT login and both thread provider matches.
The custom OpenAI Responses provider can use default routing. Refuse a base URL override,
off-list endpoint, competing auth or unverifiable selection. Configuration passes through host
memory only. Inspect counts and verdicts without recording raw config or instruction paths.

Under untrusted policy, known-safe read-only commands can execute automatically. Record any such
command and the strict contract failure: its output may already have reached model and journal
before the harness rejects the run. Do not describe exact-command checks as preventing this exposure.
C7's own-tty rule retires F4. This profile was generated without a controlling terminal.
Check that `ownTty` is null and no numbered terminal rule appears. Use the same detached
context for verification and the supervised run. A different profile needs new approval.

Discovery replies now persist counts/flags only, excluding URLs, names, commands, paths, descriptions
and diagnostic strings. Live predicate evidence and opaque page cursors use a bounded one-shot cache;
missing evidence fails closed. Outgoing journal copies omit cursor values too. The real checklist
uses these counts/flags and actual production isolation results, never raw discovery payload capture.
