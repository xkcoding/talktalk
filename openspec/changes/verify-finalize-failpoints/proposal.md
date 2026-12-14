# Proposal: verify-finalize-failpoints (C12 follow-up)

**Stage:** 06 (build). Slice 1. Follow-up to C12 `u1-verify-finalize` (merged as PR #37, not yet
archived), opened by owner decision of 2026-12-14: C16 `slice1-closed-loop-e2e` may not edit other
changes' paths, so every interface it is missing is delivered by a small change in the owning module.

Serves `docs/product/vision.md`: U1 (a change verified against its tasks, finalized and cleaned up
without the user polling; the crash, unknown-outcome and live journeys are how Slice 1 proves this),
P2 (evidence over claims: the live entry proves the evidence is bound to the verified candidate),
P5 (honest durability: crash points prove that recovery never repeats an unconfirmed external step
and that an inconclusive probe becomes an unknown outcome), P8 (quality by mechanism: deterministic
named crash points instead of timing races).

## Why

C16's journeys stop at prerequisite checks that name C12 (C16 lane, `e2e/slice1/journeys/prerequisites.ts`
and `e2e/slice1/real/run.ts`). C16 design D4 kills the core at named points through an injected port
that is a no-op in production; C16 design line "Each owning change exposes its failpoints and ports
itself" puts these hooks in C12's code. Today C12 has:

- no hook between the start and the end of a check child process: `apps/core/src/verify/sandbox.ts`
  spawns the child at about line 178 and only reports `onExit` (`apps/core/src/verify/runner.ts`
  `SandboxInput`);
- a `CrashPoint` callback on `finalizeSequence` (`apps/core/src/verify/finalize.ts` lines 87 and 157)
  that only tests pass; the production driver calls `finalizeSequence` without it
  (`apps/core/src/verify/lifecycle.ts` about line 130);
- no way to make the recovery archive probe inconclusive (`apps/core/src/verify/final-port.ts`
  about line 82 always calls `probeArchive`);
- no supervised real-lane entry: `RUN-PLAN.md` of C12 names `apps/core/src/verify/cli/real-lane.ts`,
  which does not exist, and its live run was handed to C16 task 6.1.

Impact: C16 tasks 4.2 (crash and restart), 4.3 (unknown outcome) and 6.1 (real-Codex contract run)
cannot pass, so Slice 1 cannot exit.

## Current workflow and evidence

- C16 lane commit `3531700e` ("fail blocked journeys with their owning changes") reports the four C12
  gaps; the gap list is the input of this change.
- C12's own crash matrix (`apps/core/src/verify/finalize-crash.test.ts`) already injects crashes before
  and after every finalize step in-process by passing a throwing `CrashPoint`; the compiled e2e core
  cannot, because the production driver drops the callback.
- C12 `RUN-PLAN.md` section "Entry conditions": "The entry is absent at this revision."

## What Changes

- A verify-owned typed hook object (no shared port; lead decision 2026-12-14) with three test-only hooks: check child started, finalize step boundary
  (the existing `CrashPoint`), archive probe inconclusive. The default is a no-op; production passes
  nothing and behaves exactly as today.
- The verify sandbox reports when the check child has started (`onStart`, next to `onExit`); the
  runner calls the check-started hook there for check-phase commands only.
- The finalize driver passes its configured `CrashPoint` to `finalizeSequence`.
- The archive step of the finalize probe returns "not confirmed" while the inconclusive hook says so.
- `apps/core/src/verify/cli/real-lane.ts`: the opt-in supervised entry with the `--check` and `--run`
  interface of C12 `RUN-PLAN.md`, its refusal gates, and pure checkers for the three observations
  (candidate binding, zero agent-bound sends after cancellation, same agent across a core restart with
  exactly-once journal replay). It refuses to run until the production core composition is wired.

## Capabilities

### New Capabilities
- None.

### Modified Capabilities
- `verification` (introduced by C12 `u1-verify-finalize`, not yet archived): adds test-only fault
  hooks with a no-op production default, and the supervised real-lane entry.

## Scope and explicit non-goals

In scope: only the four interfaces above, in `apps/core/src/verify/**`.

Non-goals:
- **External checks.** An owner-approved run of a `sideEffects: external` check and its
  `outcome_unknown(verify_unclear)` result are not in Slice 1 (owner decision 2026-12-14). This change
  adds no producer for `unclear`; C16's "Unclear external check" scenario is C16's to drop.
- The C1 once-effect failpoint, the C7 lane-host failpoints, C6 port injection and C14 shell wiring
  (sibling follow-ups).
- Wiring modules into the production core (`apps/core/src/modules.ts`, C16 task 1.1) and the
  e2e-flavour mapping from C16 failpoint names to these hooks (`e2e/slice1/**`, C16).
- Running the live supervised run. That is C16 task 6.1, run by the lead.
- Any change to verification, finalize or recovery semantics. Killing an orphaned check child after a
  core crash (see design risks).

## Guardrails and human review points

- Hooks are injected only by the e2e flavour; production code contains no failpoint names
  (C16 INV-SLICE1-004).
- The real-lane entry runs only when the lead invokes it outside CI with `TT_REAL_AGENTS=1` and the
  reviewed pins; it never runs under `bun test` or `bun run check`. Its live use stays governed by C12
  `RUN-PLAN.md` (lead review of plan, pins and wiring before execution).
- The lead reviews the supervisor's SHA-256 and import manifest before the live run.

## Success criteria

- C16 prerequisite checks no longer report `verify.mid_run`, `final.after_archive`, `final.after_push`
  or the missing real-lane entry for C12 (the `archive.inconclusive` detector in C16 needs the update
  noted in design).
- Each hook has a test that fails without the change and passes with it.
- With no hooks injected, every existing C12 test passes unchanged.
- `bun apps/core/src/verify/cli/real-lane.ts --check ...` refuses with a named reason in CI, with
  missing pins, a dirty tree, a reused run ID, or absent wiring.

## Security considerations

- Fault hooks can abort the process or hide a confirmation; therefore they must never be reachable in
  the production binary. Default no-ops plus a source scan for failpoint names enforce this.
- The real-lane entry starts a real agent with the owner's Codex login. It never reads `~/.codex` or
  credential files (AGENTS N1, N2); only the Codex process does inside the C7 lane profile. It signals
  only its own verified core child by PID, never a process group. It keeps only IDs, digests and
  verdicts in its report.
- No publication: the entry never accepts, archives, pushes, opens a pull request or merges.

## Risks and dependencies

- Depends on C16 task 1.1 (`buildModules` with real ports) and the C6 serve follow-up for the live
  run; the entry fails closed until then, so this change can merge first.
- Archive order: archive after `u1-verify-finalize`, whose delta creates the `verification` spec.
- The real Codex model may not reach the scripted barrier; the entry reports that phase as failed, not
  passed (RUN-PLAN abort rules).
