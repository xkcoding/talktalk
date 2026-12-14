# Verification

verified_commit: 356e6a327553df27e7c7836ee98c5d0e6b95a375
verified_at: 2026-12-14T09:04:52-07:00
executor: codex-cli 0.177.3
approval_posture: auto-review
verified_by: orchestrator (re-ran every check below inside the lane worktree)

## Checks

| Task | Check | Result | Evidence |
|---|---|---|---|
| 0.1 | `bun test lifecycle.test.ts -t 'serve accepts\|startup deadline' --seed=37; plus red/green on fresh checkouts without target/` | pass | 3 pass 0 fail; origin/main on a fresh checkout fails the same tests with ENOENT mkdtemp target/d… (the CI failure), the branch passes 3/3. Superseded by 0.2/6.8 (mkdir helper removed) |
| 0.2 | `TT_TEST_SOCKET_ROOT=$PWD/target bun test socket-root/instance/startup/e2e-lifecycle/acceptance tests` | pass | 6 pass 0 fail; full gate in the long lane worktree path no longer hits path_too_long |
| 1.1 | `bun test apps/core/src/daemon/registry.test.ts` | pass | 3 pass 0 fail |
| 2.1 | `bun test assembly.test.ts lifecycle.test.ts` | pass | 35 pass 0 fail |
| 2.2 | `bun test assembly.test.ts -t 'ready only after recovery'` | pass | 2 pass 0 fail; reviewer mutation M2 (ready before recovery) caught |
| 3.1 | `bun test lifecycle/log/assembly -t ports` | pass | 2 pass 0 fail |
| 3.2 | `bun test argv.test.ts` | pass | 5 pass 0 fail |
| 3.3 | `bun test assembly.test.ts -t 'no fakes or failpoints in production bundle'` | pass | 1 pass 0 fail; scans the bun-built main.ts bundle (MED-1 rework) |
| 4.1 | `bun test serve-assembly.test.ts` | pass | 2 pass 0 fail; reviewer mutation M7 (presence sink dropped) caught |
| 5.1 | `bun test e2e-lifecycle/acceptance/shell-contract` | pass | 5 pass 0 fail |
| 5.2 | `openspec validate --all --strict; bun run check (full, outside sandbox) on 356e6a32` | pass | validate exit 0; all 18 steps PASS (tests 96.6s, rust 30.6s), check: all green |
| 6.1 | `bun test argv.test.ts assembly.test.ts + lead mutation: main.ts passes ports with a fixed random` | pass | baseline 30 pass; with the mutation 'production entry calls serve with exactly three arguments' FAILS (was uncaught before) |
| 6.2 | `grep 2026-12-14 … option A in proposal.md` | pass | decision recorded |
| 6.3 | `bun test serve-assembly.test.ts; read serve.ts` | pass | pass; owner token entropy from crypto.getRandomValues (serve.ts:26-27), independent of module ports |
| 6.4 | `bun test registry.test.ts assembly.test.ts` | pass | 26 pass 0 fail |
| 6.5 | `bun test assembly.test.ts lifecycle.test.ts` | pass | 35 pass 0 fail |
| 6.6 | `bun test assembly.test.ts serve-assembly.test.ts` | pass | 25 pass 0 fail |
| 6.7 | `bun test assembly.test.ts registry.test.ts` | pass | 26 pass 0 fail |
| 6.8 | `fresh checkout: TT_TEST_SOCKET_ROOT=$PWD bun test lifecycle.test.ts -t 'serve accepts\|startup deadline' --seed=37 && test ! -e target` | pass | 3 pass 0 fail; no target/ created |

## Deviations from the plan

- Independent adversarial review (Claude security-engineer): no HIGH. MED-1 (no test caught main.ts passing ports) and MED-2 (modules.ts decision unrecorded) fixed in 94915e8a and 79821e65; LOW-1..LOW-5 fixed in 589867eb, 9aa0a688, 988dd536, 55f4dd27, 63b1331f; superseded target/ helper removed in 356e6a32.
- Accepted LOWs: objects created in build(ports) are not torn down when boot fails before start; assembly-fixture.ts lives in src following the launchd-probe pattern; a killed test can leave a private 0700 .dm dir in /private/tmp; assembly.test.ts temp dirs are cleaned by the test preload.
- Owner decision on modules.ts: option A, lead-answered 2026-12-14 (modules.ts is the C6-created placeholder, renamed to buildModules); not a C16 path.
- Tasks 0.1/0.2 are the main-CI fix for lifecycle.test.ts ENOENT and daemon fixture path_too_long; this PR is expected to turn main CI green.
- 0 merge commits; 0 commits behind origin/main.
