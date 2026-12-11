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
