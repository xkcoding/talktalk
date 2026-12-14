# Tasks

All tests run under the isolation preload (ADR 0003 §2.4): temp HOME, real SQLite files and real git
repositories created inside it, fake agents from the C2 testkit (the real `codex` is blocked),
injected Clock / Scheduler / Random / IdGen, `--randomize`, no wall clock or sleeps. Test titles
name the invariant id they prove. Approved paths include `apps/core/src/dispatch/**`, the protocol invariant registry,
the C1 send gate, hook rules, registry, publication wiring and store tests, C3
`secrets/entitlement.ts` and this change’s artifacts.

## 1. Prerequisites

- [x] 1.1 Confirm C1, C2, C3, C7 and C9 are merged and C0 holds the transitions, reasons and error codes listed in design.md "Interfaces consumed", plus this change's new invariant ids. Verify: `bun -e 'const r=await Bun.file("packages/protocol/invariants.json").json();const ids=new Set(r.invariants.map(i=>i.id));const need=["INV-DISPATCH-001","INV-DISPATCH-002","INV-DISPATCH-003","INV-DISPATCH-004","INV-DISPATCH-005","INV-DISPATCH-006","INV-DISPATCH-008","INV-DISPATCH-010","INV-DISPATCH-011","INV-DISPATCH-012","INV-DISPATCH-013","INV-DISPATCH-014"];const miss=need.filter(i=>!ids.has(i));if(miss.length){console.error(miss);process.exit(1)}'` and `bun test packages/protocol` (transition table contains `queued→failed`, `verifying→running`, `verifying→cancelled`, `awaiting_review→cancelled`, `outcome_unknown→awaiting_review`)
- [x] 1.2 Confirm the merged C2 contract passes `(outboxId, claimEpoch)` with every send and C7 journals outbound records with that pair, hands secrets over in memory, answers `alive(laneId)`, catches up from acked offsets, and denies lane writes under `refs/talktalk/`. Verify: manual: the lead checks the merged C2 and C7 specs name each item; if one is missing, record which spec scenario degrades (design.md Risks) before continuing

## 2. Domain model (sans-IO)

- [x] 2.1 Implement the task/attempt reducer with generations, one active attempt, the attempt fence and `controlVersion` rules, transitions only from the protocol table (INV-DISPATCH-008). Verify: `bun test apps/core/src/dispatch/domain/task-machine.test.ts` (includes the ≥ 10,000-sequence property that every emitted transition is in the table)
- [x] 2.2 Implement the done guard (evidence for the current candidate + owner acceptance + confirmed merge; owner mark-result `done` refused for `change` tasks) (INV-DISPATCH-001). Verify: `bun test apps/core/src/dispatch/domain/done-guard.test.ts`
- [x] 2.3 Implement the fix-round counter with `min(maxFixRounds, 2)`, shared by verification and rebase fix turns, persisted on the attempt; owner send-back not counted; the decision is taken here from C12's `verification.result` and finalize reports, and a re-verification failure in `finalizing` → `failed(tests)` (INV-DISPATCH-006). Verify: `bun test apps/core/src/dispatch/domain/fix-rounds.test.ts`
- [x] 2.4 Implement owner-only commands for retry and re-dispatch creating generation + 1 (INV-DISPATCH-004), and the cancellable / terminal state rules. Verify: `bun test apps/core/src/dispatch/domain/owner-commands.test.ts`

## 3. Dispatch gate and lane start

