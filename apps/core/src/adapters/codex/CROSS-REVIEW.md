# Cross-review correction evidence

Owner-requested review, 2026-12-11. All tests below use synthetic memory ports, injected time
and the ordinary isolation preload. None executes Codex or establishes native acceptance.

| Finding                                     | Correction and pre-fix failing observation                                                                                                                                                                                               | Commit               |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| 1. Refused answer became permanent          | Reopen a positively refused request for a fresh decline; old effects cannot replay. Expected open, received queued/not_written.                                                                                                          | `59dc1a2`            |
| 2. Missing production driver/version gate   | AgentDriver discover/start checks agentRealPath version and initialize version, declares coverage and exact-version opt-in. Expected refused, received thread-written; coverage method missing.                                          | `83609d1`            |
| 3. Interrupt left open items                | Close interrupted items with separate interrupted outcome, no fabricated completion or unnecessary kill. Expected openItems [], received [item].                                                                                         | `8a5e5fd`            |
| 4. Callback timing overrode journal order   | Durable write offset before first resolution means answered, including late receipts. Expected answered, received ambiguous. Duplicate-boundary follow-up expected ambiguous, received answered.                                         | `9c22007`, `a4e9ad7` |
| 5. Split secret leaked                      | Per-message injected stream scanner holds an undecided suffix; bounded fallback waits for completion. Serialized deltas unexpectedly contained synthetic-. Host must redact raw journal before persistence.                              | `9ea3862`            |
| 6. Requests silently disappeared            | No historical wire flag; thread identity checks; each elicitation declined; fatal protocol error closes transport and stops host. Historical request was swallowed; expected three declines, received zero; fatal session remained open. | `45ac898`            |
| 7. Harness tested a parallel implementation | Real runner composes production session, requests, resolution, decisionResponse and recovery.cancel. Expected production store commits greater than zero, received zero.                                                                 | `3badb45`            |
| Additional isolation requirements           | experimentalApi true; queried cwd required; runtime MCP/plugin/resources, hooks, auto review, settings and skills signals fail closed. Expected refusal, received ready; initialized capability missing.                                 | `3455f03`            |

Each implementation commit body quotes its failing pre-fix assertion. The duplicate-resolution
follow-up was discovered during final review and recorded as task 5.10, preserving the original
journal-order requirement. A final TypeScript check caught an unsafe test-only access to a
SourceRef union; the regression now matches the journal source structurally without weakening
its expected offset.

## Offline verification

- Owned tests plus invariant registry: 3,870/3,870 executions, seed 3601372474, randomized ten times.
- Replay/protocol/record: 920/920 executions, seed 3060044587; all 73/73 matrix variants present,
  zero forbidden writes. Fixtures now reflect refused requests remaining open and interrupted
  items closing without a fake kill.
- Final journal-order assertion after the TypeScript correction: 340/340 executions.
- INV-ADAPTER-002 now tests observable refusal of thread/start; captured-schema tests no longer
  substitute for production readiness behavior.

## Deferred integration acceptance

Task 1.3: C8 schema and negative-control work is complete, as recorded in SCHEMA-VERIFICATION.md.
The lead confirms the CI/pin-maintenance invocation is absent on origin/main and belongs to C16
or a CI follow-up. Its manual sub-check remains unchecked.

Task 4.2: C7 lane-host-sandbox is not merged. A real host bridge and explicit owner authorization
after that merge are required. The runner refuses a missing real host entry before native work.
Actual in-lane execution and post-resume outer-profile confinement remain required and unrun.

The downloaded CLI directory was deleted. No downloaded executable or script was run in this
cross-review follow-up. No push, merge or pull request is part of this work.

## Final repository gates

`bun run check:fast` (2026-12-11):

| step                  | status | time  | note                                                                             |
| --------------------- | ------ | ----- | -------------------------------------------------------------------------------- |
| format                | PASS   | 0.2s  | 1230 changed file(s)                                                             |
| lint                  | PASS   | 5.5s  | lint config changed: whole repo                                                  |
| css-motion            | SKIP   | 0.0s  | no changed CSS                                                                   |
| typecheck             | PASS   | 2.1s  | 6 project(s)                                                                     |
| tests                 | PASS   | 90.5s | talktalk, @talktalk/core, @talktalk/shell, @talktalk/protocol, @talktalk/testkit |
| tests --rerun-each 10 | PASS   | 22.4s | 27 new/changed test file(s)                                                      |

check:fast: all green

`bun run check` (2026-12-11):

| step            | status | time   | note                                                                                |
| --------------- | ------ | ------ | ----------------------------------------------------------------------------------- |
| format          | PASS   | 2.5s   |
| lint            | PASS   | 9.7s   |
| css-motion      | PASS   | 0.1s   |
| typecheck       | PASS   | 3.2s   | 6 project(s)                                                                        |
| tests           | PASS   | 107.9s |
| knip            | PASS   | 19.6s  | ratchet, baseline in scripts/ratchet                                                |
| ratchets        | PASS   | 14.2s  | suppressions, max file lines                                                        |
| typos           | PASS   | 6.3s   |
| commit messages | PASS   | 0.2s   | 42ab2d3eda3c58d1f906c6121e233d606edce6aa..HEAD                                      |
| gitleaks        | PASS   | 6.1s   | gitleaks git, gitleaks dir                                                          |
| boundaries      | PASS   | 12.2s  |
| openspec        | PASS   | 0.9s   |
| shell build     | PASS   | 3.2s   |
| core compile    | PASS   | 0.8s   |
| rust            | PASS   | 111.0s | cargo fmt --check, cargo clippy, cargo nextest, cargo deny, cargo shear             |
| actionlint      | PASS   | 0.3s   |
| zizmor          | PASS   | 0.3s   |
| design          | SKIP   | 0.0s   | design/node_modules missing — run `bun install --cwd=design` to enable design gates |

check: all green

The full gate used a workspace-local copy of the installed Cargo cache and a local build
directory, with CARGO_NET_OFFLINE=true and RUSTUP_AUTO_INSTALL=0. No Rust toolchain or
executable download was needed. Design dependencies were absent; the built-in optional design
step skipped as shown, without installing them. The optional visual gate was not requested.

`openspec validate --all --strict`: 17 passed, zero failed. `committed --config committed.toml
origin/main..HEAD`: exit 0. Subsequent evidence-only commits run the normal commit hooks and
receive a final committed range check.

Task 5.9 closure: the downloaded CLI absence check passes, both repository gates are green,
and the explicit committed range check passes through `d9b143f`. Only tasks 1.3 (manual
integration sub-check) and 4.2 (real acceptance) remain unchecked, by the lead's disposition.
