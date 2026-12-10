# Proposal: slice1-closed-loop-e2e (C16)

Stage: 05 (acceptance criteria). Slice 1, batch 1.5 (last of the slice). Capability: `slice1-acceptance`.

## Why

Slice 1 is done when U1 and U2 work as one closed loop, not when its changes each pass their own tests. The owner's goal is concrete: dispatch a change and not poll, get each mid-task decision once and have the answer reach the right lane, and see rework caught and fixed without relaying it. This change turns that goal into golden journeys, a metrics table measured against the 60-day baseline, and the evidence the owner looks at to sign Slice 1 off. It also registers the core modules so the compiled core boots as one product. Writing the bar before the build is the point of step 05 (hard rule H1).

## Vision sections served

U1 (dispatch, supervise, verify, accept, merge, clean up, without polling), U2 (each question reaches the owner once, in context; the answer flows back to the right lane), P1, P2, P3, P5, P8, D-002, D-004, D-007 (gates and evidence, not time), H1 and H2 of `docs/process/stages.md`.

## Current workflow and baseline

The numbers below come from `scripts/baseline/out/baseline.json` (window 2026-10-10 to 2026-12-09, 100 lanes, 98 Codex) and are the "before" of every metric in the spec:

| Pain | Field | Baseline |
|---|---|---|
| Owner progress asks | `statusPolls.ownerFreeTextProgressAsks` | 55 |
| Scheduled status checks the coordinator ran (counted as owner attention, owner 2026-12-10) | `statusPolls.scheduledStatusCommands` | 637 (all status checks per lane 6.92) |
| Decisions relayed by hand | `relays.decisionRelays` | 42 (27 answered lane questions, 15 coordinator notes) |
| Single-use grants / repeat asks | `authorizations.grants`, `repeatedQuestions.repeatAsks*` | 11 of 11 one-shot; 25 repeat asks across lanes, 7 within a lane |
| Lanes returned for rework | `rework.allAgents` | 52 of 100 at least once, 16 three times or more; 137 verification-failure returns |
| Done by independent check | `verification.independentShare` | 0.87 (13 lanes self-report only) |
| Merge approvals and cleanup asks | `cleanup.*` | 38 merge-approval messages, 19 cleanup asks; worktrees created 119 vs removed 115 |
| Events before a blocked lane reaches the owner | `eventsToNotice` | median 2, p90 6, max 9 coordinator events |
| Credential-bearing items | `credentials.credentialItemsTotal` | 13 |

## What Changes

- `apps/core/src/modules.ts`: module registration and boot order for every Slice 1 module, with fail-closed checks.
- `e2e/slice1/**`: the journey harness (compiled core in an e2e flavour, fake Codex, fake forge, local git remote, temp HOME), six golden journeys, an opt-in real-Codex contract run, the metrics computation and the evidence outputs.
- The Slice 1 exit rule (what must be green and what the owner signs).

Journeys: U1 happy path with an automatically fixed defect; U1 rework limit (two fix rounds, then failed, then owner retry as a new generation); U1 tamper and agent self-report (done is never an agent's word); U2 approvals (once, right lane, two lanes with the same JSON-RPC id, task grant, tier 3, cleared request, question, journal replay); crash and restart (core killed with an approval pending, during verification, between archive and push); unknown outcome (answer in flight when the lane host dies, archive unconfirmed, unclear external check).

## Capabilities

### New Capabilities
- `slice1-acceptance`: the Slice 1 exit bar as executable journeys, metrics versus baseline, evidence outputs and the exit rule.

### Modified Capabilities
None.

## Scope and non-goals

In scope: the harness, journeys, metrics, evidence, `modules.ts`.

Non-goals: new product behaviour (a defect found by a journey is reported to the owning change and fixed there, never patched here); U3 to U5 journeys (their slices own theirs); eval sets and graders for steps 07 to 08 (this change fixes the bar they must meet and the metric definitions they reuse); performance benchmarks; packaging and LaunchAgent behaviour beyond what C6 tests (the harness restarts the core itself); closed-shell notification verification beyond what C15 and spike S5 prove (a manual check is listed).

## Guardrails and human review points

- The owner signs the metrics table and the exit rule at step 05 (this is the bar). At step 06 the owner watches the demo; at step 09 the owner runs the smoke on the packaged app.
- A journey may never be edited to make it pass; changing a target requires an owner-signed change to this spec (H1).
- The real-Codex run is opt-in and owner-triggered because it uses the owner's Codex login and quota.

## Success criteria

Slice 1 exits when: every journey is green on the macOS CI runner on three consecutive runs; `metrics.json` shows every target met; one real-Codex contract run on the pinned CLI version has passed; the manual checks in the spec are recorded; the owner signs in `docs/process/stages.md`. Evidence the owner sees is listed in the spec requirement "Evidence outputs".

## Security considerations

Journeys run under the isolation preload (temp HOME, no real agents, no real Keychain, loopback only). The compiled e2e core is a separate build flavour; a test proves the production binary has no control socket, no failpoints and no fake ports. A canary credential is injected in the journeys and every file, database, journal, log and the shell's storage is scanned for it. The real-Codex run never opens `~/.codex` from harness code (AGENTS N1); only the Codex process does, inside the lane profile.

## Risks and dependencies

- Depends on C6, C8, C12, C13, C14, C15 (and transitively C0 to C5, C7, C9, C10, C11). If any of them changes a port the harness uses, the journey fails and is fixed in that change.
- R1: the harness needs named failpoints in other changes' code (design.md D4) and a controllable clock in the kernel port; assumptions listed under "Interfaces consumed".
- R2: Playwright WebKit cannot run Tauri IPC; the shell in journeys talks to the compiled core through a shim that replaces the Rust host, so the Rust host and real IPC are not in the loop (C4 tests them against transcripts; step 09 smoke covers the packaged app). Stated gap.
- R3: `sandbox-exec` must work on the CI macOS runner for journeys to exercise real lane profiles; spike S4 confirms. If it does not, journeys run with real profiles on the owner's machine only and CI runs the same journeys with the profile generation tested but not applied, which weakens INV-SEC-001 in CI.
- R4: the fake Codex can drift from the real protocol; the opt-in contract run compares them.
- R5: no fix-success target can be derived from the baseline (it records rework, not how many rounds a fix took); see open question Q1.

## Open questions for the owner

- Q1: Fix-success bar on the frozen eval set (steps 07 to 08): of lanes whose first verification fails for a code reason, what share must pass within two fix rounds? The baseline cannot say (52 of 100 lanes returned; how many were fixed in two rounds was not recorded). Recommended: step 07 first measures the historical distribution, then the owner signs a number before step 08. This spec locks only the structural bar (0 owner status interactions, 100% independent verification, 0 duplicate or wrong-lane decisions).
- Q2: Confirm the three-consecutive-green rule and that the real-Codex run is required once per pinned CLI version before Slice 1 sign-off.
- Q3: Journey count: six journeys with variants is more than "a few" (ADR 0003 §2.4). Accept, or merge U1 tamper into the happy path?
- Q4: Confirm that a defect found here is fixed in the owning change even after that change merged, via a follow-up change reviewed by the lead.
