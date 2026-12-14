# Design: u1-verify-finalize (C12)

Sources: `docs/architecture/overview.md` §2.2 (effect classes, send gate), §2.6.4 (candidate), §2.8
(verification, acceptance, finalize), §5 (DP-09..DP-12, DP-23, DP-24), §6, §7.1, §8.1–8.3, §10.1,
§12.1 Q8, Q19, Q20, §12.3 (G-1, G-2, G-8, G-9, G-11, G-12; C0 adds G-14 transitions, G-15
`awaiting_merge.ci_failed`, G-16 `blocked.remote_diverged`), §13 (RC2, RC4, RC6, RC7, RA5);
`scripts/baseline/DEFINITIONS.md` §2–3 (task classes, rework, verification); ADR 0003 §2.7–2.9
(CI is the gate; PR body fields); `docs/security.md` S1, S3, S5; CLI help read on this machine:
`openspec archive --help` (2.3.0: `--yes`, `--skip-specs`, "deterministic spec merge is in maintenance
mode"), `gh pr list --help` (`--head`, JSON fields `headRefOid`, `state`), `gh pr checks --help`
(`bucket` field: pass, fail, pending, skipping, cancel). Spec: `specs/verification/spec.md`.

## Context

- C11 hands over a quiescent candidate `(candidateSha, headSha, dirtyDigest, targetSha)` and owns the
  task and attempt machines, the fix-round decision and fix-turn sending (C12 only reports results),
  lane lifecycle and worktree removal. C7 provides
  sandbox profile generation and a runner. C1 provides transactions, leases, the outbox with effect
  classes and the send gate.
- `apps/core/src/verify/` is empty; AGENTS.md R5 says every task has a command or `manual:`.
- The registry (`status.json`) has `verifying`, `awaiting_review`, `done`, `failed`, `blocked`,
  `outcome_unknown`; G-1, G-2, G-8, G-9, G-11 add `finalizing`, `merge_conflict`, `awaiting_merge`,
  the unknown reasons and `pr_closed`; C0's G-14, G-15 and G-16 add the transitions below,
  `awaiting_merge.ci_failed` and `blocked.remote_diverged`.

## Goals / Non-Goals

**Goals:** a verdict nobody can talk their way past; an honest checklist; a finalize sequence that
survives crashes and concurrency without duplicating an external effect.
**Non-Goals:** merging, external checks, post-acceptance auto-fix, propose and review task
verification, UI.

## Decisions

### D1. Explicit task grammar, not command guessing
- A command is a backticked span inside a verification clause (`Verify:` / `验证：`), or the task is
  `manual:`; everything else is `unmarked`.
- Alternatives: the baseline regex (a backticked span naming one of a fixed program list): it was
  built to count, and it would run example commands that appear in prose; an LLM to extract commands:
  not deterministic, and models never define scope (P3).
- Consequence: the 255 historical tasks the baseline counts as executable are classed by their clause
  form; some become `unmarked`. The eval replay (step 07) reports both counts.
- The R5 linter checks all active changes repository-wide. After the rebase, we normalised
  the verification wording in `core-daemon-lifecycle` and `u2-decision-relay` once, keeping
  the commands and the linter rules unchanged.

### D2. Base commands only
- The base `tasks.md` is stored by C11 at dispatch. The candidate's copy is compared, never run.
- Alternative: run the candidate's. Rejected: an agent could rewrite its own exam (RC2, overview §2.8.2).

### D3. Command policy classifies programs, unknown means owner
- Each command is parsed into simple commands with a shell-word parser (pipes, `&&`, `;`, `$(...)`);
  each program is looked up in the repo check configuration and a built-in list of local,
  side-effect-free programs (test runners, linters, `git diff`, `openspec validate`, `tsc`,
  `cargo test`, ...). All local: run through `/bin/sh -c` inside the sandbox. Any other: not run.
- Alternative: run everything and rely on the sandbox. Rejected: a denied network call would exit
  non-zero and be misread as a code failure, sending the agent to "fix" a check that cannot run here.
- Alternative: a deny-list. Rejected: unknown means unsafe in a security setting; uncertain goes to the owner.

### D4. Default checks run once per verification and mark tasks, not pass them
- Detection reads repo files (list in the spec); confirmation is stored per repo (Q19). A failing
  default check is a `code_fail` for the whole attempt. They never turn an `unmarked` task green:
  that is the whole point of "needs owner review" (RA5, INV-VERIFY-001).
- Alternative: refuse to dispatch changes without commands (88% of tasks). Rejected in overview §12.4.

### D5. Clean checkout, two sandbox phases
- Source: overview §2.8.1. `git worktree add --detach <verifyRoot>/<taskId>-<n> <candidateSha>` (or an
  APFS clone when the repo opts in; evidence says so), phase A `prepare` with a profile allowing the
  repo's registry hosts, phase B checks with a profile that has no network.
- Alternative: verify in the agent's live worktree. Rejected: races with a still-writing agent and
  lets a check mutate what is being judged (RC2).
- Each command gets a wall-clock timeout from the injected Scheduler; there is no sleep or polling in tests.

### D6. Result classes; infrastructure failure never consumes a fix round
- `code_fail` is reported to C11 as `verification.result`; C11 alone decides a fix turn or
  `failed(tests)` (OD5, INV-DISPATCH-006). C12 keeps no fix-round counter. `infra_fail` is retried up to twice on the same candidate,
  then evidence status is `incomplete` and the task goes to `awaiting_review` with a flag requiring
  acknowledgement.
- A sandbox denial is a diagnostic. The checklist and the repair prompt report observed denials,
  including those from a check that returned zero. The check's exit status determines its verdict
  unless a trusted per-run Seatbelt report matches one of these verifier-owned needs in
  `apps/core/src/verify/sandbox.ts` and `runner.ts`:
  - `file-read-data` on the exact Git executable resolved by `xcrun`.
  - `file-read-data` on the private temporary directory itself, configured as both `HOME` and
    `TMPDIR` for temporary files and caches. No candidate-selected child or shared cache qualifies.
  - `network-outbound` to the exact `127.0.0.1` address and port of this run's registry proxy,
    during prepare only. Checks need no network. A hidden address, another port, or a proxy
    rejection of an arbitrary request is insufficient.
  The verifier keeps counts and discards event details. It never infers a violation from check output.
- If `sandbox-exec` starts but cannot apply the profile, its nonzero exit is `code_fail` and spends a fix round
  when one remains. The verifier cannot trust stderr to distinguish that failure from candidate output.
- Each check waits about 1–3 seconds for `log show` (measured 1.0–2.8 s in round 2).
  This happens after the command deadline is cancelled. A failed query or a kill at the three-second
  limit leaves the count unavailable, with a notice and no effect on the check verdict.
- A check timeout counts as `code_fail` unless the core can independently establish an
  infrastructure failure. A deliberately hanging check and a slow check on an overloaded machine
  can look identical. This keeps a candidate from forcing an acknowledgeable incomplete result by
  hanging, at the cost of potentially spending a C11 fix round on valid code when the host is busy.
- Alternative: fail the task. Rejected: `failed` means the agent's work failed; here our tooling did.
- Alternative: leave it in `verifying`. Rejected: silent.
- `unclear` has no producer in Slice 1 (external checks are not run). The classifier and the
  `outcome_unknown(verify_unclear)` mapping stay, so INV-VERIFY-001's last clause remains testable.

### D7. Evidence is content-addressed and immutable
- Files under `<control dir>/evidence/<taskId>/<candidateSha>/` plus a digest row; later facts
  (archive commit SHA, PR number) are appended as addenda that reference the bundle digest, never
  edits. The PR body quotes the digest.

### D8. Tamper checks are diff and journal based
- Computed in code from `git diff --name-status base..candidate`, the added and removed lines, the
  base and candidate `tasks.md`, the C11 dispatch-time digests of the main checkout and sibling
  worktrees, and journal-reported write paths. Trust-configuration paths come from the matcher C9
  owns (one list, shared); check-definition files come from default-check detection plus the repo's
  configured globs.
- Resolve literal preload paths relative to each Bun configuration and script paths relative
  to their package or check root. Inspect both revisions so removing a reference cannot hide
  a change to its former target. The gate wrappers, shared gate scripts, lockfile, environment
  files and local tool shims are also check definitions. Report added tests for owner review
  even when they contain no recognizable skip marker.
- Filename matching is a heuristic. It cannot cover all candidate code. A runner can load
  a computed path, a package alias, an indirect import or a modified existing test that exits
  before assertions run. The verifier does not execute candidate code to discover inputs.
  A green exit and no flags leave that risk for owner review and independent CI.
- Limit, stated honestly: a write outside the worktree that the sandbox allowed and the journal
  did not report is not detectable here; the lane sandbox is the control for that (INV-SEC-001).

### D9. Accept acknowledges flags, not every unchecked task
- Per-item marking would ask the owner to click about 11 items per change (88% of a median 13
  tasks), which defeats P1 and P9. Flags (tamper, incomplete, unchecked tasks) are rare and
  consequential, so each needs an id-level acknowledgement; unchecked tasks are counted and listed
  in the audit row of the accept.
- Alternative: block accept until `manual:` items are marked. A reasonable UI choice for C14; the
  command does not require it.

### D10. The finalize lock is a leased DB row with a fencing epoch
- Key: `realpath(git rev-parse --git-common-dir)`. Acquire by CAS; renew while holding; every finalize
  step is an outbox effect whose preconditions include the lock epoch (C1's send gate re-checks it).
- Alternative: `flock` on a file in the common dir. It releases on crash, letting another finalize
  start before the crashed one is recovered, and it does not fence a paused holder.
- Waiting finalizes show a trace line only; the registry has no state for "waiting for lock".

### D11. Finalize order and the git rules
- Order: preflight (outside the lock) -> lock -> candidate re-check -> work commit of the candidate
  tree on the lane branch -> `openspec archive <id> --yes` (`--skip-specs` only when the change has no
  spec deltas; never `--no-validate`) -> archive commit -> probe -> fetch target -> merge and
  re-verify if moved -> push -> probe -> PR create -> probe -> release.
- Why a work commit first: the candidate may be a dirty worktree that the agent never committed; the
  branch must carry exactly the verified tree plus the archive commit.
- Every git invocation passes `-c core.hooksPath=/dev/null -c core.fsmonitor=false`, and clears
  pager, editor, external diff and `GIT_*` variables the core did not set, so planted hooks and config
  do not run outside the sandbox (N5 spirit). The list lives in one function with a test per key.
- Alternative: implement archive in code. Rejected: duplicates the CLI's spec merge, whose output the
  probe checks anyway; the CLI is pinned through `mise`.
- Effect classes (overview §2.2): work commit, archive, push, PR create are `probeable`; a probe that
  does not confirm yields unknown even when "not done" is evident. This is stricter than needed
  (a plain push of the same SHA is repeatable) but it follows Q8 and keeps one rule.

### D12. `git` and `gh` as the transport
- Alternatives: the GitHub REST API with a token (the core would hold a credential, SEC S1 forbids
  reading other tools' stores and N2 limits secrets); libgit2 (a new native dependency). `git push`
  and `gh pr create` use the owner's existing logins.
- PR facts come from `gh pr view --json state,mergedAt,mergeCommit,headRefOid,statusCheckRollup` and
  `gh pr checks --json bucket,name,state`; CI `none` counts as green after the first observation.

### D13. Cleanup uses pull-request facts, not `git branch -d`
- After a squash or rebase merge `git branch -d` refuses because the commits are not reachable from
  the target (git's definition). Rule: try `-d`; if it refuses, delete with `-D` only when the PR is
  merged, `headRefOid` equals the pushed SHA, and the worktree HEAD equals it with a clean tree.
  This refines overview §2.8.4 ("`git branch -d` (refuses unmerged)"); the safety intent (never lose
  unpushed work) is kept by the head match and the clean-tree check.
- Remote refs are never deleted by the core (S5, irreversible).

### D14. CI failure creates an item, not a state
- On CI failure the task stays `awaiting_merge` with reason `ci_failed` (C0 G-15) and an item of kind
  `review` is raised; the owner's send-back uses `awaiting_merge → running` (C0 G-14) through C11's
  `task.sendBack`.

## Interfaces consumed

| From | Needs |
|---|---|
| C0 | State and reason registry (`finalizing`, `awaiting_merge`, `merge_conflict`, `archive_unconfirmed`, `verify_unclear`, `pr_closed`, G-15 `ci_failed`, G-16 `remote_diverged`), G-14 transitions (`awaiting_merge → running`, `finalizing → awaiting_review \| failed \| verifying`, `awaiting_review → verifying`), typed errors, PR observation key with `ciState` |
| C1 | `commit()`, leases, outbox classes and send gate with extensible preconditions (`lockEpoch`), probes, timers, change stream |
| C3 | `redact()`, exact-value scanner for a task's injected credentials |
| C7 | `sandboxRun(profileKind: "verify-prepare" \| "verify-check", dir, argv, env, timeoutMs)`; escalation probe binary |
| C9 | Trust-configuration path matcher |
| C10 | `raiseItem` kinds `review`, `merge`, `unknown_outcome`, `blocked`; notification predicates `ci_green` |
| C11 | Candidate and quiescence, base `tasks.md` digest and base commit, intake of `verification.result` and finalize reports (C11 decides fix rounds and applies task transitions), lane stop, `removeWorktree(taskId, authorization)`, dispatch-time digests of main checkout and siblings, `task.accept` and `task.sendBack` command routing |

Provided: `verify.start(candidate)`, the checklist projection, `task.accept` finalize pipeline,
`pr.observe`, the default-check detection and confirmation commands, `ci.log(taskId)` (redacted,
bounded).

## Risks / Trade-offs

- [Too many `needs owner review` items] → owner load falls only as task authoring improves (R-A6); the
  report prints the share per change.
- [`openspec archive` merge bugs] → content probe and unknown outcome with no cleanup.
- [Strict probes create unknowns after a rare crash] → each unknown carries the evidence to decide;
  accepted trade-off of Q8.
- [Default checks run the candidate's own scripts] → `check_definition_changed` flag; CI on the PR
  remains the second gate (ADR 0003 §2.7).
- [Verification cost per attempt] → one checkout and `prepare` per candidate; no parallelism cap in v1.
- [Merge detection polling] → bounded interval plus owner refresh; an idempotent `gh` read.

## Open Questions

1. Resolved: C0 registers `awaiting_merge → running`, `finalizing → awaiting_review | failed`,
   `awaiting_review → verifying` (G-14), `blocked.remote_diverged` (G-16) and
   `awaiting_merge.ci_failed` (G-15).
2. Resolved: C3, C9 and C10 are listed as dependencies (proposal, overview §11.2).
3. Resolved: C0's PR observation key includes `ciState`.
4. Whether an owner-approved run of an external check (the V §9 Q2 path) is wanted in Slice 1. This
   change defers it; 95 of 134 historical changes name a human step, which the checklist covers today.
5. Pull request draft or ready: default ready so CI runs; per-repo override in the template (C9/C14).
