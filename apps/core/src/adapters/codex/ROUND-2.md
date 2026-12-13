# Second cross-review evidence — 2026-12-11

| Finding | Disposition and evidence                                                                                                                                                                                                                                                               | Fix commit           |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| N1      | FIXED: real session/transport permits a fresh decline after stale_claim, superseded or lane_closed no-byte refusal. Pre-fix Expected true, Received false.                                                                                                                             | `d979d10`            |
| N2      | FIXED in the offline contract: requested settings match the bound policy; skills/changed forces a scoped rescan and pauses new work. Pre-fix Expected false, Received true for expected settings and empty skills. Actual native notification ordering remains a task 4.2 observation. | `01fee39`, `b3a38fb` |
| N3      | FIXED: definitive item evidence replaces a provisional interruption; commands remain potentially running until item/host evidence. Pre-fix commandsRunning Expected true, Received false; later completion consume Expected true, Received false.                                      | `2959d85`            |
| N4      | FIXED: lifecycle closure no longer skips elicitation declines while transport is writable. Pre-fix two expected declines, Received [].                                                                                                                                                 | `b2cd803`            |
| N5      | FIXED: byte/stream limits report recoverable message gaps instead of closing; restore reports held-text loss. Pre-fix transport.closed Expected false, Received true; restore lacked message_gap_restore.                                                                              | `1a29066`            |
| N6      | FIXED: queued journal work precedes rejection; session end persists one terminal outcome per pending request. Pre-fix openRequests contained a key; error position Expected greater than 3, Received 2. Uncertain writes stay ambiguous.                                               | `b9ece5c`            |
| N7      | FIXED: runtime/lifecycle require original driver proofs bound to identity/policy; inventory also checks exact launch context and runs after version inspection. Pre-fix forged runtime Expected false, Received true; lifecycle Expected refused, Received thread-written.             | `015245b`            |
| S8      | FIXED: both the requested item-prefixed name and the actual generated canonical autoApprovalReview/strictReviewRequired stop work. Pre-fix canonical signal Expected true, Received false.                                                                                             | `f8094c8`            |

Each fix commit quotes its pre-fix regression. N2's typed JournalRpc omission was detected
by TS2345 during verification and repaired in a separate follow-up commit, without amending.
Fixture expectations now preserve fresh decisions after known refusals, distinguish provisional
interruption from definitive completion, expose actual coverage gaps, and terminalize closed
session requests. Ordinary tests use fake ports and never execute Codex.

## Offline command exit codes

| Command                                                                                                             | Exit | Evidence                                        |
| ------------------------------------------------------------------------------------------------------------------- | ---- | ----------------------------------------------- |
| bun test adapters/codex --rerun-each 10                                                                             | 0    | 4120 pass, 0 fail; seed 726542255               |
| bun test apps/core/src/adapters/codex packages/protocol/test/invariant-registry.test.ts --randomize --rerun-each 10 | 0    | 4130 pass, 0 fail; seed 2906592825              |
| replay.test.ts / protocol-guard.test.ts / record.test.ts --randomize --rerun-each 10                                | 0    | 920 pass; 73/73 variants; zero forbidden writes |
| openspec validate --all --strict                                                                                    | 0    | 17 passed, 0 failed                             |
| bun run typecheck                                                                                                   | 0    | 6 projects                                      |

## Deferred acceptance and boundaries

Task 1.3's manual CI/pin-maintenance sub-check belongs to the integrating change (C16/CI
follow-up). Task 4.2 needs C7 lane-host-sandbox merged, a real host entry, and fresh explicit
owner authorization. It also checks expected settings changes and cwd-scoped skill invalidation
in the native lane. Both tasks remain unchecked; their required observations were not weakened.

No native Codex or downloaded executable was run. The cached Codex binary remains deleted.
Only C8 source/artifacts were edited. No push, merge, rebase, amend or pull request was performed.

## Repository gate summaries

`bun run check:fast`: exit 0.

| step                  | status | time  | note                                                                             |
| --------------------- | ------ | ----- | -------------------------------------------------------------------------------- |
| format                | PASS   | 0.3s  | 1238 changed file(s)                                                             |
| lint                  | PASS   | 4.0s  | lint config changed: whole repo                                                  |
| css-motion            | SKIP   | 0.0s  | no changed CSS                                                                   |
| typecheck             | PASS   | 1.5s  | 6 project(s)                                                                     |
| tests                 | PASS   | 37.8s | talktalk, @talktalk/core, @talktalk/shell, @talktalk/protocol, @talktalk/testkit |
| tests --rerun-each 10 | PASS   | 4.9s  | 30 new/changed test file(s)                                                      |

check:fast: all green

`bun run check`: exit 0.

| step            | status | time   | note                                                                                |
| --------------- | ------ | ------ | ----------------------------------------------------------------------------------- |
| format          | PASS   | 3.7s   |
| lint            | PASS   | 8.3s   |
| css-motion      | PASS   | 0.1s   |
| typecheck       | PASS   | 2.9s   | 6 project(s)                                                                        |
| tests           | PASS   | 88.0s  |
| knip            | PASS   | 14.5s  | ratchet, baseline in scripts/ratchet                                                |
| ratchets        | PASS   | 2.8s   | suppressions, max file lines                                                        |
| typos           | PASS   | 0.9s   |
| commit messages | PASS   | 0.1s   | 42ab2d3eda3c58d1f906c6121e233d606edce6aa..HEAD                                      |
| gitleaks        | PASS   | 2.8s   | gitleaks git, gitleaks dir                                                          |
| boundaries      | PASS   | 7.3s   |
| openspec        | PASS   | 1.0s   |
| shell build     | PASS   | 2.7s   |
| core compile    | PASS   | 0.9s   |
| rust            | PASS   | 111.8s | cargo fmt --check, cargo clippy, cargo nextest, cargo deny, cargo shear             |
| actionlint      | PASS   | 0.3s   |
| zizmor          | PASS   | 0.3s   |
| design          | SKIP   | 0.0s   | design/node_modules missing — run `bun install --cwd=design` to enable design gates |

check: all green

Rust verification used worktree-local copies of the installed Cargo cache with `CARGO_NET_OFFLINE=true` and `RUSTUP_AUTO_INSTALL=0`; no dependency downloads were needed. Design gates were skipped because `design/node_modules` is absent; this run does not claim design-gate coverage.

`committed --config committed.toml origin/main..HEAD`: exit 0. The downloaded `.codex-pin-0.173.0` binary is absent.

## Final disposition

All requested second-review fixes have regression evidence and task-scoped commits. The requested adapter repeat suite, strict OpenSpec validation, fast gate, full gate and commit-message validation each exited 0. Only verification artifacts changed after the final code gate runs. Tasks are 33 checked and 2 deferred: the 1.3 integration-owned manual sub-check and 4.2 native acceptance. Neither is claimed as completed by these offline results.
