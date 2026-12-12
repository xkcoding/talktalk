# Design: slice1-closed-loop-e2e (C16)

## Context

C16 composes what C0 to C15 build and proves the loop (see `proposal.md`). It adds no product behaviour. Constraints: ADR 0003 §2.4 (a few golden journeys on the real compiled core with a temp HOME, fake agents, unmocked calls fail; determinism through injected Clock, Scheduler, Random and IdGen; isolation preload), overview §7.1 and §7.2 (the flows being proven), §8 (failure model), §10 (invariants), §11.2 (C16 owns `apps/core/src/modules.ts` and `e2e/slice1/**`; hot spot: `modules.ts` is edited by C16 and then by each slice's exit change).

## Goals / Non-Goals

Goals: one command that runs U1 and U2 end to end and says, with numbers against the baseline, whether the Slice 1 bar is met; evidence the owner can read without reading code.

Non-goals: new behaviour; eval sets (step 07); packaging; performance; U3 to U5.

## Interfaces consumed (assumptions on other lanes)

| From | Needed | Why |
|---|---|---|
| C1 `core-store-outbox` | `Clock`, `Scheduler`, `Random`, `IdGen` ports; a `Failpoints` port with a no-op production implementation | Controllable time; kill the core at named points (D4) |
| C2 / C8 | Fake stdio agent binary and NDJSON replay harness; Codex adapter | Fake Codex scenarios; C16 adds scenario scripts and, if the C2 fake cannot write files into its cwd, a thin scenario runner in `e2e/slice1/fake-codex/` |
| C3 `credentials-keychain` | In-memory credential port, injection API | Canary journey |
| C5 / C6 | Owner socket server; `main.ts` dispatch and settings; `core_kickstart` | Compiled core boots; the harness plays launchd by restarting the process |
| C7 | Lane host, real lane profile generator, escalation probe | Journeys run the fake agent inside the real profile |
| C10, C15 | Notification candidates, core-side suppression from `presence`, and the `NotificationPoster` port (recording implementation in tests; the notifier helper in the manual check) | Counts |
| C11, C12, C13 | Dispatch, verify and finalize, approvals; named failpoints at: outbox `in_flight` mark of a `once` effect, lane-host before forward, after archive commit, after push before PR create, mid-verification | Crash journeys |
| C14 / C4 | The built shell and its channel contract | UI-driven journeys; the shim replaces the Rust host |

Each owning change exposes its failpoints and ports itself; C16 never edits another change's paths. A missing failpoint makes the journey fail with a message naming the owner change.

## Decisions

### D1. Compiled core, e2e flavour, separate entry

`e2e/slice1/core-entry.ts` calls `buildModules(ports)` from `modules.ts` with fakes (in-memory credential port, controllable clock, failpoint table, e2e control socket, fake forge path, fake Codex path) and is compiled with `bun build --compile` to its own binary. The production entry (C6's `main.ts`) calls the same `buildModules` with real ports. A build check greps the production binary for the control-socket name and failpoint names (INV-SLICE1-004). Alternative: an environment flag in the production binary. Rejected: a test backdoor in the shipped core is exactly the kind of owner-channel hole OD3 closes.
- Source: ADR 0003 §2.4 ("real compiled core"), overview §2.1 (`main.ts` one binary), §2.6.2.

### D2. Real lane sandbox, fake agent

The fake Codex runs under the real generated lane profile with `sandbox-exec` so the sandbox, journals, `tt.sock` and fencing are exercised. This needs `sandbox-exec` on the CI runner (S4 confirms). The escalation probe (C7) runs once inside the same profile in journey U2. If CI cannot run `sandbox-exec`, the journeys run in a `--no-os-sandbox` mode marked in the report as "sandbox not enforced"; the exit rule then requires one local run with enforcement before sign-off.
- Alternative: skip the sandbox in e2e. Rejected: INV-SEC-001 and lane survival (INV-DISPATCH-007) are properties of the real process tree.

### D3. Shell in the loop through a shim, not Tauri

Playwright WebKit loads the Vite production build with a `window.__TAURI_INTERNALS__` shim (the same shape as the `mockIPC` fake of C4) that forwards `invoke` and channel traffic to a small Bun process, which speaks the C0 frames to the compiled core's real owner socket and logs both directions. Fidelity gap: the Rust host and real IPC are not exercised. C4 tests the host against shared golden transcripts; the shim implements the same transcripts' contract and a conformance test replays them through both; the step 09 smoke covers the packaged app (spec exit rule, manual check 2). Tauri's macOS WebDriver route needs a debug-only embedded plugin in the app (Tauri docs "Tests: WebDriver", read 2026-12-10), deferred.

### D4. Failpoints for crashes, not timing races

Killing the core by watching state and sending SIGKILL races the next statement. Each crash point is a named failpoint armed through the control socket; hitting it makes the process `abort()` (core or lane host). Production code calls `failpoints.hit(name)` on a no-op port. Alternative: external kill after polling. Rejected: nondeterministic, and ADR 0003 bans polling loops in tests.

### D5. Metrics from logs, not from pixels

The harness records three append-only logs: owner-channel frames (command and result, both directions, from the shim), the core's audit table (read from the temp database after the run), and call logs of the fake Codex (every request sent, every response received with ids), fake forge and recording notifier. Metrics are pure functions over these logs, so they are testable on recorded logs (unit tests with hand-written logs for each metric) and unaffected by UI timing (INV-SLICE1-005).

Definitions used by the spec:
- Status interaction: an owner-channel command, or a UI click on a control, whose effect is not a decision or a requested action. The decision set is `task.dispatch`, `attention.answer`, `task.accept`, `task.sendBack`, `task.retry`, `task.resolveUnknown` (incl. `redispatch`), `task.discard`, `task.cancel`, open commands, settings and credential commands. Anything else counts.
- Decision point: an attention item created from an agent request or question, plus review and merge items.
- Events between request and card: count of core commits (audit seq values) strictly between the request's `agent.event` commit and the commit that creates its attention item; target 0 because one transaction writes both.
- Duplicate external effect: pushes to the bare remote beyond one for the branch (read from a `reference-transaction` hook log), PRs beyond one, agent responses beyond forwarded decisions.

### D6. Fixtures from the project's own shape, not Mowen or feature-test output

The fixture repo is a small TypeScript project with an OpenSpec change whose tasks mirror the baseline mix (commands, prose, `manual:`). Scenario scripts follow the Codex message order documented in the app-server docs (CX, read 2026-12-10). R8: nothing derives from outputs of feature tests; the opt-in real run checks the fake against the real CLI.

### D7. Real-Codex run harness

A separate entry (`e2e/slice1/real/`) outside the `bun test` isolation preload (the Codex login lives in the real home and the run needs the network). It builds a throwaway repo in a temp directory, starts the real CLI in a real lane profile that grants the agent its own `~/.codex` (OD7), drives the five scenarios through the C8 adapter, and writes a redacted JSON report. The harness never opens `~/.codex`: `talktalk/no-foreign-data-paths` (lint) covers `e2e/`, and the harness passes the real HOME only in the Codex process environment. Variance: the model may not trigger a scripted request; such scenarios report `not_exercised` and fail the run; retries are manual and recorded.

### D8. Three consecutive green runs

A deterministic harness should not flake; three consecutive passes on the CI runner is the exit rule (no retries). `--rerun-each 10` from ADR 0003 applies to unit tests of the metrics code, not to compiled-core journeys, which are too heavy.

### D9. Evidence layout

```
e2e/slice1/out/                 (gitignored)
  summary.md                    per-journey table printed at the end
  metrics.json / metrics.md     metric id, baseline field, target, measured, pass
  report/index.html + traces    Playwright report
  frames/<journey>/NN-<name>-{light,dark}.png
  audit/<journey>.md            seq | entity | from -> to | decider
  real-codex-<version>.json     only after the opt-in run
```

`bun run e2e:slice1:demo` starts the same compiled core and fixtures and opens the shell headed, so the owner can click through before the step 06 demo.

## Risks / Trade-offs

- [Journeys are slow and heavy] -> one compiled core per journey file, shared fixtures, parallel by file; the three-run rule runs only in CI.
- [Cross-lane failpoint names drift] -> names live in one table in `e2e/slice1/failpoints.ts`; each owner change must expose them or its own tests fail the journey with a naming message.
- [Fake and real Codex diverge] -> real run compares normalized sequences (spec scenario "Fake conformance").
- [The owner's baseline is a 60-day sample of one user] -> targets are structural (0 and 100%), not rates fitted to the sample; the one rate (fix success) is left to the owner (Q1).
- [Sandbox unavailable in CI] -> D2 mode and exit-rule condition.

## Open Questions (deferrable)

- Where the Slice 2 exit change appends to `modules.ts` is that change's decision.
- Whether the demo mode should also offer a scripted slow-motion pace is a convenience, not specified.

## Notification activation acceptance

C15 owns helper activation. C16 task 8.1 composes that signal with shell navigation and verifies
that a recognized notification activation shows the needs-you queue with the oldest open item
selected, or its empty state, without issuing answer/resolution commands. This acceptance moved
from C10 because C10 has neither native activation nor the assembled router.
