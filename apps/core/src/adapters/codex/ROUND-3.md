# Third cross-review evidence — 2026-12-11

| Finding | Result                                                                                                                                                                                          | Commit                                      |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| R3-1    | FIXED: unsupported-request replies start at arrival, independent of held store/skills work; durable terminalization retains the projection queue.                                               | `2a7801f`, fixture type follow-up `465fbec` |
| R3-2    | FIXED with owner-approved conservative limitation: every pinned settings field is mapped, response evidence and explicit unknowns persist before live catch-up, notices cannot establish trust. | `87297a7`                                   |
| R3-3    | FIXED: initial expectation follows the reported sandbox; only a positive turn/start host receipt permits the requested transition.                                                              | `d9ee84b`                                   |
| R3-4    | FIXED: identical forced cwd-scoped skill checks run before/after thread creation and on invalidation.                                                                                           | `4098447`, replay correction `dda9e85`      |
| N7      | ACCEPTED: the lane host and in-process adapter composition are trusted; proof branding is not a hostile-code boundary.                                                                          | `fbcf129`                                   |

Each implementation fix quotes a failing pre-fix assertion in its commit body. Additional
verification found and corrected the fixture's Envelope narrowing and three synthetic replay
transcripts missing startup skill evidence. No commits were amended or rebased.

The pinned start response omits summary, personality and collaborationMode; resume omits the
first two. The owner approved preserving unknowns and failing closed on unverifiable settings
notices. This may stop a native lane on its first complete settings notification. Task 4.2 must
verify actual settings/skills payloads, reported sandbox and write-receipt ordering; offline
fixtures are not proof of native compatibility. No default or first-notice baseline was invented.

## Offline verification

| Command                                                                                                               | Exit | Result                                                              |
| --------------------------------------------------------------------------------------------------------------------- | ---- | ------------------------------------------------------------------- |
| `bun test adapters/codex --rerun-each 10`                                                                             | 0    | 4300 pass, 0 fail; seed 343711834                                   |
| `bun test apps/core/src/adapters/codex packages/protocol/test/invariant-registry.test.ts --randomize --rerun-each 10` | 0    | 4310 pass, 0 fail; seed 2955366171                                  |
| replay / protocol-guard / record repeat suite                                                                         | 0    | 920 pass; 73/73 variants; zero forbidden writes; seed 1074005097    |
| `bun run typecheck`                                                                                                   | 0    | 6 projects                                                          |
| `bun install --cwd=design --frozen-lockfile`                                                                          | 0    | Owner-requested locked installation; 5 packages, no lockfile change |

Task 1.3's integration-owned manual check and task 4.2's native acceptance remain unchecked.
The latter still requires C7 and fresh explicit owner authorization. No Codex executable was
run or downloaded in this round. No push, merge or pull request was performed.

## Repository gates

`openspec validate --all --strict`: exit 0, 17 passed, 0 failed.

`bun run check:fast`: exit 0.

| step                  | status | time  | note                                                                             |
| --------------------- | ------ | ----- | -------------------------------------------------------------------------------- |
| format                | PASS   | 0.2s  | 1241 changed file(s)                                                             |
| lint                  | PASS   | 3.9s  | lint config changed: whole repo                                                  |
| css-motion            | SKIP   | 0.0s  | no changed CSS                                                                   |
| typecheck             | PASS   | 1.4s  | 6 project(s)                                                                     |
| tests                 | PASS   | 34.7s | talktalk, @talktalk/core, @talktalk/shell, @talktalk/protocol, @talktalk/testkit |
| tests --rerun-each 10 | PASS   | 4.3s  | 32 new/changed test file(s)                                                      |

check:fast: all green

`bun run check`: exit 0; all 18 steps PASS, including design:verify, with no skipped steps.

| step            | status | time   | note                                                                    |
| --------------- | ------ | ------ | ----------------------------------------------------------------------- |
| format          | PASS   | 3.0s   |
| lint            | PASS   | 14.3s  |
| css-motion      | PASS   | 0.1s   |
| typecheck       | PASS   | 3.2s   | 6 project(s)                                                            |
| tests           | PASS   | 123.1s |
| knip            | PASS   | 30.4s  | ratchet, baseline in scripts/ratchet                                    |
| ratchets        | PASS   | 16.9s  | suppressions, max file lines                                            |
| typos           | PASS   | 2.3s   |
| commit messages | PASS   | 2.0s   | 42ab2d3eda3c58d1f906c6121e233d606edce6aa..HEAD                          |
| gitleaks        | PASS   | 7.8s   | gitleaks git, gitleaks dir                                              |
| boundaries      | PASS   | 16.3s  |
| openspec        | PASS   | 1.7s   |
| shell build     | PASS   | 10.2s  |
| core compile    | PASS   | 1.2s   |
| rust            | PASS   | 112.8s | cargo fmt --check, cargo clippy, cargo nextest, cargo deny, cargo shear |
| actionlint      | PASS   | 0.3s   |
| zizmor          | PASS   | 0.1s   |
| design:verify   | PASS   | 1.5s   |

check: all green

Rust ran with worktree-local copies of the installed Cargo registry/advisory cache, `CARGO_NET_OFFLINE=true`, `RUSTUP_AUTO_INSTALL=0` and a worktree-local target directory. `committed --config committed.toml origin/main..HEAD` exited 0.

Final tracked tasks: 40 checked, 2 deferred (1.3 manual CI/pin integration; 4.2 native acceptance). The full code gates were followed only by verification-record edits. The downloaded Codex executable remains absent.
