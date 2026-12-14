# Design: u1-dispatch-lanes

## Context

See `proposal.md` (Why). The reviewed architecture fixes the shape: overview §2.6 (task → attempts,
lane host, lane sandbox, fencing, quiescence and candidate, lifecycle diagram), §7.1 (U1 flow), §8
(failure model), §10.1 (INV-DISPATCH-*), §12.1 accepted defaults (Q3 worktree naming, Q8 probes
never re-arm, Q9 automatic verification after lost contact, Q18 credential confirmation per
template), OD3 (sandbox per lane), OD5 (≤ 2 fix rounds). The store contract is C1
(`openspec/changes/core-store-outbox/`); this design only adds dispatch semantics on top of it.

`apps/core/src/dispatch/` is layered as overview §2.1 prescribes: a sans-IO domain reducer (task
and attempt machines, fence, fix-round counter) and effect executors / recovery hooks that call the
adapter (C2), lane host (C7), credentials (C3) and git.

## Goals / Non-Goals

**Goals:** the behaviour in `specs/dispatch/spec.md`; ports narrow enough that C12 and C13 build on
them without editing `dispatch/`; deterministic tests for every crash point and interleaving.

**Non-Goals:** sandbox profile rules and lane host internals (C7), Codex protocol mapping (C8),
approval cards and grants (C13), verification steps and finalize (C12), attention items (C10).

## Decisions

### D1. Dispatch is the only writer of task and attempt rows

C12 and C13 change a task only by submitting commands (`verification.result`, `finalize.*`,
`approval.opened/closed`, `question.opened/closed`) that the dispatch reducer accepts or rejects.
The reducer enforces the guards (INV-DISPATCH-001: `done` needs evidence for the current candidate,
owner acceptance, confirmed merge).
- Alternative: each capability writes the task row it cares about — rejected: three writers of one
  state machine cannot keep its invariants (P8 "explicit state machines, narrow interfaces").
- Source: overview §2.6.5, §10.1 INV-DISPATCH-001.

### D2. Attempt fence uses a control version, not the raw task row version

Overview §2.2 (revision 1) listed `taskVersion` as a send-gate precondition. The task row version increases on
every change, including `running ⇄ waiting_approval` when one of two concurrent approvals resolves
and progress-line updates; using it would supersede a legitimate queued answer (spec scenario
"Waiting transitions do not supersede answers"). The fence is therefore
`attempt.current(taskId, attemptId, generation, controlVersion)` where `controlVersion` is the
protocol's attempt control version (C0 design D18): it increases exactly on entering `cancelled`,
`queued`, `verifying`, `finalizing`, `outcome_unknown`, `done` or `failed`, never on the owner-waiting
transitions. Cancel, retry, verification start, acceptance and every terminal state still invalidate
queued sends, which is what RC3 requires. The send-gate preconditions recorded on each effect are
C0's `{controlVersion, attemptGeneration, mandateVersion, approvalState?, requestKey?}`
(`questionState?` for question answers, G-18).
- Alternative: raw row version (literal reading of overview §2.2) — rejected for the reason above.
- Alternative: generation only — rejected: a cancel within the same generation must supersede.
- Adopted by C0 (design D18); overview §2.2 now names `controlVersion`.

### D3. One serial key per attempt; cancel = supersede + interrupt in one transaction

`serialKey = attempt:<attemptId>` for start, turns, answers and interrupt. Cancel uses C1's
`supersede(serialKey, "cancelled")` and then enqueues `agent.interrupt` on the same key, so it runs
after any `in_flight` send (C1 INV-OUTBOX-005). Interrupt is `idempotent` (Codex `turn/interrupt`,
overview §2.2 class table).
- Alternative: interrupt on its own key to act faster — rejected: it could overtake an in-flight
  answer and leave its outcome ambiguous; the documented Codex order (CX "Approvals") clears
  pending requests on interruption, which we want to happen after, not during, our send.
- Source: overview §2.6.3 "Cancel vs. send", RC3.

The lead approved the C1 onInFlight extension. Its writes and the send-gate transition
commit together. A hook exception or a refused write rolls back the hook and supersedes
the claim with an audit reason. Publication occurs after the commit fault point.

### D4. Gate = read-only precheck + in-transaction DB re-check

