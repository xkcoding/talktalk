# Opt-in real Codex contract

Task 4.2 remains **UNRUN / incomplete**. The runner and its offline acceptance tests exist, but this
checkout has no supplied, validated real `ContractHost` bridge. The S4 spike host uses fixed paths
outside this worktree and is not an authorized fallback. No new native executable was run for this
implementation. The earlier two schema-only invocations do not authorize a real agent run.

Lead disposition, 2026-12-11: C7 (`lane-host-sandbox`) is not merged. The owner approved deferring
this real acceptance run until after C7 merges; explicit owner authorization is required at that
time. This change supplies the runner and offline checks, not the real host bridge. Task 4.2 remains
unchecked, and every required real observation below still applies. Both CLI modes fail closed
when the real host entry is missing, including when the other approval inputs are supplied.

## Host handoff and approval

`contract-host.ts` defines the injected host boundary. The owning integration supplies a reviewed
adapter-local TypeScript module exporting `createContractHost(approvalId)`. It must implement C2's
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

After those prerequisites and explicit approval, the intended invocation is:

```sh
TT_REAL_AGENTS=1 \
TT_CODEX_CONTRACT_APPROVAL='<owner-approved-run-id>' \
TT_CODEX_CONTRACT_HOST='<absolute path to reviewed adapter-local host module>' \
TT_CODEX_CONTRACT_HOST_SHA256='<reviewed module sha256>' \
bun apps/core/src/adapters/codex/contract-runner.ts --check
```

These are required inputs, not a presently runnable command. CI, missing opt-in/approval/host,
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
This still requires the deferred real C7 bridge and owner-authorized execution; fake-host tests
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
fallback. The 120-second phase bound is a harness failure bound, not an approval-expiration deadline.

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

## Offline evidence and remaining blocker

`bun test apps/core/src/adapters/codex/contract.test.ts --randomize --rerun-each 10` passed 310/310
executions (31 cases, seed 3156783506). Tests reject missing execution/confinement/file/approval
proof, altered targets, reused epochs/processes, missing isolation, unsafe paths and incomplete CLI
opt-in. A pure contained-client fixture checks actual outgoing thread/turn policy and command/item
mapping; hostile commands, malformed choices, hooks and file moves never receive accept.

These tests are synthetic. They are not the owner's required real command-execution or post-resume
confinement evidence. Task 4.2 stays unchecked until a real host is supplied, its concrete run is
approved, and every required observation passes. Task 1.3 separately awaits the lead's owning-CI
invocation review; no matching schema invocation was found in this checkout's `.github` or scripts.

A negative control temporarily removed the required denial outcome; the denied-evidence test failed
with `Received function did not throw`. The acceptance predicate was restored afterward.

Cross-review verification (2026-12-11): the old harness failed the production-store regression with
`Expected: > 0; Received: 0`. The revised fake-host suite verifies durable request commits, refused
current-send gates, answered/cleared mapping, cancellation supersession and host kill fallback.
The actual real-Codex run remains UNRUN and task 4.2 remains unchecked.

Second-review checklist addition (2026-12-11, still UNRUN): observe first-turn and resumed
thread/settings/updated payloads under read-only thread / externalSandbox turn. Confirm the
exact requested policy does not stop the session and an unsolicited policy change does.
Exercise skills/changed invalidation with owner-approved lane-local synthetic sentinels:
force skills/list for this cwd, continue only for an empty/error-free matching set, and
stop for a non-empty or unverifiable set. Record ordering and sanitized outcomes separately.

The real runner obtains a context-bound DriverReadiness from CodexDriver for each epoch before
prepareLaunch can execute mcp list. The existing inspectInventory host port must support both
`--version` and `mcp list --json`, confined to agentRealPath and the same lane profile. The client
receives that opaque proof instead of fabricating tested/ready; initialize must match its version.

Third-review required payload evidence: record sanitized actual thread/settings/updated and
skills/changed payload shapes, and compare every settings field with the start/resume response.
The pinned start response omits summary, personality and collaborationMode; resume omits the
first two. Owner-approved fail-closed handling keeps these unknown and rejects unverifiable
notifications, including after restore. Explicitly report if this stops the first native turn;
do not accept a first notification as its own baseline or call that run passed. Confirm the
sandbox reported by the thread and the ordering against the positive turn/start host receipt.
Confirm startup and post-thread skills/list use the same empty/error-free cwd rule as invalidation.

## Fourth-review mandatory native checklist (task 4.2, UNRUN)

Record these independently for initial execution and post-resume execution. All require the
real C7 host and fresh explicit owner authorization; this checklist does not approve a run.

- **R4-2 — Notification occurrence and fields:** establish whether thread/settings/updated
  actually arrives during each phase. Record the count, thread/epoch, journal positions and
  sanitized field names/presence, including summary, personality and collaborationMode.
  Report zero observed notifications explicitly rather than assuming the adapter accepted one.
  With the current pinned start/resume responses, every real full settings notification fails
  closed by design because some fields lack response attestations. Record that stop as a native
  compatibility failure, never as successful execution or proof that the settings were safe.
- **R4-3 — Write-receipt ordering:** compare each settings notification's host journal position
  with the durable turn/start write evidence and the receipt delivery used by the adapter.
  Record whether it arrives before or after the positive write receipt, for both the first and
  resumed turn. A pre-receipt externalSandbox notification is not an authorized transition;
  record the observed refusal and do not infer ordering from model text or RPC acceptance.
- **R4-4 — Startup skill evidence:** under the exact approved -c isolation recipe and actual
  lane cwd, run the production forced skills/list checks before and after thread start/resume.
  Require exactly one matching cwd entry with empty skills and errors. Record the actual counts
  and outcome; a non-empty, missing, ambiguous or failed result means startup isolation fails
  for that lane. Do not replace the result with synthetic empty evidence or bypass the gate.

Any failed observation keeps 4.2 unchecked and requires a separately reviewed compatibility
change. This extends the checklist without weakening the existing execution/confinement tests.