- [x] 3.1 Implement the read-only gate precheck (validate at base, uncommitted change dir, instance readiness, template, credential states) and the in-transaction re-check; refusals carry typed reasons and create nothing (INV-DISPATCH-013). Verify: `bun test apps/core/src/dispatch/gate.test.ts`
- [x] 3.2 Implement the dispatch transaction (task + attempt + mandate via authorization + worktree effect) with fault injection at every statement (INV-AUTHZ-003). Verify: `bun test apps/core/src/dispatch/dispatch-txn.test.ts`
- [x] 3.3 Implement the worktree effect (naming per Q3, `probeable` probe, collision = definitive failure touching nothing, inconclusive probe or unconfirmed lane-host start while `queued` → `outcome_unknown(setup_unconfirmed)` with nothing deleted or retried). Verify: `bun test apps/core/src/dispatch/worktree.test.ts`
- [x] 3.4 Implement lane start through C7 with explicit env, in-memory credential hand-off, exact-value redactor registration and unregistration, and `failed(agent_start)` on unreadable credentials (INV-DISPATCH-011). Verify: `bun test apps/core/src/dispatch/lane-start.test.ts` (fake agent sees only `NPM_TOKEN`; second Keychain value absent, exact-value scan of DB, journal, core log, verification env, evidence, outbox and worktree finds nothing)
- [x] 3.5 Implement session start + first turn as a `once` effect on the attempt serial key, `queued → running` at `in_flight`, the code-built first-turn text, and `failed(agent_start)` on start errors. Verify: `bun test apps/core/src/dispatch/session-start.test.ts`

## 4. Fencing and serialization

- [x] 4.1 Implement inbound fencing for adapter events and `tt` calls, once-per-offset application, `tt report` handling, and artifact path containment (INV-DISPATCH-002). Verify: `bun test apps/core/src/dispatch/inbound.test.ts` (includes the ≥ 10,000 fuzzed-tuple property)
- [x] 4.2 Implement `enqueueAgentSend` with the `attempt.current` precondition kind, mandate version precondition, classes (`once` for start/turn/answer, `idempotent` for interrupt), and a lint-style test that only dispatch executors call adapter send/respond/interrupt (INV-DISPATCH-010). Verify: `bun test apps/core/src/dispatch/outbound.test.ts`
- [x] 4.3 Implement agent-request routing through authorization (allow/deny answered; owner path to the registered relay; decline with `approval_relay_unavailable` when none) and the waiting-state transitions with published origin data. Verify: `bun test apps/core/src/dispatch/requests.test.ts`
- [x] 4.4 Implement cancel (supersede + interrupt on the same key, lane host stop, worktree kept, `not_cancellable`) (INV-DISPATCH-003). Verify: `bun test apps/core/src/dispatch/cancel.test.ts`
- [x] 4.5 Write the model-based interleaving campaign (owner answer, cancel, request cleared, agent exit, core restart, lane-host restart, verification result, retry) over ≥ 5,000 seeds with the seeded scheduler (INV-DISPATCH-003). Verify: `bun test apps/core/src/dispatch/interleavings.test.ts`

## 5. Completion, candidate, verification hand-off

- [x] 5.1 Implement trigger dedupe, quiescence on durable timers with the digest of design D6, and "agent still writing" sampling. Verify: `bun test apps/core/src/dispatch/quiescence.test.ts` (race test: a fake agent process writing during the settle interval never yields a candidate)
- [x] 5.2 Implement candidate creation with a temporary index, `commit-tree`, the `refs/talktalk/candidates/` pin, and fetched `targetSha` (INV-DISPATCH-012). Verify: `bun test apps/core/src/dispatch/candidate.test.ts` (branch ref, index file and worktree bytes unchanged; candidate survives `git gc --prune=now`)
- [x] 5.3 Implement the verification port: hand-off, same-candidate no-op, stale cancellation, outcome handling (pass, code fail, infra, unclear, stale result), and `candidate.recheck` (INV-DISPATCH-005). Verify: `bun test apps/core/src/dispatch/verification-port.test.ts` (uses a fake verifier)
- [x] 5.4 Implement owner review actions (accept → `finalizing`, send-back with `session_ended`, discard → `cancelled`) and accept the finalize commands of design.md "Interfaces provided". Verify: `bun test apps/core/src/dispatch/review-actions.test.ts`
- [x] 5.5 Implement budgets (`maxTurns`, `wallClock`) → interrupt + `failed(timeout)` (INV-DISPATCH-014). Verify: `bun test apps/core/src/dispatch/budget.test.ts`

## 6. Unknown outcomes, recovery, takeover

