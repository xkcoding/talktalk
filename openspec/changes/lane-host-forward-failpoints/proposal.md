# Proposal: lane-host-forward-failpoints (follow-up to C7 `lane-host-sandbox`)

**Stage:** 06 (build). Owner of the touched paths: C7 `lane-host-sandbox` (`apps/core/src/lanes/**`,
`openspec/changes/lane-host-sandbox/proposal.md` "In scope"). Consumer: C16 `slice1-closed-loop-e2e`,
task 4.3.

## Why

C16 must prove that an answer lost together with its lane host is reported as unknown and never
resent (`openspec/changes/slice1-closed-loop-e2e/specs/slice1-acceptance/spec.md`, scenario "Lane host
lost while an answer is in flight": the fake agent has received 0 and 1 responses respectively,
INV-OUTBOX-002). C16 design D4 kills a process at a named failpoint instead of racing it with an
external SIGKILL, and design line "Each owning change exposes its failpoints and ports itself; C16
never edits another change's paths". The lane host offers no such point today: its write path
(`apps/core/src/lanes/host/lane-host.ts` `#write`, L89–L128) journals the `out` record (L111),
forwards it (L119), writes the agent's stdin (L121) and replies `lane.writeResult` (L127) in one
synchronous run, and neither `runLaneHost` (`host/run.ts` L60) nor the production entry
(`host/entry.ts` `startSandboxedLaneHost`, `laneHostMain`) accepts anything that could interrupt it.
The C16 lane stopped on this gap (gap list, row C7).

There is no shared `Failpoints` port in `apps/core/src` to reuse: `grep -rn Failpoints apps/core/src`
finds nothing on `main`, and the C16 lane's commit 4739896e records "C1 exposes no failpoint port".
Existing cores of the same idea are narrow callbacks owned by the module that has the crash window:
C12's `CrashPoint` (`apps/core/src/verify/finalize.ts` L87) and the executor-entry hook C16 wraps in
its own `modules.ts`. This change follows that pattern.

Serves `docs/product/vision.md`: P5 (honest durability: an unknown outcome never authorizes an
automatic retry), P2 (evidence over claims: the property is proved by a crash test, not asserted),
P8 (quality by mechanism), U2 (an answer flows back to the right lane once) and U1 (the lane
survives or fails visibly).

## Current workflow and evidence

The write path is covered for fencing and closed stdin (`host/writes.test.ts`, INV-LANE-002) and the
journal for crash-between-commit-and-ack (C7 task 1.2), but no test kills the lane host between the
durable `out` record and the agent write, or between the agent write and the write result. C16
journey `unknown-outcome` currently fails in its preflight with "C7 missing failpoint
lane.before_forward" (`e2e/slice1/failpoints.ts` on `change/slice1-closed-loop-e2e`).

## What changes

- **Owner-approved scope addition (2026-12-14).** C7's `LaneEndpoint.write` previously used
  `no_lane_host` both before send and after losing a reply. Reopening a possibly delivered
  answer can deliver it twice. Return `{ written: "unknown", code: "outcome_unknown" }`
  for a complete write frame sent without a reply before disconnect.
- **Lead addition to the same scope.** Apply the same boundary to deferred `tt` answers.
  `LaneEndpoint.deliver` returns `"outcome_unknown"` if the answer was sent and the host
  disconnected before confirming delivery. Reserve `no_lane_host` for unsent frames.
  A downstream change owns C8, C11 and C13 handling of ambiguity (route to the owner,
  never resend automatically).
- A `ForwardHooks` port on the lane host with two synchronous methods, `beforeForward` and
  `afterForward`, each receiving the write's `outboxId` and `claimEpoch`. `beforeForward` runs after
  the write's `out` record is durable and before the agent's stdin is written; `afterForward` runs
  after the stdin write and flush succeed and before `lane.writeResult` is sent.
- A frozen no-op implementation `NO_FORWARD_HOOKS`, the default everywhere. The port is threaded
  through `LaneHostOptions`, `RunLaneHostOptions` and `startSandboxedLaneHost`; `laneHostMain` (the
  production `lane-host` entry wired by C6's `main.ts`) passes nothing and so always gets the no-op.
- `laneHostMain` takes an optional input reader (default: stdin) and returns the running lane host,
  so a test can prove that the production entry composes the no-op.
- Test support only: the test lane-host entry (`apps/core/src/lanes/testing/host-entry.ts`) maps a
  test launch field to hooks that `process.abort()`, and the stdio fake agent
  (`apps/core/src/lanes/testing/fake-agent.ts`) can append every stdin line it receives to a file.
- Crash tests proving 0 and exactly 1 agent receipts at EOF after a lane host abort.

The method names carry no failpoint names. The names `lane.before_forward` and `lane.after_forward`
stay in C16's table (`e2e/slice1/failpoints.ts`), whose e2e entry maps them onto these methods, so the
production binary contains no failpoint names (INV-SLICE1-004).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `lane-host` (introduced by C7 `lane-host-sandbox`, not yet archived): adds the forward interruption
  points, the production no-op guarantee and a distinct endpoint outcome for lost replies.

## Scope and non-goals

In scope: `apps/core/src/lanes/{endpoint/endpoint.ts,endpoint/pending.ts,frames.ts}`,
`apps/core/src/lanes/host/{agent.ts,lane-host.ts,run.ts,entry.ts}`, their tests, and the test-only
helpers `apps/core/src/lanes/testing/{host-entry.ts,fake-agent.ts}`.

Non-goals: arming failpoints across processes or the failpoint name table (C16); the core-side
`outcome_unknown` / `delivery_failed` mapping (C11/C13); a project-wide failpoint port in
`kernel/ports.ts` (C1's path); changes to fencing, journal formats or wire schemas;
owner-approved external checks (not in Slice 1).

## Guardrails and human review points

- Production uses a frozen no-op by default. Each agent handles one stdin write at a time
  through flush completion. A failed flush after acceptance leaves the outcome unknown.
- No environment variable, envelope field or socket in production code can arm a hook; the only way
  to get non-default hooks is a composition root other than `laneHostMain`.
- Review point: the lead confirms C16 can map its two names onto the methods (task 4.1).

## Success criteria

- `beforeForward` aborting the lane host leaves exactly one durable `out` record for the write and
  0 receipts at the agent; `afterForward` leaves one `out` record and exactly 1 receipt; in both,
  the core gets no `lane.writeResult` and the endpoint returns `written: "unknown"`. C16 task 4.3 verifies
  the absence of automatic resends after core recovery.
- For writes and deferred answers, disconnect before a complete send returns `no_lane_host`.
  Losing the reply after send reports `outcome_unknown`. A matching reply on the sending connection before close
  preserves the confirmed write result or the host's `delivered` / `no_waiter` response.
- The production entry's lane host holds `NO_FORWARD_HOOKS` (identity check), and production source
  files contain neither failpoint name.
- `openspec validate --all --strict` and `bun run check:fast` exit 0.

## Security considerations

The hooks run inside the lane host, outside the sandbox, with the agent's stdin in reach. They get
only `outboxId` and `claimEpoch`, never the line (which may carry an answer the owner typed or an
injected value before redaction). They are not reachable from the agent, `tt.sock`, the envelope or
the environment in production (`docs/security.md`: no test backdoor in the shipped core; C16 D1).

## Risks and dependencies

- A write larger than the pipe buffer can still be pending when `afterForward` aborts.
  Design D3 waits for both write and flush completion and tests large-line delivery.
- Dependency: C7's current code on `main` (lane host, journal, test core and `startLane`). C16 task
  4.3 depends on this change; C11/C13 own the core-side outcome of a lost lane host.
