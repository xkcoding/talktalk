# Core transport round-three verification

This report supersedes ROUND2.md for current behaviour and completion evidence.
The earlier reports remain historical. Store/protocol source, governance and
ratchet baselines are unchanged by these follow-ups.

| Finding                                                                             | Disposition | Red-first evidence                                                                                                                                                                               | Commit  |
| ----------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| R1: non-ask tt operations overtake each other and exit                              | FIXED       | Expected `["progress", "ready", "exited"]`, received `["exited", "ready", "progress"]`; artifact.add reproduced the same reversal. Both cases failed before the fix.                             | b458141 |
| R2: reconnect resets budgets, duplicates work and leaves hooks without cancellation | FIXED       | Expected aborted `true`, received `undefined`; expected 32 invocations, received 64; expected duplicate `lane.ttReply/conflict`, received `lane.welcome`. All three cases failed before the fix. | 7666ed8 |

Both fix commits quote their observed failures. R1's 39 targeted tests and R2's
44 targeted tests passed after implementation. The complete core transport suite
then passed 137/137, exit 0. TypeScript, lint and dependency boundaries also passed.

## Behaviour and limits

- Only asks bypass the per-lane serial queue. Reports, artifact additions and
  ordered observations (including lane.exited) share that queue. The regression
  deliberately releases the second hook before the first and checks the exact
  progress, ready, exited order while an ask remains pending.
- HelperConnections owns the 32-call budget and callId reservations per lane.
  Closing or replacing a connection aborts hook signals and suppresses late
  output. Running hooks retain reservations until settlement; queued old work is
  removed before invocation. Reconnecting cannot reset the budget, and an
  unsettled duplicate receives conflict without another hook invocation.
- AbortSignal cancellation is cooperative. A hook ignoring cancellation retains
  its slot and, for a non-ask operation, its queue position until it settles.
  Other lanes have independent budgets and callId namespaces. Completed-call
  idempotency remains C7's responsibility; this layer deduplicates in-flight work.
- Rejection audits share the store writer. Audit I/O failure moves it to
  read_only despite the one-batch-per-second limit. F10 remains the accepted
  PID-reuse residual risk; no audit-token protection is claimed.
- The new regressions use controlled promises and injected domain handlers;
  native acceptance uses actual Unix sockets and temporary SQLite under this
  checkout. S4 sandbox evidence was previously reviewed, not rerun here. These
  checks do not claim C7/C16 deployment acceptance.

## Verification

`bun test transport --rerun-each 10`: **exit 0**, **1610/1610** passed across
21 files, 20,830 parent assertions, seed 1635443630. The name filter includes
1370 core transport executions and 240 shell transport executions. The new order
and reconnect regressions passed 70/70; snapshot/reconnect/fencing passed 150/150;
receipts passed 70/70; native contracts passed 130/130 (including 300 startup-race
iterations). Authentication-matrix rejections passed 150/150, helper-scope
rejections 60/60 and owner operation/argument rejections 40/40. These are test
executions, not counts of distinct requirements.

`openspec validate --all --strict`: **exit 0**, 18/18 items passed.
`bun run ratchet`: **exit 0**, zero suppressions, files over 400 lines or knip
findings. The standalone invariant registry repeat passed 10/10, **exit 0**.

`bun run check:fast`: **exit 0**, all green.

| Step                  | Status | Time  | Note                      |
| --------------------- | ------ | ----- | ------------------------- |
| format                | PASS   | 0.3s  | 57 changed files          |
| lint                  | PASS   | 1.0s  | 44 files                  |
| css-motion            | SKIP   | 0.0s  | No changed CSS            |
| typecheck             | PASS   | 0.7s  | 1 project                 |
| tests                 | PASS   | 52.4s | @talktalk/core            |
| tests --rerun-each 10 | PASS   | 41.0s | 16 new/changed test files |

The exact task 3.2 command,
`bun test apps/core/src/transport packages/protocol/test/invariant-registry.test.ts --randomize --rerun-each 10`,
also exited **0**: **1380/1380**, 4,280 assertions, 17 files, seed 1982605396.

Design dependencies were installed with
`bun install --cwd=design --frozen-lockfile` in the preceding round (exit 0,
no manifest or lockfile changes). This round's full gate executed design checks.

`bun run check`: **exit 0**, **18 PASS, no skipped steps**.

| Step                                    | Status | Time  |
| --------------------------------------- | ------ | ----- |
| format                                  | PASS   | 1.7s  |
| lint                                    | PASS   | 7.6s  |
| css-motion                              | PASS   | 0.1s  |
| typecheck                               | PASS   | 2.6s  |
| tests                                   | PASS   | 53.7s |
| knip                                    | PASS   | 17.1s |
| ratchets                                | PASS   | 1.2s  |
| typos                                   | PASS   | 0.5s  |
| commit messages                         | PASS   | 0.4s  |
| gitleaks                                | PASS   | 2.7s  |
| boundaries                              | PASS   | 10.6s |
| openspec                                | PASS   | 2.2s  |
| shell build                             | PASS   | 6.5s  |
| core compile                            | PASS   | 1.1s  |
| Rust: fmt, clippy, nextest, deny, shear | PASS   | 28.4s |
| actionlint                              | PASS   | 0.5s  |
| zizmor                                  | PASS   | 0.4s  |
| design:verify                           | PASS   | 1.4s  |

`committed --config committed.toml origin/main..HEAD`: **exit 0**. The final
evidence commit also runs its hook; the range and clean working tree are checked
again after that commit. All 36 task entries are complete. No push, merge, PR,
amend or rebase is part of this work.
