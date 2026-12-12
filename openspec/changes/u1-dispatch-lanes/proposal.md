# Proposal: u1-dispatch-lanes (C11, capability `dispatch`)

- **Stage:** 05 (acceptance criteria). No product code until the owner signs step 05 (AGENTS.md R1).
- **Serves:** `docs/product/vision.md` U1 (dispatch an OpenSpec change, supervise, verify — without
  the user polling), U2 (answers reach the right lane: fencing and serialization), P1 (no status
  polling), P2 ("done" means verified by checks), P3 (lanes run inside an explicit mandate), P4
  (structured agent protocol; terminal output is never a result), P5 (persist intent before side
  effects; an unknown outcome never authorizes a retry), P8 (explicit state machines), D-002
  (OpenSpec change with automated acceptance is the main path), D-004 (Codex first).
- **Architecture:** `docs/architecture/overview.md` §2.6 (task/lane dispatch, lane host, sandbox,
  fencing, quiescence, lifecycle), §2.5 (adapter contract), §2.7 (mandate), §2.12 (forward
  injection), §3 (T3, T6, T7, T9–T11), §5 (DP-04, DP-05, DP-08, DP-10, DP-12), §6, §7.1, §8,
  §10.1 (INV-DISPATCH-*), §11.2 (C11, batch 1.3), §12.1 (Q3, Q8, Q9, Q18 accepted), §12.2 (OD3, OD5).

## Why

The owner's largest measured costs in U1 are supervision and rework. Over 60 days and 100 lanes:
637 scheduled status wakeups plus 55 hand-typed progress asks (`B:statusPolls`), 137 verification
failures relayed back into lanes by the coordinator (`B:relays.verificationReturns`), and 52% of
lanes returned for rework at least once, 16% three times or more (`B:rework.allAgents`). Supervision
is tied to one interactive session, and nothing proves that a relayed message reached the lane it
was meant for (`docs/product/current-state.md` §2–3). This change makes the core own the lane: it
starts the agent in an isolated worktree, fences everything that goes in or out, decides when the
agent has really stopped, hands an exact candidate to verification, sends up to two automatic fix
turns, and turns every lost outcome into an owner decision instead of a silent retry.

## What Changes

- **Task/attempt state machine** for `change` tasks: one active attempt per task, monotonically
  increasing generation, transitions only from the protocol table (C0).
- **Dispatch gate** (DP-04) and creation of task + attempt + mandate in one transaction.
- **Worktree and lane lifecycle**: worktree from the recorded base commit, lane host and lane
  sandbox through C7, credentials injected at lane start from the mandate through C3, agent
  session and initial turn through the C2 adapter contract.
- **Inbound fencing** of adapter events and `tt` calls; **outbound fencing** of every agent-bound
  send through the C1 outbox on one serial key per attempt with an attempt fence precondition.
- **Cancel/send serialization**: a committed cancel supersedes every queued send, the interrupt
  runs after any send already in flight.
- **Quiescence and candidate**: completion triggers only start a check; evidence is bound to
  `(candidateSha, headSha, dirtyDigest, targetSha)`; re-check before any final action.
- **Fix rounds**: at most `min(mandate.budget.maxFixRounds, 2)` automatic fix turns per attempt.
- **Unknown outcomes**, **budget limits**, **owner retry as a new generation only**, **recovery**
  after core restart (lanes keep running), **human takeover** by opening the worktree in the
  owner's terminal.
- **Lane projection** published on every change so the shell shows progress without polling.

## Capabilities

### New Capabilities

- `dispatch`: the lifecycle of engineering tasks and their attempts — gate, worktree, lane start,
  credential injection, fencing in both directions, cancel/send serialization, quiescence and
  candidate, verification hand-off, fix rounds, budgets, unknown outcomes, retry, recovery and the
  lane projection.

### Modified Capabilities

- `core-store` supports atomic, guarded onInFlight writes at the send gate.
- `credentials` allows the exact NPM_TOKEN name subject to all entitlement checks.

## Impact

