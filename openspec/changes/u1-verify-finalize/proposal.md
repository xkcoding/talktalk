# Proposal: u1-verify-finalize (C12)

**Stage:** 05 (acceptance criteria). Slice 1, batch 1.4. Depends on C1 `core-store-outbox`, C3 `credentials-keychain`, C7 `lane-host-sandbox`, C9 `authz-mandates`, C10 `attention-notifications` and C11 `u1-dispatch-lanes`.

## Why

"Done" must mean verified by the core, not reported by an agent (vision P2, AGENTS R6). Today the
coordinating Claude Code session runs the checks, sends failures back by hand, and the owner approves
merges and cleanup in chat. This change makes the core verify a quiescent candidate in its own
sandbox, report code failures to dispatch (which alone decides the at most two automatic fix
rounds), show the owner an acceptance
checklist with evidence, and then, only after the owner's accept, archive the change, push the lane
branch and open a pull request. The owner merges on GitHub; the core cleans up after the merge is
confirmed. 88% of historical tasks have no executable command, so the verifier must be honest about
what it could not check instead of rejecting those changes or passing them.

Serves `docs/product/vision.md`: U1 (change verified against its tasks, merged with approval, lane
cleaned, change archived, without the user polling), P2 (evidence over claims), P3 (explicit scope:
accept authorizes exactly one candidate), P5 (unknown outcomes are never resent), P8 (quality by
mechanism); decisions D-002 (tiered dispatch unit) and OD4 (push plus PR, owner merges, CI is the gate).
Resolves open questions Q1 (checks for prose-only tasks) and Q2 (checks that need a human) of vision §9
for Slice 1.

## Current workflow and baseline

- 100 lanes; 52 returned at least once for rework, 16 three or more times, 137 `Verification failed`
  returns (`B:rework`, `B:relays.verificationReturns`).
- Only 12.2% of 2,091 tasks have an executable verification command (255); 61.6% are prose (1,288) and
  26.2% have neither (548) (`B:openspec.tasks`). 95 of 134 changes name a human step such as SIT, a
  browser or a deployment (`B:openspec.needingHumanStep`).
- In 87 of 100 lanes the coordinator ran a check itself; 13 have no trace of one
  (`B:verification.independentlyChecked`, `.selfReportOnly`).
- Merge approvals typed into dispatch sessions: 38; owner cleanup requests: 19
  (`B:cleanup.ownerMergeApprovalsInDispatchSessions`, `.ownerCleanupAsks`).
- Two archived changes still had unchecked tasks and two unarchived changes had all tasks checked
  (`B:openspec.archivedWithUncheckedTasks`, `.activeAllTasksChecked`): archived is not accepted,
  complete is not archived.

## What changes

- **tasks.md parser and command policy**: classify each task as executable, `manual:` or unmarked;
  take commands from the base version only; run only commands whose programs are classified local and
  side-effect-free; list the rest for the owner.
- **Default checks**: detected per repo, shown and confirmed once; tasks without a command run them and
  are flagged "needs owner review".
- **Verify sandbox**: a clean checkout of the candidate, a prepare phase with registry-only network,
  then no network, no credentials, writes only in the verify directory.
- **Evidence bundle** bound to `(candidateSha, headSha, dirtyDigest, targetSha)`, immutable.
- **Tamper checks** and an acceptance checklist; accept requires acknowledgement of flags.
- **Finalize**: per-repo lock, candidate re-check, archive with a content probe, target-moved merge
  and re-verification, non-forced push, pull request, merge and CI observation, guarded cleanup,
  and the owner's send-back after a CI failure.

## Capabilities

### New Capabilities
- `verification`: verification of a candidate, the acceptance checklist and evidence, and the
  finalize sequence from owner accept to confirmed merge and cleanup.

### Modified Capabilities
- None.

## Scope and explicit non-goals

In scope: `change` tasks (D-002 main path) and, in minimal form, free-form tasks (diff, logs and
default checks, always `awaiting_review`).

Non-goals:
- Merging. talktalk never merges (OD4, SEC S5); the owner does.
- Running checks with external side effects (deploys, SIT, posting). They become owner checklist
  items. An owner-approved run of such a check is deferred; the `unclear` result class exists in the
  classifier for it but nothing produces it in Slice 1 (see design, Open Questions).
- Automatic fixes after acceptance (Q20: notify plus owner-initiated send-back only).
- Rebasing or merging an open PR when GitHub reports a conflict after the PR exists.
- Verification of `propose` tasks (C26, Slice 4) and `review` tasks (C22).
- Dispatch, candidates, quiescence and fix-turn sending (C11), sandbox profiles (C7), approval
  decisions (C9, C13), cards and checklist rendering (C14).

## Guardrails and human review points

- **Owner accept (SEC S5, externally visible actions).** The accept command authorizes exactly: the
  archive commit, a non-forced push of `change/<id>[-g<N>]`, and creation or update of one pull
  request, for the evidence-bound candidate and its clean merge with the current target when that
  re-verifies with no new flags. It does not authorize merge, force push, deleting remote refs, or any
  other repository.
- Tamper flags, an incomplete verification and unchecked tasks each need an explicit
  acknowledgement in the accept command.
- Tasks that were not machine-checked are never counted as passed; the checklist says how many.
- Uncertain decisions go to the owner: unclassifiable commands, flags, an unconfirmed archive
  (`outcome_unknown(archive_unconfirmed)`, no cleanup), an unconfirmed push or PR probe, a worktree
  with extra local changes at cleanup.

## Success criteria

Measured on replays of the historical lanes and seeded fixtures (see `specs/verification/spec.md`):
no false pass, every seeded tamper detected, every task without a command flagged, owner-relayed
verification returns for check-detectable failures reduced from 137 to 0, owner cleanup and merge
chat approvals from 19 and 38 to 0, and every final operation preceded by a SHA recheck.

## Security considerations

- Verification runs only base-version commands in a sandbox with no credentials, no control
  directory and no network after prepare; the agent cannot change what is run (INV-VERIFY-004).
- Finalize runs git and `openspec` outside the lane sandbox on agent-written files. It disables repo
  hooks and external-command config keys on every invocation, never pushes with force, and pushes only
  the lane branch (INV-FINAL-002).
- Secrets in the diff (patterns plus exact injected values) block auto-acceptance.
- The push and PR use the owner's existing `git` and `gh` logins; talktalk never reads their
  credential files (SEC S1).
- Evidence and PR body text pass the redaction filter.

## Risks and dependencies

- R-A6: 88% of tasks lack commands, so owner review load drops only as task authoring improves.
- `openspec archive` is documented as maintenance-mode for its spec merge (CLI help); the content
  probe is the safety net.
- Squash or rebase merges leave the local branch unmerged by git's definition; cleanup uses PR facts
  instead (design D9).
- Uses from other changes: C0's G-14 transitions (`awaiting_merge → running`, `finalizing →
  awaiting_review | failed`), G-15 `awaiting_merge.ci_failed` and G-16 `blocked.remote_diverged`; C3
  (redaction), C9 (trust-config matcher), C10 (items, notifications) and C11 (task machine and the
  fix-round decision; C12 reports verification results and never decides fix rounds).
