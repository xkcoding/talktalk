# Cancellation, process loss and reconnect

Task 3.4 assembles the protocol components into `CodexSession`, which implements the C2 `AgentSession` surface. The owning integration supplies the initialized transport, validated policy/profile, request store, C9/C13 decision ports, lane control and scheduler. Launch and initialization still use the S4 recipe and generated initialize capability `experimentalApi: true`. There is no process spawn, credential lookup or same-batch host/store import in this module.

## Cancellation evidence

`CodexRecovery.interrupt` registers its terminal waiter before submitting `turn/interrupt`. Its return value describes local submission, as C2 requires. A successful RPC reply does not settle the terminal waiter. Only the matching current-origin nonhistorical `turn.completed` observation does; EOF, process exit and errors retain loss instead of inventing an interrupted outcome.

Full task cancellation uses `CodexRecovery.cancel(interruptContext, cleanupContext)`. C13's injected `supersedeQueued` commits cancellation and invalidates queued effects before the interrupt. Both contexts are distinct caller-supplied, host-fenced effects; the adapter does not invent an outbox ID. After terminal evidence or its scheduler bound, cancellation submits `thread/backgroundTerminals/clean`, then checks the host's command processes and uses `killCommandTree()` if a command remains or an open command item still requires conservative cleanup. It checks the process list again after the fallback. Repeating the same cancellation returns its original operation result and never resends uncertain cleanup.

A returned report is not a blanket success claim: callers must inspect `interrupt`, `clean` and `killed` evidence. `quiescent` describes the final host process check, not task completion. A terminal timeout/EOF remains unknown even if cleanup leaves no processes. A surviving process leaves `quiescent: false`. No approval decision `cancel` is sent.

S4 ordering is preserved: `turn/completed(interrupted)` may precede `serverRequest/resolved`, with no `item/completed`. The request clears, but the missing item outcome stays missing. Clearing a request does not synthesize command completion or make an unknown turn successful.

## New-process resume

`session.resume` requires a fresh connection epoch and an explicit owner/recovery-policy instruction. It cannot reuse a session that already started a thread or contains old requests. `thread/resume` uses only the thread ID plus explicitly reapplied cwd, read-only sandbox, approval policy and user reviewer. It checks the returned thread ID/cwd/policy, rechecks isolation before and after, and emits `session.resumed` only then. A separately authorized new turn explicitly uses externalSandbox/restricted again. Hydrated response history is not emitted as new work or used to resolve a lost turn.

## Surviving-host reconnect

The owning C7/core-store integration freezes dispatch and supplies an atomic checkpoint plus its current durable outbox view before reconnecting. The checkpoint contains lifecycle identity/policy and cursor, request snapshot, nonsecret transport ID tables and the client-RPC counter. Any outbox effect whose write/terminal result is uncertain must already be represented in that checkpoint; the adapter cannot infer missing durable outbox rows. Never build an acceptance checkpoint by observing a mutable session concurrently with active dispatch.

`restoreLive` requires the same full session identity and process epoch, an initialized surviving host attestation, matching request-store snapshot and matching cursors. The host certifies a complete ordered journal range through its supplied high-water offset. The adapter checks record origins/order and the ending offset, restores pending typed server IDs and used client IDs, and consumes the catch-up range without initialize, process start, thread/resume or turn/start. Late replies to old client RPCs cannot cause a resend. Sending/unknown response fences and uncertain turn effects remain non-retryable. Historical frames cannot reopen approvals or settle unknown turns.

Dispatch stays fenced during catch-up and the subsequent fresh isolation queries. An isolation/protocol-broken checkpoint cannot be reopened. A local transport loss may attach to the same independently confirmed live host, while preserving its unknown effects. Failure or incomplete replay leaves the session unusable. C7 must not attest the same epoch after replacing the app-server process.

Runtime isolation fences run synchronously before asynchronous request persistence; a delayed store cannot leave work enabled after a hook/MCP event. Wire the journal observer to `session.observe`, and feed normalized lifecycle events to `recovery.observe`. Call `session.receive` for complete host-journal lines, `session.eof` for stdout loss and `session.exit` for a host process-exit observation. Request persistence is serialized with lifecycle projection; terminal request observations also invalidate the transport's pending server ID. `session.respond` compares the caller's answer with current C13 authorization, and then uses the task 3.2/3.3 gates; secret answer arrays do not enter checkpoints.

## Evidence

`bun test apps/core/src/adapters/codex/recovery.test.ts --randomize --rerun-each 10` passed 270/270 executions (27 cases, seed 4102486545). Versioned synthetic fixtures cover interrupt/clear ordering, RPC acceptance followed by EOF, resume history and mismatched returned thread identity. Removing the resume identity guard made the mismatch test fail with `Expected: false; Received: true`; the guard was restored before verification.

The tests also cover process survivors, cleanup error/timeout and tree kill, queued-answer cancellation, loss without terminal evidence, fresh-epoch rules, live-host catch-up, malformed/incomplete checkpoint boundaries, historical replay and unknown writes that cannot be resent. All use memory ports and virtual time. They provide no real-Codex confinement or native-generator evidence; those acceptance gates remain separate.

The composed-session boundary adds three cases for immediate isolation fencing, current C13 answer matching and idempotent close. Combined recovery/session randomized verification passed 300/300 executions (seed 1556487493). Before the immediate fence fix, the new test failed with `workReady` still true immediately after hook observation.
