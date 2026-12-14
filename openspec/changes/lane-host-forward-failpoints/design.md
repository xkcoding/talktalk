# Design: lane-host-forward-failpoints

## Context

See proposal.md (Why). The write path is `LaneHost.#write` in
`apps/core/src/lanes/host/lane-host.ts` originally ran synchronously at L89–L128. D3 now handles a pending flush.

1. fence check (L99–L104) and agent-running check (L105–L109), both reply without journaling;
2. `journal.tryRecord({dir: "out", …})` (L111) appends the `out` record synchronously
   (`journal/durable.ts` L66–L77 → `journal/journal.ts` `append` L84–L103) or returns `undefined`
   (reply `unavailable`, L115–L117);
3. `forwarder.push(record)` (L119) sends the `out` record to an attached core;
4. `agent.process.write(line + "\n")` (L121); a throw journals `write.failed` and replies
   `lane_closed` (L122–L126);
5. `reply()` sends `lane.writeResult` with `written: true` (L127).

The core treats an `out` record as correlation metadata, not as delivery proof
(`apps/core/src/dispatch/journal-facts.ts` L28–L31). The two windows C16 needs are between
steps 3 and 4 and between steps 4 and 5. In both, the core already sent the write frame.

Composition: `runLaneHost` (`host/run.ts` L49–L115) builds the `LaneHost` (L60–L72) for both the
production entry and the test entry; `startSandboxedLaneHost` (`host/entry.ts` L187–L241) is the
production composition; `laneHostMain` (L244–L250) reads the envelope from stdin and is what C6's
`apps/core/src/main.ts` L52–L54 calls for `lane-host`. The test entry
`apps/core/src/lanes/testing/host-entry.ts` calls `runLaneHost` with an unsandboxed launcher and is
never imported by production. `startLane` (`apps/core/src/lanes/start.ts`) starts either entry as a
detached child; `startTestCore` (`apps/core/src/lanes/testing/core.ts` L30–L62) gives an in-process
endpoint on a real store; `restart.test.ts` shows the established child-process crash pattern.

## Goals / Non-Goals

**Goals:** two deterministic interruption points with inert production hooks, tests that prove
0 and exactly 1 agent receipts at EOF, and an explicit endpoint outcome for a lost reply.

**Non-Goals:** how C16's e2e flavour arms a point inside a lane-host process; a repository-wide
failpoint registry; changes to journal formats or wire schemas.

## Decisions

### D1. A typed hook port with named methods, not `hit(name)`

```ts
export interface ForwardHooks {
  /** The write's `out` record is durable; nothing has reached the agent's stdin. */
  beforeForward(write: { readonly outboxId: EffectId; readonly claimEpoch: number }): void;
  /** The agent's stdin write returned; `lane.writeResult` has not been sent. */
  afterForward(write: { readonly outboxId: EffectId; readonly claimEpoch: number }): void;
}
export const NO_FORWARD_HOOKS: ForwardHooks = Object.freeze({ beforeForward() {}, afterForward() {} });
```

It lives in a new `apps/core/src/lanes/host/forward-hooks.ts` and is re-exported nowhere else.
Alternative: a generic `Failpoints.hit("lane.before_forward")` port as in C16 design D4. Rejected:
(a) there is no such port in `apps/core/src` to reuse (proposal, Why), and adding one belongs in
C1's `kernel/ports.ts`; (b) string names at the call sites would put failpoint names in the
production binary, which C16's own build check forbids (INV-SLICE1-004; C16 task 1.3). The methods
follow the shape already used for the same purpose: C12's `CrashPoint` callback
(`apps/core/src/verify/finalize.ts` L87) and the executor-entry hook C16 wraps in `modules.ts`. C16's
e2e entry maps `beforeForward → hit("lane.before_forward")`, `afterForward → hit("lane.after_forward")`.

The write's ids are passed so the e2e side can target one write (the approval answer, not the
turn start); the line is not passed (security, proposal). Hook methods are synchronous. Only a pending stdin write or flush delays the second hook and reply.

### D2. Hook placement

