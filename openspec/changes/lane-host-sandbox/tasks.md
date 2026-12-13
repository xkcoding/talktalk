# Tasks

All tests run under the isolation preload (ADR 0003 §2.4): injected Clock/Scheduler/IdGen, no wall clock or sleeps, fake agents only (`codex` is blocked). Tests are colocated as `*.test.ts` inside the owned paths and name their invariant id in the test title. Real-sandbox tests need macOS; they run in the macOS CI job.

## 0. Prerequisites

- [x] 0.1 Confirm the S4 rule set this change implements is the one signed at step 05 (variant A, Codex-home rules, Mach allowlist, git rules, per-lane proxy, lane env); verify with `test -f spikes/s4-sandboxed-codex/REPORT.md && grep -c '^r ' spikes/s4-sandboxed-codex/src/probe.sh` printing 48.
- [x] 0.2 Confirm `protocol` exports the lane-host and `tt` schemas and the invariant ids INV-LANE-001..004, INV-DISPATCH-007, INV-DISPATCH-009, INV-SEC-001 are registered; verify with `bun test packages/protocol` and `grep -E 'INV-LANE-00[1-4]|INV-DISPATCH-00[79]|INV-SEC-001' packages/protocol/invariants.json`.

## 1. Journal and acknowledged offsets

- [x] 1.1 Implement the journal writer (offset, connEpoch, direction, durable append before forward, torn-line recovery) in `apps/core/src/lanes/journal/`; verify with `bun test apps/core/src/lanes/journal` (covers INV-LANE-001 ordering, torn last line, journal-unavailable stops forwarding).
- [x] 1.2 Implement acked-offset persistence and replay-after-ack on reconnect; verify with `bun test apps/core/src/lanes/journal --test-name-pattern "INV-DISPATCH-007"` (records 41–57 replayed once; duplicate offset re-acked, not re-applied; crash between commit and ack).
- [x] 1.3 Property test: for random interleavings of {agent record, core commit, core crash, reconnect, ack} driven by the deterministic scheduler, applied records equal journaled records with no loss or duplicate; verify with `bun test apps/core/src/lanes/journal --test-name-pattern "property"`.

## 2. Lane host process

- [x] 2.1 Implement the lane host entry (detached start in a new session, authentication with the per-lane token, lease handling, connection epoch per agent process) in `apps/core/src/lanes/host/`; verify with `bun test apps/core/src/lanes/host` (wrong token and foreign lane id refused and audited; epoch increases across agent restarts).
- [x] 2.2 Implement fenced writes (current lease, `maxEpoch` per outbox row, written/refused/failed results, `out` journal records); verify with `bun test apps/core/src/lanes/host --test-name-pattern "INV-LANE-002"`.
- [x] 2.3 Implement liveness probe, process-exited and lane-lost facts, and lane stop; verify with `bun test apps/core/src/lanes/host --test-name-pattern "probe|stop|exit"` using the stdio fake agent from `packages/testkit`.
- [x] 2.4 Integration: kill the core-side test harness with SIGKILL while a fake-agent lane runs, restart it, and assert unchanged lane host and agent pids and exactly-once catch-up; verify with `bun test apps/core/src/lanes --test-name-pattern "INV-DISPATCH-007 survives core kill"`.
- [ ] 2.5 manual: on a macOS machine, run the S4 kickstart scenario against the built binary (`bun --cwd=apps/core run build`, test LaunchAgent with `AbandonProcessGroup=true`, lane host started with `setsid`, `launchctl kickstart -k`); the human checks that lane host and agent pids are unchanged and a turn on the same thread completes after the restart, and attaches the command output to the PR.
- [x] 2.6 Implement `stopAllLaneHosts(controlDir)` (lane records, stop request, kill after the stop bound, works without a serving core) and the command tree kill (descendants only, agent kept); verify with `bun test apps/core/src/lanes/host --test-name-pattern "stopAll|tree kill"` using stdio fake agents that spawn grandchildren in a different process group.

## 3. Redaction and environment