- **Owned paths:** `apps/core/src/dispatch/**` (tests colocated as `*.test.ts`).
- **Depends on:** C1 `core-store`, C2 `agent-adapters`, C3 `credentials`, C7 `lane-host`, C9
  `authorization` (overview §11.2). Consumed by C12 `verification`, C13 `decision-relay`, C14
  `work-surfaces`, C16 `slice1-acceptance`, C22 and C26 in later slices.
- **Protocol (C0) assumptions:** the task transitions and reasons listed in design.md "Interfaces
  consumed" (approved gaps G-1, G-2, G-6, G-8, G-9, G-11 plus four transitions this change needs).

## Current workflow and baseline

`docs/product/current-state.md` §2: the owner runs `/dispatch:codex` in a Claude Code session; a
herdr worktree lane per change (119 creates, 115 removes; `B:lanes.herdr`); the coordinator wakes
itself 6.37 times per lane to check status and the owner still asks 0.55 times per lane
(`B:statusPolls.manualPollsPerLane`); 87% of lanes have a trace of an independent check, 13% are
self-report only (`B:verification.independentShare`); failures are relayed as `Verification
failed …` (137 returns).

## Scope and non-goals

- In scope: `change` tasks (OpenSpec) on one repo per task, Codex through the C2 contract (any
  ready adapter works the same), Slice 1 behaviour above.
- Non-goals: `free`, `review` and `propose` task kinds (D-002 free-form path and U3/U4 arrive in
  later changes); task dependencies (`blocked(dependency)` is not produced in Slice 1); resuming an
  agent thread into a new generation; an embedded terminal or PTY (RA1); power assertions (RA1,
  risk R-A8); a circuit breaker or automatic task retry (RA1); approval cards and grants (C13);
  verification steps, archive, push, PR and cleanup (C12); attention items and notifications (C10;
  this change publishes the transitions they need); the sandbox profile and lane host internals (C7).

## Guardrails and human review points

- The owner alone: dispatches, retries (new generation), cancels, accepts, sends back, discards,
  and resolves unknown outcomes (S5 for discard: irreversible).
- Code decides only inside the owner's mandate: the gate (refuse with reasons), quiescence, fix
  turns within the budget, budget exhaustion, and recovery classification; anything uncertain
  becomes `outcome_unknown` or a refusal the owner sees.
- No agent message can move a task to `verifying`, `awaiting_review` or `done`; agent signals only
  trigger checks (P2).
- Human review: `manual:` tasks have the lead run the real-Codex lane once and review the
  interleaving report.

## Success criteria

The acceptance metrics requirement in `specs/dispatch/spec.md` holds: mechanism counts on the test
suite (zero stale events applied, zero sends after a committed cancel, zero automatic resends of
unknown sends, zero fix turns beyond the budget, zero verifications of a non-quiescent worktree),
and the proposed step-07 targets against the baseline (0 owner progress asks per change vs. 0.55;
0 human-relayed verification returns vs. 137; rework returned to the owner ≤ 26% of eval changes
vs. 52%), which the owner confirms or changes at sign-off.

## Security considerations

- Every lane runs in its C7 sandbox; the owner channel and control directory are unreachable from
  it (INV-SEC-001, owned by C7). `tt` calls carry no capability beyond their lane.
- Credentials: only refs listed in the mandate (confirmed once per repo template, Q18) are read
  from the Keychain at lane start, held in memory, passed to the lane host over its socket and into
  the agent's spawn environment; never written to the DB, journal, logs, outbox, worktree or the
  verification environment (INV-CRED-001). Honest limit: every process in the lane can read them
  (risk R-A11).
- Candidate commits are pinned under a ref namespace the lane cannot write.

## Risks and dependencies

- C7 must deliver the lane host, journal offsets, outbound epoch gate and in-memory secret hand-off
  that S4 has not yet verified (risks R-A5, R-A10); C11 cannot merge before C7.
- Codex app-server is experimental (R-A2); the adapter contract (C2) isolates C11 from it.
- The step-07 rework target depends on task authoring (88% of historical tasks lack a command, risk
  R-A6); acceptance of such tasks stays with the owner via C12.
- New invariant ids (INV-DISPATCH-010…014) need a C0 registry follow-up before their tests merge.