`beforeForward` runs after `forwarder.push(record)` (L119) and immediately before
`agent.process.write` (L121): at that instant the only difference from a normal write is the agent
write, and the `out` record is durable (INV-LANE-001) and possibly already sent to the core, which
is harmless (see Context: correlation only). `afterForward` runs after the `try` block succeeds and
before `reply()` (L127). Writes refused at the fence, with no running agent, or with an unavailable
journal return before either point; a throwing stdin write returns before `afterForward`.
Alternative: `beforeForward` between `tryRecord` and `push`. Rejected: it would also leave the core
without the correlation record, a difference from the real crash window C16 wants to model.

### D3. Serialize stdin through flush completion

`host/agent.ts` is shared by the test and sandboxed launchers. Bun's `FileSink.write` and
`flush` can each return a number or a promise. The launcher flushes immediately after a
synchronous write or chains the flush after a pending write. It exposes pending completion
as `{ flushed }` to the host. A flush covers the whole sink. Starting a second write early
can make the first flush fail even when the agent read the first line in full.
`LaneHost.#write` queues writes per agent. At the front of the queue, `#forward` checks
the link, lease and original agent before journaling. Probes and stop remain independent.

A closed agent or a synchronous throw from the initial write means no input was accepted
and the host can report `lane_closed`. Once the sink accepts input, a rejected write or
a failed flush (including a synchronous flush exception) skips the second hook and closes
the sending link without a write result. D8 then reports `outcome_unknown`. Other sent
requests still awaiting a reply on that link also become unknown. The host reconnects
through the existing backoff in `host/run.ts` and never retries the write.

The 512 KiB crash case checks the complete line at EOF. It does not force backpressure
because the fake agent can read concurrently. The blocked `cat` test checks that the
launcher exposes pending I/O. A separate reader waits until the host has received both
large writes, reads one line and exits. That test checks serialization and the first
receipt. A successful flush does not establish that the agent acted on the input.

### D4. Threading and the production default

- `LaneHostOptions.forwardHooks?: ForwardHooks`; `LaneHost` exposes `readonly forwardHooks`
  resolved to `options.forwardHooks ?? NO_FORWARD_HOOKS`. The constructor makes the binding
  non-writable and non-configurable at runtime, preserving the identity of the injected hooks.
- `RunLaneHostOptions.forwardHooks?: ForwardHooks`, passed through to `new LaneHost` (run.ts L60).
- `startSandboxedLaneHost(envelope, launch, exit?, terminalOf?, forwardHooks?)`: a trailing
  optional parameter, so the existing calls (entry.ts L248, entry.test.ts L94) are unchanged.
- `laneHostMain(input = () => Bun.stdin.text()): Promise<RunningLaneHost>` never passes hooks. The
  input reader and the return value exist so a test can drive the production entry in-process and
  inspect the composed host; `main.ts` (C6) keeps calling `await laneHostMain()` and ignores the
  result, so C6's path is not edited.

Alternative: an options object for `startSandboxedLaneHost`. Rejected: it rewrites every caller for
one optional argument. Alternative: arming through an environment variable or an envelope field
read by production code. Rejected: a test backdoor in the shipped core (C16 D1, `docs/security.md`).

### D5. Test-only arming

`testing/host-entry.ts` reads `launch.forwardFault` (`"before" | "after"`, optional) from the raw
envelope. It calls `process.abort()` on any write that reaches the selected hook. There is no
write counter or outbox filter. Refusals reach neither hook. A failed stdin write skips the
after hook, so a later successful write can still trigger it. C16 supplies its own hooks to
target a specific outbox id and epoch.

Production `parseLaunch` in `host/entry.ts` only copies known keys and `laneHostMain` supplies
no hooks. The fake agent accepts `--recv-log <file>` and appends each stdin line
to the file with a synchronous append before handling it, and appends `{"eof":true}` when stdin
ends, so the test can wait for the agent to finish (an `fs.watch` wait, no polling loop; ADR 0003
§2.4) and then count receipts without racing the pipe.

### D6. Crash test shape

`apps/core/src/lanes/host/forward-hooks.test.ts`, following `restart.test.ts`: an in-process test
core (`startTestCore`), a lane started through `startLane` with the test entry and
`launch.forwardFault`, one `endpoint.write(LANE_A, {outboxId: R, claimEpoch: 1, line})`. The write
resolves with `written: "unknown"`; the endpoint emits `closed`; the receipt log reaches its EOF marker; the
journal reopened with `Journal.open` holds one `out` record for (R, 1).

