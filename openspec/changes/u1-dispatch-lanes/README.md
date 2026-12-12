# u1-dispatch-lanes

Task/attempt state machine, worktrees, lane lifecycle, fencing, cancel/send serialization, quiescence + candidate, fix rounds, unknown outcomes, recovery, credential injection

## 7.2 Measurement definitions awaiting cross-review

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
historical comparator. The lead will confirm the definitions after cross-review.
The step 07 evaluation has not run.

## 7.3 Real agent run deferred

The real Codex contract run waits for C8 and C12. The lead still needs to verify candidate-bound
evidence at review, cancellation without later sends, and agent survival during a core restart.

## 7.4 Automated evidence awaiting cross-review

Run each test from the repository root with `TT_SEED` unset for the full campaigns.
These are the results at `056892f` with Bun 1.4.4. Each command exited 0.

| Task | Test path and command | Observed result |
| --- | --- | --- |
| 4.5 | `bun test apps/core/src/dispatch/interleavings.test.ts` | 5,000 seeds, 3,104 writes, 2,502 retries or re-dispatches, 0 violations |
| 6.3 | `bun test apps/core/src/dispatch/crash-matrix.test.ts` | Both cases passed, with 46 assertions covering the eight points below |
| 7.1 | `bun test apps/core/src/dispatch/acceptance.test.ts` | All four metric tests passed, including 10,000 stale inputs, 5,000 interleavings and 1,000 file-backed SQLite restarts |

The [crash matrix](../../../apps/core/src/dispatch/crash-matrix.test.ts) uses a real C7 host
and a fake stdio agent. It kills the core child after host spawn and reopens the store at
transaction boundaries. The host-death case kills the host and supplies its known death to
the liveness check.

| Crash or race point | Observation |
| --- | --- |
| Dispatch committed before setup | One worktree effect completed in one attempt. |
| Host spawned before first turn | The same host reconnected after core death and one start was queued. |
| First turn in flight | The journal confirmed the turn with one outbound record. |
| Between quiescence samples | The first post-restart sample did not produce a candidate. |
| Candidate persisted before hand-off | Verification received the same candidate SHA once. |
| Cancel committed before interrupt | The interrupt completed, the host disconnected and the task stayed cancelled. |
| Host killed while core was running | The task entered `outcome_unknown(lane_host_lost)` without a core restart. |
| Owner answer queued as request cleared | The answer was superseded. |

The [acceptance suite](../../../apps/core/src/dispatch/acceptance.test.ts) reported zero
stale inputs admitted, deliveries after cancel or retry, repeated once-only sends, skipped or
duplicate journal applications, and lanes stopped by restart. It also reported zero premature
verifications, final actions allowed after an edit without re-verification, excess fix turns,
and exact secret matches on disk. The lead will review this evidence after cross-review.
