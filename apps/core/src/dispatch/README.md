# Dispatch lanes

## Step 07 supervision and rework measures

Use the frozen H2 real-change set from [Slice 1 acceptance, sections 2 and 7](../../../../docs/product/acceptance-slice1.md).
The owner signed off the thresholds on 2026-12-10. Baseline fields refer to the
[60-day baseline](../../../../scripts/baseline/out/baseline.json). Running the mechanism suite does
not measure H2.

Assign one evaluation case ID per change before the run. Join the case log to the dispatch
receipt, then follow task ID, attempt ID and generation across retries, re-dispatches and
core boots. Count each audit sequence once, in commit order. Deduplicate repeated command
receipts by command ID and replay by lane ID and journal offset. Count state entries only
when the state changes. Include failed and cancelled changes. Publish numerator, denominator
and case IDs behind each aggregate. An empty denominator or missing observation is unmeasured.

| Measure                                  | Baseline field and value                             | Target | Computation from the run audit                                                                                                                                                                                          |
| ---------------------------------------- | ---------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner progress asks per change           | `B:statusPolls.manualPollsPerLane` 0.55              | 0      | Count distinct owner requests explicitly asking for progress, divided by all changes. Opening a lane or receiving a progress event is passive.                                                                          |
| Status turns the owner must read         | `B:statusPolls.allStatusChecksPerLane` 6.92 per lane | 0      | Count distinct status-only turns presented for owner reading, including scheduled checks. Report both total and total per dispatched lane. Exclude progress row refreshes.                                              |
| Human-relayed verification returns       | `B:relays.verificationReturns` 137                   | 0      | Count unique returns where a human carried a verifier finding to an agent. Match the owner turn to the finding's evidence reference. Automatic fix turns do not require a relay.                                        |
| Changes returned to the owner for rework | `B:rework.allAgents.rate` 52%                        | ≤ 26%  | Divide changes with at least one owner rework return by all changes. Use all owner-return transitions below, including blocked repairs, unclear verification and review send-backs.                                     |
| Changes needing at least three returns   | `B:rework.allAgents.returnedThreeOrMore` 16 of 100   | ≤ 8%   | Divide changes with three or more distinct returns for correction by all changes. Include automatic fixes and every owner return across attempts. Count one return per decision even if also relayed.                   |
| Independently decided done               | `B:verification.independentShare` 87%                | 100%   | Divide changes entering `done` with a passing independent verifier bundle, owner acceptance and confirmed merge on the same final candidate by all changes entering `done`. Missing proof counts against the numerator. |
| Unknown in fault-free runs               | No baseline recorded                                 | 0      | Count all transitions to `outcome_unknown` in runs designated fault-free before execution, including transitions resolved later. Record injected faults separately.                                                     |

### Evidence collection

Three measures require the step 07 runner to write audit entries. For each case the
runner records its ID and fault designation and supplies these observations.

1. For **owner progress asks**, record the explicit request and owner command ID.
2. For **status turns the owner must read**, record each presentation with its turn ID and lane.
3. For **human-relayed verification returns**, link the owner turn to the original evidence
   reference and the agent-bound return.

The lead accepts this runner dependency. Log coverage explicitly even when a case has no
events. Missing observations do not establish zero.

Read `store.auditTrail("task", taskId)` in `seq` order. Join the evaluation case to the initial
dispatch by `commandId`. On subsequent transitions use `refs.attemptId` and `refs.generation`.
Ignore entries with identical `from` and `to`, including progress updates and stale reports.
Count each matching transition once even if the same command also updated an attempt or outbox row.

| Audit decision                 | Transition                                                   | Count toward                                                   |
| ------------------------------ | ------------------------------------------------------------ | -------------------------------------------------------------- |
| `rule:dispatch.code_fail`      | `verifying` → `running`                                      | One automatic return                                           |
| `rule:dispatch.rebase`         | `blocked` → `running`                                        | One automatic return                                           |
| `rule:dispatch.code_fail`      | `verifying` → `failed` with reason `tests`                   | One owner return                                               |
| `rule:dispatch.code_fail`      | `verifying` → `failed(agent_exit)`                           | One owner return when the session ended before repair          |
| `rule:dispatch.maxTurns`       | `verifying` or `blocked` → `failed(timeout)` in `repairTurn` | One owner return for a repair prevented by the turn budget     |
| `rule:dispatch.verification`   | `verifying` → `outcome_unknown(verify_unclear)`              | One owner return for unresolved verification                   |
| `owner`                        | `awaiting_review` → `running`                                | One owner return                                               |
| `rule:dispatch.reverifyFailed` | `finalizing` → `failed` with reason `tests`                  | Separate finalization failure, excluded from repair exhaustion |

For a turn-budget failure, check the repair command and `endedBy=maxTurns` on the
committed row. Exclude wall-clock expiry and unrelated agent exits. An unclear verdict also
counts toward the fault-free unknown measure if the case was designated fault-free.

Group by case before counting changes. The rework rate uses cases with any owner return.
The three-return rate uses cases where the sum of owner and automatic returns reaches three.
The historical [rework calculation](../../../../scripts/baseline/metrics/u1.ts) grouped
verification failures by lane. Preserve the original baseline alongside the change-level result.

For completion, join verification, acceptance and merge receipts to the candidate tuple
(HEAD, dirty digest, candidate commit and fetched target) and evidence reference captured at
the decision. The task transition records attempt identity only. The step 07 runner needs the
verifier's evidence and the accepted candidate from the corresponding committed row images.
Preserve these references when a later candidate replaces the current one. Keep prompts,
credentials and raw verifier logs out of measurement records.

Run `bun test apps/core/src/dispatch/acceptance.test.ts` for mechanism counts. The seeded
campaign kills the SQLite writer with SIGKILL and uses simulated Git, lane and verification
ports. The separate `crash-matrix.test.ts` suite exercises real Git worktrees, C7 reconnection
and lane-host death with a fake stdio agent.