The test core has no outbox worker that could resend and the agent has exited at EOF.
C16 task 4.3 (`slice1-closed-loop-e2e`, `unknown-outcome`) owns the end-to-end proof that
a restarted core marks the lost answer unknown and never resends it. That journey requires
outbox recovery and an agent capable of observing a second delivery.

Unit-level cases (refused write, unavailable journal, failing
stdin, argument shape) use the in-process `hostRig` (`testing/host.ts`) with recording hooks.

### D7. Production no-op proof

Three checks, in increasing reach: (1) `new LaneHost` and `runLaneHost` without hooks hold
`NO_FORWARD_HOOKS` by identity; (2) on macOS, where `entry.test.ts` already runs the sandboxed
production composition, `laneHostMain(async () => envelopeJson)` returns a lane host whose
`forwardHooks` is `NO_FORWARD_HOOKS`, and a write through it is written once; (3) a source scan of
all of `apps/core/src` recursively checks production sources for both names, excluding test files, `testing/` directories and test entries. The guard also reads planted names at `lanes/start.ts` and `main.ts`. C16's binary
check (INV-SLICE1-004) is the end-to-end proof and stays C16's.

### D8. C7 write and delivery outcomes (owner-approved scope addition, 2026-12-14)

`lanes/endpoint/endpoint.ts` used to map both an absent connection and a missing reply to
`no_lane_host`. That can reopen an answer that reached the agent. The lead extended this
scope to deferred `tt` answers, which have the same ambiguity. Both methods use
`#sendForReply` to register a waiter before sending. Neither passes a timeout to
`endpoint/pending.ts`, so an absent result means the connection closed. A matching
`lane.writeResult` (outbox id and claim epoch) or `lane.ttDelivery` (call id) settles
the waiter once, even if the connection closes immediately afterwards. A match requires
the same authenticated connection. `Pending` indexes each key under its sending frame
port, so another lane or a replacement connection cannot settle the original request.
The same rule protects probe and process replies.

| State at close | `write` (`lane.write`) | `deliver` (`lane.ttReply`) |
| --- | --- | --- |
| No connection or no complete frame sent | `{ written: false, code: "no_lane_host" }` | `"no_lane_host"` |
| Complete frame sent, no matching reply | `{ written: "unknown", code: "outcome_unknown" }` | `"outcome_unknown"` |
| Matching reply received | `{ written: true }` or `{ written: false, code }` | `"delivered"` or `"no_waiter"` |

Calling `send` alone is insufficient. `lanes/frames.ts` can buffer a partial frame or queue
several behind it. Track completion per frame when the socket accepts its terminating newline
(`packages/protocol/src/framing.ts`). The in-memory pair accepts a whole frame at enqueue.
This boundary proves only that delivery was possible. Neither the agent receipt count nor
the journal can substitute for the missing reply.

The shared code matches the `approval-unknown-write-outcome` handoff. Keeping `deliver`
as a string union preserves its existing comparisons. Callers must compare `written`
explicitly because `"unknown"` is truthy. C8, C11 and C13 remain unchanged. In particular,
C11 dispatch currently treats any non-delivered result as failure and C13 question
registration treats any result except `no_lane_host` as completion. The downstream
change must route ambiguity to the owner without a resend.

## Risks / Trade-offs

- [Pending stdin flush] → D3 waits for completion before the after hook and success reply.
- [C16 cannot arm a point inside a separate lane-host process] → C16's e2e entry composes the
  lane-host subcommand itself (C16 D1) and can derive its control socket from `envelope.controlDir`;
  no C7 change is needed, but the lead confirms the mapping (task 4.1).
- [The macOS-only production test skips on Linux CI] → checks (1) and (3) run everywhere; the macOS
  job already runs the lane suites (C7 task 8.9).
- [A trailing positional parameter is easy to misuse] → typed `ForwardHooks`; only test and e2e
  composition roots pass it.

## Migration Plan

No data format migration. Consumers must distinguish the outcomes for each method in D8.