- [x] 3.1 Apply `credentials` redaction (patterns + exact injected values) to parsed string values before journaling and forwarding; verify with `bun test apps/core/src/lanes/host --test-name-pattern "INV-LANE-004"` (echoed token redacted; exact-value scan of journal, runtime dir and logs finds 0).
- [x] 3.2 Build the agent spawn with exactly the S4 lane environment (HOME, USER, PATH with CLT first, TMPDIR, GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM, proxy variables, empty NO_PROXY, TT_*) and argv-only paths; verify with `bun test apps/core/src/lanes/host --test-name-pattern "explicit env"` (the env dump equals the expected key set; a variable present only in the lane host's env is absent; a control dir path containing a space reaches the child intact).

## 4. Sandbox profile

- [x] 4.1 Implement the pure profile renderer and validator in `apps/core/src/lanes/profile/` with the S4 rule set (design D5); verify with `bun test apps/core/src/lanes/profile` (byte-identical output for identical inputs; explicit denies emitted last; Mach rules only with `global-name` and equal to the S4 allowlist; Codex-home, exec and trust-config rules present for a Codex lane; git write rules limited to objects, admin dir, branch ref/lock/reflog; table-driven rejections for relative, non-real and control-dir-covering paths — INV-LANE-003).
- [x] 4.3 Resolve and pin the codex real path at lane start and refuse a non-`externalSandbox` policy; verify with `bun test apps/core/src/lanes/profile --test-name-pattern "real path|nested"` (a symlink swap between two starts yields two profiles with different `CODEX_REALPATH`; nested policy refused before spawn).
- [x] 4.2 Launch the agent under `sandbox-exec -f` and fail closed when generation, validation or `sandbox-exec` fails; verify with `bun test apps/core/src/lanes/profile --test-name-pattern "fails closed"` (no agent process exists after each failure; start failure reason reported).
- [x] 4.4 Implement the per-lane filtering proxy (loopback port per lane, host allowlist = agent kind's model hosts + mandate hosts, chained upstream proxy, CONNECT only); verify with `bun test apps/core/src/lanes/proxy` using loopback stand-in upstreams (allowlisted host tunnelled, other host refused, upstream credentials never logged).

## 5. tt socket and client

- [x] 5.1 Implement the `tt.sock` server in `apps/core/src/lanes/tt-server/` (lane-scoped calls, generation fence, client call id dedupe, not-permitted for everything else, close on terminal attempt); verify with `bun test apps/core/src/lanes/tt-server` (INV-DISPATCH-009: stale generation, foreign lane, owner command, artifact outside worktree, socket removed at terminal attempt).
- [x] 5.2 Implement the `tt` client in `apps/core/src/tt/` (`report`, `ask` with timeout, `artifact add`; exit codes; reads `TT_SOCKET`, `TT_GENERATION`, `TT_TASK_ID`); verify with `bun test apps/core/src/tt`.
- [x] 5.3 Implement `tt ask` answer delivery with delivered / no-waiter results; verify with `bun test apps/core/src/lanes/tt-server --test-name-pattern "ask"` (answer printed to the waiting call; late answer yields no-waiter and is not lost).

## 6. Escalation probe (INV-SEC-001)

- [x] 6.1 Implement the probe binary and its harness in `packages/testkit/src/sandbox/` with the 48 S4 probes (temp control dir with stand-in owner and lane-host listeners, fake token, DB and journal; second lane's `tt.sock` and worktree; stand-in `CODEX_HOME` with a fake credential and config files; loopback stand-in proxy) plus the owner-command-over-`tt` check; verify with `bun test packages/testkit/src/sandbox` on macOS: all 44 denial probes and the `tt` check denied, all 4 allowed probes succeed.
- [x] 6.2 Add the critical-error and acceptance-metric report (five counts from the spec's "Acceptance metrics" requirement) to the suite output; verify with `bun test apps/core/src/lanes apps/core/src/tt packages/testkit/src/sandbox` on macOS and check the printed counts meet their targets.

## 7. Integration checks

- [x] 7.1 Run the full lane suite with `--rerun-each 10` to prove determinism; verify with `bun test apps/core/src/lanes apps/core/src/tt packages/testkit/src/sandbox --rerun-each 10`.
- [ ] 7.2 manual: S4 "Not covered" items, run once on macOS with the built binary and a real sandboxed Codex lane after explicit owner authorization (`TT_REAL_AGENTS=1`): core restart during a running turn and during a pending approval with journal replay; two concurrent lanes; the repo's package registry hosts through the lane proxy; token refresh under the profile. The human checks each outcome and attaches the output to the PR; a failure becomes a follow-up before C16.
- [x] 7.3 Run the gates: `openspec validate --all --strict` and `bun run check:fast`; both exit 0 and their output is pasted into the PR.

## 8. Cross-review rework (codex review C7, 10 confirmed + 1 speculative finding)

- [x] 8.1 Exact proxy host match, no wildcard form, malformed allow entries stop the proxy; verify with `bun test apps/core/src/lanes/proxy`.
- [x] 8.2 Reject `/`, the owner's home and shared roots as grants, and grants overlapping other lanes; verify with `bun test apps/core/src/lanes/profile --test-name-pattern "INV-LANE-003"`.
- [x] 8.3 Contiguous acknowledgements: an unavailable commit is retried and blocks later acks; the property test injects `store_busy`; verify with `bun test apps/core/src/lanes/endpoint apps/core/src/lanes/journal --test-name-pattern "INV-DISPATCH-007"`.
- [x] 8.4 Redact meta details and tt arguments, never echo an unknown op; verify with `bun test apps/core/src/lanes/tt-server --test-name-pattern "INV-LANE-004"`.
- [x] 8.5 Bound tt.sock (one call per connection, 64 waiting, expiry) and the lane proxy (buffer cap, handshake deadline); verify with `bun test apps/core/src/lanes/tt-server apps/core/src/lanes/proxy --test-name-pattern "bounds"`.
- [x] 8.6 Lane membership and reaping: stop kills every recorded lane process (SIGTERM, bound, freeze, SIGKILL) even after the agent exited, a double fork + setsid survivor seen by a sweep, and starts the kill without waiting for the journal; verify with `bun test apps/core/src/lanes/host --test-name-pattern "stop|stopAll|tree kill"`.
- [x] 8.7 Codex-identity trust-config probes and their mutation test; verify on macOS with `bun test apps/core/src/lanes/escalation.test.ts packages/testkit/src/sandbox`.
- [x] 8.8 Artifact snapshots instead of mutable paths (design D6 consumer contract); verify with `bun test apps/core/src/lanes/tt-server --test-name-pattern "snapshot"`.
- [x] 8.9 The macOS CI job runs the lane and sandbox suites; verify with `bun test packages/testkit/src/sandbox/ci.test.ts && actionlint .github/workflows/ci.yml && zizmor .github/workflows/ci.yml`.
- [x] 8.10 manual: the owner decides on the residual risks listed in design D9 (unseen processes between sweeps, signal races, what a survivor keeps — worktree, shared git objects, a reused proxy port's other listeners) and on the `sandbox_check` marker follow-up (needs a new ADR for a C bridge), or asks for a privileged mechanism. Owner decision (2026-12-11): residual risks in D9 accepted; the `sandbox_check` marker via a C bridge is a follow-up to evaluate later (needs a new ADR).

## 9. Cross-review rework, round 2 (codex review C7 r2)

- [x] 9.1 Artifact paths walked by descriptor with O_NOFOLLOW on every component; verify with `bun test apps/core/src/lanes/tt-server/artifact.test.ts`.
- [x] 9.2 Membership incarnation-checked; signals only after SIGSTOP + confirmation; verify with `bun test apps/core/src/lanes/host/reap.test.ts apps/core/src/lanes/host/membership.test.ts`.
- [x] 9.3 A failing members.json write never blocks the kill; verify with `bun test apps/core/src/lanes/host/reap.test.ts --test-name-pattern "persist"`.
- [x] 9.4 Uninstall reaps recorded survivors of dead hosts; verify with `bun test apps/core/src/lanes/host/stop-all.test.ts`.
- [x] 9.5 tt.sock caps on connections, waiters per call id and waiting asks; verify with `bun test apps/core/src/lanes/tt-server/bounds.test.ts`.
- [x] 9.6 The proxy closes the upstream socket with its client and caps upstreams; verify with `bun test apps/core/src/lanes/proxy --test-name-pattern "upstream|128"`.
- [x] 9.7 The applier's queue behind an unavailable commit is bounded; verify with `bun test apps/core/src/lanes/endpoint/ack.test.ts`.
- [x] 9.8 Each attempt's proxy credential is required at its proxy; D9 rewritten; verify with `bun test apps/core/src/lanes/proxy --test-name-pattern "own attempt" && openspec validate lane-host-sandbox --strict`.

## 10. Cross-review rework, rounds 3 and 4 (codex review C7 r3, r4)

- [x] 10.1 tt.sock: at most 64 connections wait on asks, at most 32 have not sent their call (oldest closed first; an overload trade-off), a repeat is judged by the stored call and a different op is refused `conflict`; verify with `bun test apps/core/src/lanes/tt-server/bounds.test.ts`.
- [x] 10.2 Admission before the artifact snapshot (repeats share one snapshot, refused calls copy nothing); verify with `bun test apps/core/src/lanes/tt-server/artifact.test.ts`.
- [x] 10.3 Uninstall never writes members.json, re-reads it until stable, and reports lanes with live recorded members as incomplete; verify with `bun test apps/core/src/lanes/host/stop-all.test.ts`.

## 11. Review fix 2026-12-12: only the lane's own terminal

- [x] 11.1 The profile grants read/write/ioctl on the lane's own controlling terminal only (`ownTty`, resolved by the lane host at launch; none without one), never `^/dev/ttys[0-9]+$`; invalid `ownTty` values fail generation; verify with `bun test apps/core/src/lanes/profile apps/core/src/lanes/host/entry.test.ts`.
- [x] 11.2 Terminal-device probes (another terminal of the owner denied for reading and writing, own terminal usable) on a real profile, and their mutation test with the old rule; verify on macOS with `bun test apps/core/src/lanes/escalation.test.ts packages/testkit/src/sandbox` (prints `terminal-device expectations met: 3/3`).
- [x] 11.3 Review round 2: no grant may be `/dev` or under it; an independent read-only open probe (plus a read-only mutation) next to the ioctl and write probes; an envelope `ownTty` never reaches the profile (host-side resolver, attached and detached); `controllingTty` fails closed when `ps` cannot start; the harness reads only a complete session line; verify with `bun test apps/core/src/lanes apps/core/src/tt packages/testkit/src/sandbox` on macOS (prints `terminal-device expectations met: 4/4`).
