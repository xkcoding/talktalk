# Tasks

All tests run under the isolation preload (ADR 0003 §2.4): injected Clock/Scheduler/IdGen, no wall clock or sleeps, fake agents only (`codex` is blocked). Tests are colocated as `*.test.ts` inside the owned paths and name their invariant id in the test title. Real-sandbox tests need macOS; they run in the macOS CI job.

## 0. Prerequisites

- [ ] 0.1 manual: the owner has read the S4 report and confirmed the lane profile rules (git common-dir writes, network filter or egress proxy, Codex sandbox variant) before apply starts; the report is expected at `spikes/s4-sandboxed-codex/REPORT.md`; verify with `test -f spikes/s4-sandboxed-codex/REPORT.md`.
- [ ] 0.2 Confirm `protocol` exports the lane-host and `tt` schemas and the invariant ids INV-LANE-001..004, INV-DISPATCH-007, INV-DISPATCH-009, INV-SEC-001 are registered; verify with `bun test packages/protocol` and `grep -E 'INV-LANE-00[1-4]|INV-DISPATCH-00[79]|INV-SEC-001' packages/protocol/invariants.json`.

## 1. Journal and acknowledged offsets

- [ ] 1.1 Implement the journal writer (offset, connEpoch, direction, durable append before forward, torn-line recovery) in `apps/core/src/lanes/journal/`; verify with `bun test apps/core/src/lanes/journal` (covers INV-LANE-001 ordering, torn last line, journal-unavailable stops forwarding).
- [ ] 1.2 Implement acked-offset persistence and replay-after-ack on reconnect; verify with `bun test apps/core/src/lanes/journal --test-name-pattern "INV-DISPATCH-007"` (records 41–57 replayed once; duplicate offset re-acked, not re-applied; crash between commit and ack).
- [ ] 1.3 Property test: for random interleavings of {agent record, core commit, core crash, reconnect, ack} driven by the deterministic scheduler, applied records equal journaled records with no loss or duplicate; verify with `bun test apps/core/src/lanes/journal --test-name-pattern "property"`.

## 2. Lane host process

- [ ] 2.1 Implement the lane host entry (detached start in a new session, authentication with the per-lane token, lease handling, connection epoch per agent process) in `apps/core/src/lanes/host/`; verify with `bun test apps/core/src/lanes/host` (wrong token and foreign lane id refused and audited; epoch increases across agent restarts).
- [ ] 2.2 Implement fenced writes (current lease, `maxEpoch` per outbox row, written/refused/failed results, `out` journal records); verify with `bun test apps/core/src/lanes/host --test-name-pattern "INV-LANE-002"`.
- [ ] 2.3 Implement liveness probe, process-exited and lane-lost facts, and lane stop; verify with `bun test apps/core/src/lanes/host --test-name-pattern "probe|stop|exit"` using the stdio fake agent from `packages/testkit`.
- [ ] 2.4 Integration: kill the core-side test harness with SIGKILL while a fake-agent lane runs, restart it, and assert unchanged lane host and agent pids and exactly-once catch-up; verify with `bun test apps/core/src/lanes --test-name-pattern "INV-DISPATCH-007 survives core kill"`.
- [ ] 2.5 manual: on a macOS machine, run the S4 kickstart scenario against the built binary (`bun --cwd=apps/core run build`, test LaunchAgent with `AbandonProcessGroup=true`, `launchctl kickstart -k`); the human checks that lane host and agent pids are unchanged and attaches the command output to the PR.

## 3. Redaction and environment

- [ ] 3.1 Apply `credentials` redaction (patterns + exact injected values) to parsed string values before journaling and forwarding; verify with `bun test apps/core/src/lanes/host --test-name-pattern "INV-LANE-004"` (echoed token redacted; exact-value scan of journal, runtime dir and logs finds 0).
- [ ] 3.2 Build the agent spawn with exactly the supplied environment; verify with `bun test apps/core/src/lanes/host --test-name-pattern "explicit env"` (a variable present only in the lane host's env is absent in the fake agent's env dump).

## 4. Sandbox profile

- [ ] 4.1 Implement the pure profile renderer and validator in `apps/core/src/lanes/profile/` with the S4 rule set; verify with `bun test apps/core/src/lanes/profile` (byte-identical output for identical inputs; control-dir deny emitted last; table-driven rejections for relative, non-canonical and control-dir-covering paths — INV-LANE-003).
- [ ] 4.2 Launch the agent under `sandbox-exec -f` and fail closed when generation, validation or `sandbox-exec` fails; verify with `bun test apps/core/src/lanes/profile --test-name-pattern "fails closed"` (no agent process exists after each failure; start failure reason reported).

## 5. tt socket and client

- [ ] 5.1 Implement the `tt.sock` server in `apps/core/src/lanes/tt-server/` (lane-scoped calls, generation fence, client call id dedupe, not-permitted for everything else, close on terminal attempt); verify with `bun test apps/core/src/lanes/tt-server` (INV-DISPATCH-009: stale generation, foreign lane, owner command, artifact outside worktree, socket removed at terminal attempt).
- [ ] 5.2 Implement the `tt` client in `apps/core/src/tt/` (`report`, `ask` with timeout, `artifact add`; exit codes; reads `TT_SOCKET`, `TT_GENERATION`, `TT_TASK_ID`); verify with `bun test apps/core/src/tt`.
- [ ] 5.3 Implement `tt ask` answer delivery with delivered / no-waiter results; verify with `bun test apps/core/src/lanes/tt-server --test-name-pattern "ask"` (answer printed to the waiting call; late answer yields no-waiter and is not lost).

## 6. Escalation probe (INV-SEC-001)

- [ ] 6.1 Implement the probe binary and its harness in `packages/testkit/src/sandbox/` (temp control dir with stand-in owner and lane-host listeners, fake token, DB and journal; second lane's `tt.sock` and worktree); verify with `bun test packages/testkit/src/sandbox` on macOS: all 11 escalation checks denied and both positive checks succeed.
- [ ] 6.2 Add the critical-error and acceptance-metric report (five counts from the spec's "Acceptance metrics" requirement) to the suite output; verify with `bun test apps/core/src/lanes apps/core/src/tt packages/testkit/src/sandbox` on macOS and check the printed counts meet their targets.

## 7. Integration checks

- [ ] 7.1 Run the full lane suite with `--rerun-each 10` to prove determinism; verify with `bun test apps/core/src/lanes apps/core/src/tt packages/testkit/src/sandbox --rerun-each 10`.
- [ ] 7.2 Run the gates: `openspec validate --all --strict` and `bun run check:fast`; both exit 0 and their output is pasted into the PR.