The precheck runs outside the transaction (it spawns `openspec validate` and `git`), returns
`{baseSha, validateDigest, targetBranch}`, and the dispatch command carries it. Inside the
transaction the reducer re-checks DB-only facts (no active lane for (repo, change), instance state,
template, credential states). Base commit = HEAD of the repository's primary checkout; the change
directory must be committed there with no uncommitted edits, so the validated content equals the
content at `baseSha` (TOCTOU closed because the worktree is created from that immutable commit).
- Alternative: validate inside the new worktree after creation — rejected: a failing gate would then
  leave a worktree and need a `queued → failed` path for an ordinary refusal.
- Alternative: base = `origin/<target>` — rejected: changes are usually written locally and not yet
  pushed; the PR then carries the proposal commit too, which is OpenSpec's normal flow.
- Source: overview §2.8.2 "Dispatch gate", DP-04, Q3.

### D5. Worktree naming and probe

The writer assigns N from the number of prior attempt records for the repository and change plus
one. This keeps names unique across tasks even when review discard leaves the first tree intact.

`git worktree add <root>/<repo>.worktrees/<change-id>-g<N> -b change/<change-id>[-g<N>] <baseSha>`,
run by the core outside lanes; `probeable` with probe = path exists ∧ `git -C <path> rev-parse HEAD`
= base ∧ branch name matches. Collisions fail definitively; nothing existing is touched. A probe
after a setup crash that is inconclusive (anything but the exact expected path, branch and HEAD)
leaves the effect `unknown` and moves the still-`queued` task to `outcome_unknown(setup_unconfirmed)`
(C0 G-14 transition `queued → outcome_unknown`); a lane-host spawn that cannot be confirmed on
restart does the same. The owner resolves it (`task.resolveUnknown`: `failed` or `redispatch`);
nothing is deleted or retried automatically (P5, Q8).
- Alternative: `outcome_unknown(lost_contact)` — rejected: `lost_contact` means an agent turn or send
  was in flight (C0 D12), and `queued → outcome_unknown` needs its own reason so the owner sees that
  no agent ever ran.
- Alternative: `queued → failed(agent_start)` — rejected: the worktree or lane host may exist, and
  calling it failed would hide a possible half-created lane (P5).
- Source: overview §2.6, §12.1 Q3 (accepted default), §2.2 class table ("worktree create (path +
  HEAD)").

### D6. Quiescence on durable timers; digest definition

Samples are durable timers (C1) so a restart resumes sampling; samples taken before a crash are
discarded (a restart is a discontinuity). Digest = SHA-256 over HEAD, `git status --porcelain=v2
-z --untracked-files=all`, and the content hash of each dirty or untracked non-ignored file. Settle
interval is a setting with a code default; no bound on re-sampling, because the wall-clock budget
(D11) ends a runaway attempt.
- Alternative: trust `turn/completed` alone — rejected by RC4 (processes the agent started can keep
  writing).
- Source: overview §2.6.4, RC4, Codex `turn/completed` (CX "Events").

### D7. Candidate commit built with a temporary index and pinned by a hidden ref

Core Git commands pin the recorded common and worktree admin directories. Each lane call checks
the gitfile, commondir, reverse link and branch. A changed identity fails closed. The primary
checkout must have a Git directory and lane-local configuration is unsupported. Hooks and
attribute drivers are disabled. Core Git also ignores the commit graph and multi-pack index
because lanes can write object metadata. Before invoking Git, check both primary and lane
storage for alternate object databases and non-regular ref and object files. Traverse
each object and ref tree once per operation, including nested digest calls. Recheck
identity, alternate databases and index paths on every command. For an owner checkout using shared objects, record the SHA-256 of the regular
`objects/info/alternates` file at base validation. An omitted digest means it was
absent. Store only the digest in the attempt and worktree effect. A changed file,
including creation or removal, fails with owner instructions. The first owner dispatch pins the repository state in its durable attempt record before
any lane can run. All subsequent dispatches compare the file against stored attempts
by repository id or checkout path, including retired and terminal attempts. The same
check runs in the writer to serialize competing first dispatches. A different baseline
requires owner intervention. Dispatch never refreshes it from the checkout. Run asynchronous commands in dedicated process groups with concurrent output drains.
The deadline covers exit and both drains. Kill the group and discard partial output
without waiting for helper-held pipes after expiration. Pin the index for index
operations and disable split-index creation. Reject sharedindex.* entries even
without a link. Walk the SHA-1 index entries (versions 2–4) and extension frames,
rejecting split-index links and any bytes left before the checksum. Kill local Git commands after five seconds
and fetch after thirty seconds. Worktree add has a 90-second bound inside its 120-second
effect deadline, leaving time for probes and cleanup. An interrupted executor verifies
the recorded identity before cleanup and reports any unsafe remainder to the owner.
Before removal the new admin directory must point back to the recorded worktree
and no sibling may claim the same path. Ignore an unpruned sibling only when
resolving the target named by its readable gitdir file returns `ENOENT`. Missing
metadata, other lookup errors and ambiguous ownership leave both the checkout
and the branch for owner inspection.
A crash probe is read-only and rejects both lock markers and a missing index. Discard interrupted output even when probing for a missing ref. The transport allowlist is HTTPS, SSH and file for local remotes.

