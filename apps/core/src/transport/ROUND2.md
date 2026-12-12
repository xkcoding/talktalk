# Core transport round-two verification

Superseded by [round-three verification](ROUND3.md); results below are historical.

This report supersedes REVIEW.md's current-completion claim. Round-one results
remain historical evidence. No push, merge, PR, amend or rebase is part of this
work. Store/protocol source, governance and ratchet baselines remain unchanged.

| Finding                              | Disposition | Regression evidence                                                                                                                                                                                                     | Commit  |
| ------------------------------------ | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| N1: waiting ask blocks the lane      | FIXED       | Old ingress returned ingress_backpressure; awaiting the accepted read timed out. Native ask now permits three ordered journal acks, writeResult and exited. Calls are keyed by callId, bounded to 32, timed and fenced. | 9ed1c37 |
| N2: startup probe race               | FIXED       | Concurrent real client made 30/30 old startups fail. Challenge plus kernel UID/PID identifies only the self-connection; all 30 now pass.                                                                                | 9d5918d |
| N3: unauthenticated 16 MiB buffer    | FIXED       | Byte 65,537 left both endpoints open before the fix. Pre-hello limit is 64 KiB; successful hello switches limits at a line boundary, including coalesced hello/journal reads.                                           | 2b3b41d |
| N4: cap diagnosis and volatile audit | FIXED       | Expected connection_limit, got unauthorized; expected persisted rejection, got empty trail. Native refusals now append bounded, rate-limited audit batches; ring eviction cannot erase committed history.               | 0af76a4 |
| F9: oversized row closes connection  | FIXED       | Native error had fatal true instead of false. The failed subscription is removed; ping, existing and new subscriptions continue on the same socket.                                                                     | 7d9cafd |
| N5: production inspector override    | FIXED       | Override callback ran through production options. The public entry now fixes the native inspector; only the non-reexported internal factory accepts test adapters.                                                      | df919e1 |
| Missing behavioural tests            | FIXED       | Removed design-text grep; native slot release and terminal-observer tests detect disabled mechanisms. Real terminal cancellation closes the helper without another inbound frame.                                       | 70bfc6b |

Each fix commit quotes its observed pre-fix failure. Missing-coverage mutation
controls failed with `closed` instead of `welcome` for slot reuse, and `false`
instead of `true` for terminal observer registration removal. Both mutations
were restored before verification and are absent from the commits.

## Policy and evidence boundaries

- Ordinary lane observations stay ordered. tt hooks may wait independently for
  the owner; at most 32 remain unsettled. Ask timeoutMs is respected; absent a
  timeout, the limit is 24 hours. Timeout invalidates the call guard and emits a
  typed reply while retaining its slot until the hook settles, preventing growth
  of dangling work. C7 must check the supplied guard before durable work after an
  await. Late replies from expired/disconnected calls are suppressed.
- Unix streams have no port pair. The self-probe combines an unpredictable
  32-byte challenge with kernel UID/PID. Startup readers are bounded to 32 sockets
  and 32 bytes each and are closed when the five-second probe finishes.
- Rejection batches aggregate by fixed endpoint/code, not arbitrary client keys.
  The first refusal starts a write; subsequent batches run at most once per
  second. Only server timestamp, first connection ID, endpoint, code and count
  are retained. C6 stops endpoints and awaits rejections.flush() before store
  close, and exposes auditFailed. A crash can lose the current aggregation tail;
  committed audits survive. Refusal never grants authority after audit failure.
- PID reuse remains the previously authorized documented residual risk. No
  audit-token protection is claimed; S4 evidence was reviewed, not rerun. The
  remaining peer-contract test exercises changing kernel UID/PID behaviour.
- Native fixtures use actual Unix sockets and temporary SQLite under this
  checkout, synthetic tokens and injected clocks/domain handlers. Inspector
  overrides occur only through the internal test factory. These checks are not
  a C7/C16 deployment acceptance.

## Verification

`bun install --cwd=design --frozen-lockfile` exited 0 (5 packages installed).
No manifest or lockfile changed. The final full gate includes design verification.

`bun test transport --rerun-each 10`: **exit 0**, **1540/1540** passed,
20,660 parent assertions, final seed 2447719826. The requested name filter includes core
transport (1300 cases across 14 files) and shell transport (240 across five files).
Native fixtures also execute child assertions: 130/130 native cases include 300
startup race iterations. Rejection groups include 150/150 authentication-matrix,
60/60 helper-scope and 40/40 owner operation/argument cases. Snapshot/reconnect/
fencing suites passed 150/150; receipts passed 70/70. New handshake, tt-call and
durable-audit suites passed 80/80. The invariant registry separately passed 10/10,
exit 0. Counts represent executions, not distinct requirements.

`openspec validate --all --strict`: **exit 0**, 18/18 items passed.
`bun run ratchet`: **exit 0**; suppressions, files over 400 lines and knip findings
all remain zero. `committed --config committed.toml origin/main..HEAD`: **exit 0**;
the final evidence commit also runs the hook and the range is rechecked afterward.

The first full run exited 1 for a type-only circular dependency introduced by N1:
`ingress.ts -> lane-calls.ts -> ingress.ts`. Its other 17 steps, including design,
passed. The shared lane-hook contract moved into lane-port.ts; the boundary check
then exited 0. This is a gate-driven structural correction, not a new runtime
policy or a relaxed boundary rule. Final gate results follow below.

Final `bun run check:fast`: **exit 0**, all green.

| Step                  | Status | Time  | Note                      |
| --------------------- | ------ | ----- | ------------------------- |
| format                | PASS   | 0.1s  | 50 changed files          |
| lint                  | PASS   | 0.7s  | 42 files                  |
| css-motion            | SKIP   | 0.0s  | No changed CSS            |
| typecheck             | PASS   | 0.4s  | 1 project                 |
| tests                 | PASS   | 50.8s | @talktalk/core            |
| tests --rerun-each 10 | PASS   | 43.2s | 14 new/changed test files |

Final `bun run check`: **exit 0**, **18 PASS, no skipped steps**.

| Step                                    | Status | Time  |
| --------------------------------------- | ------ | ----- |
| format                                  | PASS   | 1.1s  |
| lint                                    | PASS   | 4.4s  |
| css-motion                              | PASS   | 0.1s  |
| typecheck                               | PASS   | 2.4s  |
| tests                                   | PASS   | 56.7s |
| knip                                    | PASS   | 10.7s |
| ratchets                                | PASS   | 3.8s  |
| typos                                   | PASS   | 0.7s  |
| commit messages                         | PASS   | 0.1s  |
| gitleaks                                | PASS   | 2.5s  |
| boundaries                              | PASS   | 2.2s  |
| openspec                                | PASS   | 1.0s  |
| shell build                             | PASS   | 2.0s  |
| core compile                            | PASS   | 0.4s  |
| Rust: fmt, clippy, nextest, deny, shear | PASS   | 13.7s |
| actionlint                              | PASS   | 0.2s  |
| zizmor                                  | PASS   | 0.4s  |
| design:verify                           | PASS   | 0.7s  |

The final strict OpenSpec rerun exited 0 (18/18). All 33 task entries are complete.
The final commit-message range and clean working tree are checked after commit.
