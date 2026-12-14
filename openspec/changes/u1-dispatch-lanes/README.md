# u1-dispatch-lanes

Task/attempt state machine, worktrees, lane lifecycle, fencing, cancel/send serialization, quiescence + candidate, fix rounds, unknown outcomes, recovery, credential injection

## 7.2 Measurement definitions confirmed by the lead

The [dispatch README](../../../apps/core/src/dispatch/README.md) defines the seven step 07
measures, their denominators, and the audit transitions used to count returns. Compare them
with the two step 07 scenarios under [Acceptance metrics](specs/dispatch/spec.md#requirement-acceptance-metrics)
and the [baseline](../../../scripts/baseline/out/baseline.json). Run these commands at the repository root.

```sh
cat apps/core/src/dispatch/README.md
sed -n '/^#### Scenario: Step-07/,$p' openspec/changes/u1-dispatch-lanes/specs/dispatch/spec.md
bun -e 'const b = await Bun.file("scripts/baseline/out/baseline.json").json()
console.log(b.statusPolls.manualPollsPerLane, b.statusPolls.allStatusChecksPerLane,
  b.relays.verificationReturns, b.rework.allAgents.rate,
  b.rework.allAgents.returnedThreeOrMore, b.verification.independentShare)'
```

The six values were `0.55 6.92 137 0.52 16 0.87`. The fault-free unknown count has no
historical comparator. The three attention measures require runner-written audit entries. The lead accepts this dependency.
The step 07 evaluation has not run.

## 7.3 Real agent run blocked on C12

C8 is present at `5dd67034`. Its [turn tracker](../../../apps/core/src/adapters/codex/turn-tracker.ts#L36)
reports turn completion. The [dispatch handoff](../../../apps/core/src/dispatch/verification-port.ts#L46)
queues a verification request. Completing the request only acknowledges delivery to the
[registered verifier](../../../apps/core/src/dispatch/verification-port.ts#L67).

The [C12 verifier](../u1-verify-finalize/tasks.md#L17) must run the independent checks,
bind the evidence bundle to the candidate and report the result as `module:verification`.
The [result handler](../../../apps/core/src/dispatch/verification-port.ts#L169) needs a pass
for the current attempt and candidate to enter `awaiting_review`. The synthetic pass in the
[durability test](../../../apps/core/src/dispatch/durability.ts#L142) cannot establish this.

The owner delegated execution to the lead on 2026-12-13. The run plan remains deferred
until the verifier is available. Scope changes require owner approval.

## 7.4 Automated evidence confirmed by the lead

Run these commands from the repository root with `TT_SEED` unset. To reproduce a
single failing schedule use `TT_SEED=<seed>` with the interleavings command.
The acceptance suite enforces the full sample counts.

| Task | Command | Observed result |
| --- | --- | --- |
| 4.5 | `bun test ./apps/core/src/dispatch/interleavings.test.ts` | 5,000 schedules, 1,024 writes, 2,561 retries or re-dispatches, 5,000 blocked second claims, 0 violations |
| 6.3 | `bun test ./apps/core/src/dispatch/crash-matrix.test.ts` | Both paths passed, with 38 parent assertions plus checks inside the writer process |
| 7.1 | `bun test ./apps/core/src/dispatch/acceptance.test.ts` | All four metric tests passed, including 10,000 stale inputs, 5,000 interleavings and 1,000 writer kills and live attachments |

### Send ordering

The [scheduler campaign](../../../apps/core/src/dispatch/send-campaign.ts) runs C1 claims,
the send gate, request and attempt preconditions, serial keys, cancellation, recovery and
replacement commands against SQLite. It uses a C2 recording port, simulated exit and
verification decisions and in-process recovery. After each step it checks admitted writes
and concurrent in-flight rows. It also inspects pending and claimed rows immediately after
cancel or replacement. Removing the cancel supersession caused seed 4 to fail with
`old send survived supersession`.

### Real host and store crashes

The [matrix](../../../apps/core/src/dispatch/crash-matrix.test.ts) launches a
[writer child](../../../apps/core/src/dispatch/matrix-core.ts) that owns both the dispatch
database and the C7 endpoint. Each crash kills that process with SIGKILL. The next process
opens the same database. The host runs an unsandboxed test launcher and a fake stdio
agent with a minimal C2 session. This does not exercise the real Codex CLI.

| Crash or race point | Observation |
| --- | --- |
| Dispatch committed before setup | The real Git worktree effect completed in one attempt. |
| Host spawned through `LaneStarts.start` before first turn enqueue | The same host PID reconnected and the worker ran one `agent.start`. |
| First turn in flight after the agent reply | The journal resolved the send to done with one outbound record and one attempt. |
| Between quiescence samples | The first sample on the new boot did not produce a candidate. |
| Candidate persisted before hand-off | The verification port received the persisted candidate SHA once. |
| Cancel committed before interrupt | The interrupt completed, the host disconnected and the task stayed cancelled. |
| Host killed while the core ran | C7 detected the process loss and the task entered `outcome_unknown(lane_host_lost)` without restarting the core. |
| Request cleared with an owner answer queued | The answer was superseded and the outbound count stayed unchanged. |

### Seeded durability and remaining metrics

The [durability campaign](../../../apps/core/src/dispatch/durability.ts) uses full SQLite
durability and the outbox worker. It kills the writer inside the first-turn executor at
seeded journal cuts. The parent retains the simulated journal, opens the database, runs
`registerRecovery` through C1 recovery, replays overlapping offsets, drains the worker and
checks for a verified candidate in `awaiting_review`. Each simulated live lane must attach
once and remain running after recovery. Git creation, the host, the agent, the candidate
and the verifier are doubles in this campaign. Real host survival is exercised separately
by the matrix.

The [acceptance suite](../../../apps/core/src/dispatch/acceptance.test.ts) reported zero
stale inputs admitted, deliveries after cancellation or replacement, repeated once-only
sends, skipped or duplicate journal applications, and lanes stopped by restart. It also
reported zero premature verifications, final actions after edits without re-verification
and excess fix turns. The [injection check](../../../apps/core/src/dispatch/injection-scan.ts)
found zero exact matches for either synthetic Keychain value across its persisted files,
core log sink, verifier child environment and evidence. That child exercises the C11 port
while C12 is pending.

The lead confirmed the mechanism counts and all eight matrix cases in `fa2e3c25`.