Hash the tracked and non-ignored bytes with `git hash-object --no-filters --stdin`, build a private
index with `git update-index -z --index-info`, run `git write-tree` and `git commit-tree`, then
`git update-ref refs/talktalk/candidates/<attemptId>/<n> <candidateSha>`. The agent's index, files
and branch are untouched. The hidden ref keeps the commit reachable until cleanup (default `gc`
prunes unreachable objects after `gc.pruneExpire`, two weeks — https://git-scm.com/docs/git-gc), and
the lane profile (C7) must deny writes under `refs/talktalk/`.
- Alternative: commit on the branch — rejected: it would change the agent's state under it.
- Alternative: rely on the object being recent — rejected: acceptance can come days later.
- Source: overview §2.6.4 (candidate definition), RC4; https://git-scm.com/docs/git-commit-tree,
  https://git-scm.com/docs/git-update-ref.

### D8. Agent-bound sends are `once`; unknown resolved from the journal

Every send carries its effect context `(outboxId, claimEpoch)` into the adapter (C2 outbound
context). The lane host journals each outbound write with that pair before sending it and orders it
against the agent's messages (C7 "Journal before forward"). A registered C1 resolver looks in the
journal for the outbound record of the unknown send followed by the agent's response to that
JSON-RPC id; found → `done` (confirmed fact). No outbound record in a caught-up journal proves the
send never left, but a "not done" never re-arms (Q8): the row stays `unknown` and the evidence says
"not sent". Not resolved by the end of a resolution window (durable timer) → `outcome_unknown`. The send is never
repeated (Q8, INV-OUTBOX-002). Approval-answer resolution (via `serverRequest/resolved`) belongs to
C13 with the same mechanism.
- Alternative: classify agent sends `probeable` — equivalent outcome, but the overview's class table
  lists them `once`; keeping `once` plus a fact resolver states plainly that nothing re-arms.
- Alternative: no resolver; every crash with a send in flight becomes an owner question — rejected:
  it would turn ordinary core restarts into owner work (P1, P9).

### D9. Recovery order and classification

C1 recovery runs first (claims, leases, class rules; `onUnknown` hooks only record "awaiting
resolution" for agent sends). Then the dispatch recovery hook: for each non-terminal attempt ask C7
whether its lane host answers with the lane id; reconnect and catch up the journal (applied once per
offset); then run resolvers; then classify lost lanes per spec ("Lost lanes are classified on
recovery") following overview §8.2; then re-arm quiescence and budget timers (C1 does the arming).
A confirmed probeable host resolves its epoch through a fresh liveness probe even outside
boot. The continuation rechecks the attempt fence in the transaction. A replay that
does not reach the host head in 30 seconds fails with `replay_timeout` and releases
the listener. Attachment and resolution of that attempt's sends each have a separate
30-second deadline (`attach_timeout`, `resolve_timeout`). Five unanswered C7 probes,
a deadline or a failed lane restore or transport defer only that lane. During send resolution, conflict and invalid_transition mean the fact is inconclusive or the effect already moved. A typed command refusal such as observer_failed defers only its attempt. Unexpected exceptions propagate. An unavailable or persistently busy store stops boot even during fallback. If the classification
commit is refused, a separate command records the refusal code and defers the same
attempt. A second refusal goes to the recovery error list. Dispatch records `reconnectPending` and publishes the reason and owner item
count. For running work it enters `blocked(owner_input)` so C10 opens an attention item. Other
states keep their existing review or approval and expose the reconnect warning on the lane.
After a replay or attachment failure, late traffic still advances the journal cursor
and records turn facts. It cannot by itself confirm an attached session or release
the reconnect block. A later unanswered probe cannot downgrade that requirement.
The next recovery retries the same lane. After replay and attachment it clears the marker and
resumes only a block created by recovery, leaving unrelated owner requests intact.
C12's hook (re-verify `verifying` attempts) runs after dispatch's.
- Source: overview §8.2, T11, RA6.

### D10. Credential injection in memory only

At lane start: `credentials.resolveForInjection(mandate.scope.secrets)` (C3) → values in memory →
sent to the lane host through the one-shot stdin envelope (C7) → agent spawn env only; never argv, files
or the lane host's own environment (another same-UID process could read a process environment).
The approved C3 exception permits only the exact `NPM_TOKEN` name in the reserved npm
namespace. All mandate and entitlement checks apply. Values are registered with C3's exact-value redactor for the lane's life. After a core restart the
core re-reads them from the Keychain for redaction only; if that fails, evidence is flagged
"exact-value redaction unavailable" so the owner reviews it (C12 tamper check cannot use exact
match).
- Source: overview §2.12 "Forward injection", RA4, Q18; SEC S1; vision P3.

### D11. Budgets from the mandate

`maxTurns` counts agent turns of the attempt; `wallClock` is a durable timer from attempt start on
the injected Clock. Review and finalize waits preserve passed work. The original deadline still
prevents new turns after a wait. During active work exhaustion enqueues an interrupt and moves to `failed(timeout)` (reason from
G-6). Fix rounds use `min(budget.maxFixRounds, 2)` persisted on the attempt.
- Source: overview §2.7 mandate `budget`, OD5, INV-DISPATCH-006, §12.3 G-6.

After the deadline a merge conflict stays `blocked(merge_conflict)` with the passing evidence.
The lane shows one open owner item and explains that the owner can inspect the worktree,
cancel and dispatch again. Check the deadline at both the finalize report and rebase timer.
The timer is bound to the conflict episode so a progress update cannot silently suppress it.

### D12. Transitions are published; attention is wired later

The reducer emits typed transitions with origin data; C10 turns needs-owner and unknown states into
attention items and notifications. Dispatch does not import C10 (not in its dependency list,
overview §11.2); C16 wires the modules.
- Alternative: depend on C10 — C10 is in batch 1.2 and C11 in 1.3, so the batch order would not
  change, but it adds coupling the slice plan did not list. **Open question for the lead** below.

### D13. Model-based and crash tests

The C1 seeded scheduler drives real outbox gates and dispatch commands with a C2 recording
port. The durability campaign uses a separate SQLite writer for each seed, SIGKILL inside
the start executor and simulated Git, lane and verifier ports. The integration matrix uses
real Git and the C7 test host with a fake stdio agent. Each core process owns both the
dispatch database and the C7 endpoint. See the change README for commands and evidence.

## Interfaces consumed (by capability)

| Capability | What dispatch needs |
|---|---|
| `protocol` (C0) | Task states and reasons: approved gaps G-1 (`finalizing`), G-2 (`blocked.merge_conflict`), G-6 (`failed.timeout`), G-8 (`awaiting_merge`), G-9 (`outcome_unknown.lane_host_lost/verify_unclear/archive_unconfirmed`, keep `lost_contact`), G-11 (`failed.agent_start/pr_closed`). G-14 transitions used here: `queued → failed` (agent start, worktree or credential failure), `queued → outcome_unknown` with reason `setup_unconfirmed` (inconclusive setup probe), `verifying → running` (fix turn), `verifying → cancelled` and `awaiting_review → cancelled` (owner discard), `outcome_unknown → awaiting_review` (owner accepts passing evidence, Q9). Attempt `controlVersion` and send-gate preconditions (D18); G-18 `question` states for question answers. Owner commands `task.dispatch`, `task.cancel`, `task.retry`, `task.sendBack`, `task.discard`, `task.resolveUnknown`, `task.openLane`. Error codes and detail reasons: `gate_refused` (`change_invalid`, `change_uncommitted`, `instance_not_ready`, `active_lane_exists`, `template_missing`, `credential_unavailable`), `stale_generation`, `lane_mismatch`, `invalid_args` (`path_outside_worktree`), `invalid_transition` (`not_cancellable`, `done_requires_merge`), `precondition_failed` (`session_ended`, `not_terminal`), `not_permitted`. `approval_relay_unavailable` is an audit slug of this change, not a protocol error. |
| `core-store` (C1) | `commit()`, entity and migration registration (namespace `dispatch`), effects with classes and serial keys, `supersede`, precondition kinds, resolvers, durable timers, recovery hooks, seeded scheduler, kernel ports. |
| `agent-adapters` (C2) | Driver/instance/session contract: start (cwd, env, sandbox policy), send turn, respond, interrupt, each taking the outbound effect context `(outboxId, claimEpoch)`; normalized events with `turnId`, `itemId`, `requestKey`; the JSON-RPC id of each send recoverable from the journal; capability flags; instance readiness (`ready`, `not_installed`, `not_logged_in`, `untested`); fake agents and replay harness. |
| `credentials` (C3) | Credential refs and states; `resolveForInjection(refs)` returning in-memory values; exact-value redactor register/unregister; in-memory fake. |
| `lane-host` (C7) | Spawn a detached lane host for (laneId, profile from mandate, agent command, env); hand secrets over the lane-host socket in memory; `alive(laneId)` answering with the lane id; reconnect and journal catch-up from an acked offset with `(laneId, offset)` delivery; outbound records journalled with `(outboxId, claimEpoch)` before the write; outbound gate honouring the epoch; agent-exit and host-loss facts; `tt.sock` bound to (lane, attempt), closed when the attempt is terminal; profile denying writes under `refs/talktalk/` (not yet in C7's spec); stop lane host. |
| `authorization` (C9) | Mandate instantiation from the repo template inside the dispatch transaction (pure), mandate version, budget, `scope.secrets`, coverage gaps; decision pipeline for normalized agent requests (`allow(ruleId) | deny(ruleId) | owner`). |

## Interfaces provided

| Interface | Consumers |
|---|---|
| Command handlers: `task.dispatch`, `task.cancel`, `task.retry`, `task.sendBack`, `task.discard` (review → `cancelled`; on a terminal task removes the worktree, as in C0's command table), `task.resolveUnknown` (`review`, `done` → `done_requires_merge` for change tasks, `failed`, `redispatch` = new generation), `task.openLane`; the `awaiting_review → finalizing` transition of `task.accept` (handler in C12, transition applied by this reducer) | C5 (owner ingress), C14 |
| `enqueueAgentSend(attempt, kind, payload, extraPreconditions)` on the attempt serial key with the fence | C13 (approval and question answers) |
| Precondition kind `attempt.current` | C1 send gate, C13 |
| Verification port: `verification.requested{attempt, candidate}` out; `verification.result{candidate, outcome: pass | code_fail | infra_fail | unclear, failureClass?, evidenceRef}` in — a report only; the fix-round decision (OD5, INV-DISPATCH-006) is made here; `candidate.recheck(attempt)` | C12 |
| Finalize commands accepted from C12: `finalize.started/blocked(merge_conflict | remote_diverged)/unknown(archive_unconfirmed)/reverifyFailed(evidenceRef)/prOpened/mergeConfirmed/cleanedUp/prClosed` — reports; this reducer decides and applies the transition (`reverifyFailed` → `finalizing → failed(tests)`, since `finalizing → running` does not exist and no automatic fix follows acceptance, Q20) | C12 |
| Published lane projection and typed transitions with origin data | C10, C14, C16 |

## Risks / Trade-offs

- [C7 features unverified until S4: detached survival, outbound epoch gate, `refs/talktalk/` write
  denial] → C11 cannot merge before C7; the restart tests run against the real lane host.
- [Correlation ids need adapter support] → C2 contract assumption; without it every crash with a
  send in flight becomes `outcome_unknown(lost_contact)` (safe, but more owner work).
- [Control version is a deviation from the overview's wording] → recorded in D2 for the lead.
- [Base = local HEAD may carry unrelated local commits into the PR] → the dispatch card (C14) shows
  `baseSha` vs. target so the owner sees it.
- [Unbounded re-sampling while an agent's process writes] → wall-clock budget ends it with
  `failed(timeout)`.
- [Injected secrets readable inside the lane] → honest limit R-A11; mandate limits which, sandbox
  network allowlist limits where.

## Migration Plan

New namespace `dispatch` version 1 (tasks, attempts, candidates, lane bindings, applied journal
offsets). No existing data. The current `dispatch:*` skills keep working in parallel until step 12
roll-out; nothing here reads their state.

## Open Questions

- Lead: should C11 list C10 as a dependency so dispatch raises attention items directly, instead of
  publishing transitions for C16 to wire (D12)? Either keeps the specs unchanged.