- [x] 6.1 Implement the journal resolver for start/turn sends (outbound record for `(outboxId, claimEpoch)` followed by the agent's response), the resolution window timer, `outcome_unknown(lost_contact | lane_host_lost)`, owner resolution options, and automatic evidence collection for unknown tasks (Q9). Verify: `bun test apps/core/src/dispatch/unknown.test.ts`
- [x] 6.2 Implement the dispatch recovery hook (reconnect live lane hosts, journal catch-up, resolvers, lost-lane classification, timer re-arm) and the lane-host-death path while the core runs. Verify: `bun test apps/core/src/dispatch/recovery.test.ts apps/core/src/dispatch/runtime-host.test.ts`
- [x] 6.3 Write the crash and interleaving matrix of the spec (dispatch commit, lane host spawned, first turn in flight, quiescence sampling, candidate created, cancel committed, lane host death, answer vs. clear) using the real C7 lane host with a fake stdio agent and SIGKILL of the SQLite writer or the actual host (INV-DISPATCH-007 referenced). Verify: `bun test apps/core/src/dispatch/crash-matrix.test.ts`
- [x] 6.4 Implement lane termination (stop lane host, close `tt.sock`, unregister secrets, keep worktree), `task.discard` (review → `cancelled`; on `failed`, `cancelled` or `outcome_unknown` removes worktree and local branch; `not_terminal` otherwise), and `task.openLane` running the configured terminal outside any sandbox. Verify: `bun test apps/core/src/dispatch/termination.test.ts`
- [x] 6.5 Implement the published lane projection (state, since, reason, generation, fix rounds, last progress, open owner items, candidate) and assert no agent message other than agent-bound sends is ever sent. Verify: `bun test apps/core/src/dispatch/projection.test.ts`

## 7. Acceptance and review

- [x] 7.1 Write the acceptance metrics suite including 1,000 full-durability writer kills, live-lane attachments and verification handoffs, printing every mechanism count of the "Acceptance metrics" requirement against its target and failing on a miss. Verify: `bun test apps/core/src/dispatch/acceptance.test.ts`
- [x] 7.2 Record the step-07 measurement definitions (owner progress asks, status turns read, human-relayed verification returns, rework returned to the owner, ≥ 3 returns, independent "done", unknown in fault-free runs) next to the baseline fields they compare with, in `apps/core/src/dispatch/README.md`. Verify: manual: the lead checks each step-07 target in the spec has a definition that step 07 can compute from talktalk's audit log
- [x] 7.3 Handed off to u1-verify-finalize task 5.6 (owner decision 2026-12-13); criteria unchanged; not run here because awaiting_review needs C12's verifier (C12 tasks 17-23). Verify: manual: compare [task 5.6](../u1-verify-finalize/tasks.md#5-acceptance-and-gates) with the original 7.3 and the [handoff evidence](README.md#73-real-agent-run-blocked-on-c12).
- [x] 7.4 Review the interleaving and crash-matrix outputs. Verify: manual: the lead reads the output of 4.5, 6.3 and 7.1 and confirms zero violations and that every crash point in the spec has a passing test

## 8. Gates

- [x] 8.1 Run the repository gates. Verify: `openspec validate --all --strict && bun run check:fast` (paste the summary table)

## 9. Cross-review

- [x] 9.1 Record the approved C1 and C3 deltas and path scope. Verify: `openspec validate u1-dispatch-lanes --strict`
- [x] 9.2 Guard send-gate hooks and expose the post-commit fault point. Verify: `bun test apps/core/src/store/in-flight.test.ts`
- [x] 9.3 Bound recovery replay with a typed deadline. Verify: `bun test apps/core/src/dispatch/recovery.test.ts`
- [x] 9.4 Document the expanded return counts and the three runner inputs for lead review. Verify: `grep -E 'agent_exit|maxTurns|verify_unclear|runner' apps/core/src/dispatch/README.md`
- [x] 9.5 Record cross-review evidence with paths, commands and limitations. Verify: `grep -E 'interleavings|crash-matrix|acceptance.test' openspec/changes/u1-dispatch-lanes/README.md`
- [x] 9.6 Release each completed campaign database within the test process to bound disk use across ten repeats. Verify: `TT_SEED=4 bun test ./apps/core/src/dispatch/interleavings.test.ts`
- [x] 9.7 Give the two-repository Git and OpenSpec integration test a 30-second deadline for repeated runs. Verify: `bun test --rerun-each 10 ./apps/core/src/dispatch/gate.test.ts`

## 10. Adversarial review

- [x] 10.1 HIGH-2 Retry unresponsive hosts before replay without marking them lost. Verify: `bun test ./apps/core/src/dispatch/recovery.test.ts`
- [x] 10.2 LOW Reject FIFO and symlink swaps when sampling worktree contents. Verify: `bun test ./apps/core/src/dispatch/quiescence.test.ts`
- [x] 10.3 HIGH-1 Pin Git directories and reject metadata substitution, hooks and attribute drivers. Verify: `bun test ./apps/core/src/dispatch/candidate.test.ts`
- [x] 10.4 MED-3 Block duplicate dispatch and conflicting unknown review in the writer. Verify: `bun test ./apps/core/src/dispatch/unknown.test.ts`
- [x] 10.5 MED-4 Start a single quiescence check from either completion trigger and wait for the turn to end. Verify: `bun test ./apps/core/src/dispatch/inbound.test.ts`
- [x] 10.6 MED-5 Fence definitive turn send failures and clear pending work for fix and send-back turns. Verify: `bun test ./apps/core/src/dispatch/outbound.test.ts`
- [x] 10.7 LOW Restrict candidate rechecks to the verifier and use the stored lane identity. Verify: `bun test ./apps/core/src/dispatch/verification-port.test.ts`
- [x] 10.8 LOW Detect owner edits while verifying and replace stale requests without rebuilding unchanged candidates. Verify: `bun test ./apps/core/src/dispatch/verification-port.test.ts`
- [x] 10.9 LOW Preserve review and finalize waits at expiry while fencing further work. Verify: `bun test ./apps/core/src/dispatch/budget.test.ts`
- [x] 10.10 LOW Allocate the next worktree and branch after review discard without advancing the new task generation. Verify: `bun test ./apps/core/src/dispatch/worktree.test.ts`
- [x] 10.11 HARDENING Disable the commit graph and multi-pack index on every core Git invocation. Verify: `bun test ./apps/core/src/dispatch/candidate.test.ts`
- [x] 10.12 LOW Keep passing evidence and show an actionable merge conflict when the rebase budget expires. Verify: `bun test ./apps/core/src/dispatch/budget.test.ts`
- [x] 10.13 MED Defer only a stalled lane, preserve the agent, surface owner attention and resume on successful recovery. Verify: `bun test ./apps/core/src/dispatch/recovery.test.ts`
- [x] 10.14 A Isolate rejected probes, replay disconnects and failed attachments from later recovery hooks. Verify: `bun test ./apps/core/src/dispatch/recovery.test.ts`
- [x] 10.15 B Bound attachment and attempt-local send resolution, audit refused recovery writes and continue boot. Verify: `bun test ./apps/core/src/dispatch/recovery.test.ts ./apps/core/src/dispatch/unknown.test.ts`
- [x] 10.16 C Resume a recovery-only block on a clean exit and verify the completed turn after replay. Verify: `bun test ./apps/core/src/dispatch/recovery-completion.test.ts`
- [x] 10.17 D Reject alternate databases and non-regular refs and objects before Git, and kill overdue commands. Verify: `bun test ./apps/core/src/dispatch/git-safety.test.ts ./apps/core/src/dispatch/candidate.test.ts ./apps/core/src/dispatch/worktree.test.ts`
- [x] 10.18 E Clear stale reconnect markers on live progress, retaining genuine owner requests and resuming recovery-only blocks. Verify: `bun test ./apps/core/src/dispatch/recovery-completion.test.ts ./apps/core/src/dispatch/recovery.test.ts ./apps/core/src/dispatch/inbound.test.ts`
- [x] 10.19 F Use the same bounded fix-round check for conflict scheduling and repair. Verify: `bun test ./apps/core/src/dispatch/domain/fix-rounds.test.ts ./apps/core/src/dispatch/review-actions.test.ts`
- [x] 10.20 G Remove the unused GitLane export and verify the repository knip gate. Verify: `bunx knip`
- [x] 10.21 H Propagate unavailable and busy store failures, including fallback and send resolution, while isolating lane restore errors. Verify: `bun test ./apps/core/src/dispatch/recovery.test.ts ./apps/core/src/dispatch/unknown.test.ts`
- [x] 10.22 I Inspect loose objects once per operation, preserving identity and alternates checks per command. Verify: `bun test ./apps/core/src/dispatch/candidate.test.ts ./apps/core/src/dispatch/git-safety.test.ts`
- [x] 10.23 J Await Git subprocesses with bounded time and reject a split-index link before opening a shared index FIFO. Verify: `bun test ./apps/core/src/dispatch/git-safety.test.ts ./apps/core/src/dispatch/candidate.test.ts ./apps/core/src/dispatch/gate.test.ts ./apps/core/src/dispatch/worktree.test.ts ./apps/core/src/dispatch/verification-port.test.ts ./apps/core/src/dispatch/termination.test.ts ./apps/core/src/dispatch/quiescence.test.ts`
- [x] 10.24 K Bound checkout within the worktree effect budget, clean up interrupted owned trees and reject locks during probes. Verify: `bun test ./apps/core/src/dispatch/worktree.test.ts`
- [x] 10.25 L Allow existing shared object stores, persist only their alternates digest and explain changes to the owner. Verify: `bun test ./apps/core/src/dispatch/dispatch-txn.test.ts ./apps/core/src/dispatch/git-safety.test.ts ./apps/core/src/dispatch/worktree.test.ts ./apps/core/src/dispatch/termination.test.ts ./apps/core/src/dispatch/verification-port.test.ts`
- [x] 10.26 M Exercise finalize with a wider read-side limit after two fixes and assert no rebase timer and visible owner instructions. Verify: `bun test ./apps/core/src/dispatch/domain/fix-rounds.test.ts ./apps/core/src/dispatch/review-actions.test.ts --rerun-each 10`
- [x] 10.27 N Keep late journal facts without treating them as attachment after a timeout, then release the warning on confirmed recovery. Verify: `bun test ./apps/core/src/dispatch/recovery-completion.test.ts ./apps/core/src/dispatch/recovery.test.ts ./apps/core/src/dispatch/inbound.test.ts ./apps/core/src/dispatch/requests.test.ts`
- [x] 10.28 O Pin alternates or absence at the first owner dispatch and check persisted attempts before Git and in the writer. Verify: `bun test ./apps/core/src/dispatch/dispatch-txn.test.ts ./apps/core/src/dispatch/gate.test.ts`
- [x] 10.29 P Kill Git's dedicated process group at the deadline and return without waiting on inherited output pipes. Verify: `bun test ./apps/core/src/dispatch/git-safety.test.ts ./apps/core/src/dispatch/worktree.test.ts`
- [x] 10.30 Q Classify presentFact outcomes by code so only store environment failures stop boot. Verify: `bun test ./apps/core/src/dispatch/recovery-facts.test.ts ./apps/core/src/dispatch/recovery.test.ts ./apps/core/src/dispatch/unknown.test.ts`
- [x] 10.31 R Verify scheduler progress while a real Git config read is blocked on a FIFO. Verify: `bun test ./apps/core/src/dispatch/git-safety.test.ts -t 'timer ticks' --rerun-each 10`
- [x] 10.32 S Reject sharedindex.* entries and walk index entries and extensions exactly to the checksum. Verify: `bun test ./apps/core/src/dispatch/git-safety.test.ts ./apps/core/src/dispatch/candidate.test.ts ./apps/core/src/dispatch/gate.test.ts`
- [x] 10.33 T Verify both worktree links and exclude competing admin claims before removal, surfacing unsafe cleanup to the owner. Verify: `bun test ./apps/core/src/dispatch/worktree.test.ts ./apps/core/src/dispatch/termination.test.ts`
- [x] 10.34 U Ignore only ENOENT from resolving a sibling target, preserving the stale registration and refusing live duplicates, missing metadata and other errors. Verify: `bun test ./apps/core/src/dispatch/worktree.test.ts ./apps/core/src/dispatch/termination.test.ts`
