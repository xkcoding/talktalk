# Core transport cross-review verification

Current round-two evidence: [ROUND2.md](ROUND2.md). Earlier counts below are historical.

This report supersedes the initial counts in ACCEPTANCE.md. The original native
S4 evidence boundary remains unchanged: reviewed S4 results are not a fresh
sandbox or C7/C16 deployment acceptance. All work stays in this checkout;
store/protocol source files are unchanged.

## Findings

| Finding                  | Disposition         | Evidence / commit                                                                              |
| ------------------------ | ------------------- | ---------------------------------------------------------------------------------------------- |
| 1: expiry overflow       | FIXED               | Real systemPorts long owner/helper lifetime tests; 50e7531                                     |
| 2: coalesced frames      | FIXED               | Ordered 65-ping and blocked-handler tests, producer backpressure; 1d48b1f                      |
| 3: endpoint limits       | FIXED               | C0 owner 1 MiB / helper 16 MiB, corrected C5 delta; 9256e5b                                    |
| 4: helper token hook     | FIXED               | Hook receives allowlisted metadata without laneToken; 7d52783                                  |
| 5: read-only helper auth | FIXED               | Committed snapshots, read_only authentication, live revocation; ec53980                        |
| 6: peer inspection       | FIXED               | Real startup probe and typed unsupported_peer_check repair condition; 3c57902                  |
| 7: admission bounds      | FIXED               | Shared 128-socket cap and accept-time refusal, native tests; 1003441                           |
| 8: disconnect exceptions | FIXED               | Independent cleanup survives throwing callbacks; 3c316b3                                       |
| 9: permanent limits      | FIXED               | Scoped invalid_args subscription_limit; nonretryable frame_too_large projection_limit; 403ec54 |
| 10: PID reuse            | DOCUMENTED RESIDUAL | Owner-authorized ABI fallback, no claim of audit-token protection; 873b9ec                     |

Each fix commit quotes its pre-fix assertion failure and verification. Finding 10
uses the explicitly allowed design-document fallback: the audit-token entry point
is variadic with a by-value aggregate, not a supported Bun FFI scalar/pointer ABI.
Repeated UID/PID inspection cannot rule out process reuse. See the change design's
"Residual risk: PID reuse" section for first-hand source links and limitations.

Missing acceptance coverage is now executable:

- Redacted bounded token/scope refusal records: 32e3bf9.
- Server-owned helper leases, concurrent lower-epoch takeover and late-handler
  fencing: d33d5b3. C7 must check the supplied lease guard immediately before
  durable work after an await. The slow laneWelcome deadline was already correct;
  its missing regression test was added.
- Native no-TCP inventory with a real TCP negative control, typed peer repair,
  pre-hello peer refusal, connection cap, stale takeover, real HelperRegistry
  revocation, native drain, slow-consumer overflow and healthy-client continuity:
  a72a525 and the earlier native regression commits. Queue-bound mutation failed
  with expected `closed`, actual `unbounded`; the original bound was restored.

## Repeated transport gate

`bun test apps/core/src/transport --rerun-each 10`: exit 0, **1190/1190** passed,
3790 parent assertions, seed 764338218. Native cases include child assertions.

| Suite                         | Passed / total |
| ----------------------------- | -------------- |
| Binding                       | 140 / 140      |
| Authentication                | 300 / 300      |
| Ingress                       | 310 / 310      |
| Snapshot                      | 50 / 50        |
| Reconnect                     | 70 / 70        |
| Presence                      | 90 / 90        |
| Receipts                      | 70 / 70        |
| Native Unix                   | 90 / 90        |
| Server helper fencing         | 30 / 30        |
| Real scheduler                | 20 / 20        |
| Peer contract / residual risk | 20 / 20        |

Explicit rejection groups passed: authentication matrix 150/150 (nine owner and
six helper cases), helper scope/epoch refusal 60/60, owner argument/operation
refusal 40/40, and redacted token-confusion cases 20/20. These selected groups do
not count every test that contains a refusal assertion. Snapshot/reconnect/fencing
race and recovery suites passed 150/150; receipt cases passed 70/70.

The invariant registry separately passed 10/10 repetitions, exit 0,
seed 3084699126. These are executed cases, not counts of distinct requirements.

## Repository gates

- `openspec validate --all --strict`: exit 0, 18/18 items passed.
- `bun run ratchet`: exit 0; suppressions 0, files over 400 lines 0, knip findings 0.
- `bun run check:fast`: exit 0; summary below.

| Step                  | Status | Time  | Note                      |
| --------------------- | ------ | ----- | ------------------------- |
| format                | PASS   | 0.2s  | 40 changed files          |
| lint                  | PASS   | 1.3s  | 34 files                  |
| css-motion            | SKIP   | 0.0s  | No changed CSS            |
| typecheck             | PASS   | 0.8s  | 1 project                 |
| tests                 | PASS   | 66.6s | @talktalk/core            |
| tests --rerun-each 10 | PASS   | 49.3s | 11 new/changed test files |

The newly added review report required formatting on the first full-gate run;
that formatting issue was corrected. Design dependency installation is optional
under docs/dev/README.md; design/node_modules is absent, so the full gate explicitly
skips design verification. No design files changed. Visual gates were not requested.

Final `bun run check`: **exit 0**, all configured checks green (17 PASS, 1 SKIP).
The first run exited 1 only for this report's formatting; the rerun passed.
`committed --config committed.toml origin/main..HEAD`: **exit 0**; the final evidence
commit also runs the active commit-message hook and the range is rechecked afterward.

| Full-gate step                          | Status | Time  |
| --------------------------------------- | ------ | ----- |
| format                                  | PASS   | 0.7s  |
| lint                                    | PASS   | 2.9s  |
| css-motion                              | PASS   | 0.1s  |
| typecheck                               | PASS   | 1.1s  |
| tests                                   | PASS   | 40.0s |
| knip                                    | PASS   | 4.1s  |
| ratchets                                | PASS   | 2.6s  |
| typos                                   | PASS   | 0.4s  |
| commit messages                         | PASS   | 0.0s  |
| gitleaks                                | PASS   | 1.9s  |
| boundaries                              | PASS   | 1.1s  |
| openspec                                | PASS   | 0.8s  |
| shell build                             | PASS   | 1.0s  |
| core compile                            | PASS   | 0.6s  |
| Rust: fmt, clippy, nextest, deny, shear | PASS   | 6.2s  |
| actionlint                              | PASS   | 0.1s  |
| zizmor                                  | PASS   | 0.2s  |
| design                                  | SKIP   | 0.0s  |

Only transport implementation/tests/evidence, this OpenSpec change, and the
explicitly requested kernel scheduler fix changed. No store/protocol files,
governance, CI configuration or ratchet baseline changed. No push, merge, PR,
amend or rebase was performed.
