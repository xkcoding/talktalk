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
