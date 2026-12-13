# Fourth cross-review evidence — 2026-12-11

R4-1 is fixed in `6e49d8e`: unsupported requests still receive an arrival-bounded rejection,
while their lifecycle error follows earlier journal frames. Transport close and host stop do
not wait for persistence; projection shutdown does. The production runtime regression holds
the turn/completed store commit, delivers the unknown request, verifies the response/host stop
within one injected second, and then verifies turn.completed precedes session.error exactly once.

Pre-fix assertions, quoted in the fix commit:

- Production turn completion index: `Expected: >= 0; Received: -1`.
- Corrected R3-1 journal ordering: `Expected: > 4; Received: 2`.

Production transport onError was another early-close path and now queues projection shutdown.
EOF/exit use the same barrier; recovery tests await projection completion while retaining their
original closed/unknown terminal expectations. No prior commits were amended or rebased.

`ed9ced8` adds explicit task 4.2 checks for notification occurrence and fields (R4-2), ordering
against positive turn/start write evidence/receipt (R4-3), and empty lane-cwd skills under the
exact -c recipe (R4-4). Current full real settings notices fail closed by design; non-empty
startup skills refuse readiness. These remain native compatibility risks, not passed observations.

## Verification

| Command                                                                                                               | Exit | Result                             |
| --------------------------------------------------------------------------------------------------------------------- | ---- | ---------------------------------- |
| `bun test adapters/codex --rerun-each 10`                                                                             | 0    | 4310 pass, 0 fail; seed 128060416  |
| `bun test apps/core/src/adapters/codex packages/protocol/test/invariant-registry.test.ts --randomize --rerun-each 10` | 0    | 4320 pass, 0 fail; seed 2024383535 |
| `bun run typecheck`                                                                                                   | 0    | 6 projects                         |
| `openspec validate --all --strict`                                                                                    | 0    | 17 passed, 0 failed                |

Tasks 1.3 (integration-owned manual CI/pin check) and 4.2 (native acceptance after C7 and fresh
owner authorization) stay unchecked. No Codex executable was downloaded or executed this round.
No push, merge or pull request was performed. The design dependencies installed under the owner's
previous explicit authorization remain available for the full design:verify gate.

## Repository gates

`bun run check:fast`: exit 0.

| step                  | status | time  | note                                                                             |
| --------------------- | ------ | ----- | -------------------------------------------------------------------------------- |
| format                | PASS   | 0.4s  | 1242 changed file(s)                                                             |
| lint                  | PASS   | 4.5s  | lint config changed: whole repo                                                  |
| css-motion            | SKIP   | 0.0s  | no changed CSS                                                                   |
| typecheck             | PASS   | 2.0s  | 6 project(s)                                                                     |
| tests                 | PASS   | 60.1s | talktalk, @talktalk/core, @talktalk/shell, @talktalk/protocol, @talktalk/testkit |
| tests --rerun-each 10 | PASS   | 10.4s | 32 new/changed test file(s)                                                      |

check:fast: all green

`bun run check`: exit 0, all 18 steps PASS including design:verify, no SKIP.

| step            | status | time  | note                                                                    |
| --------------- | ------ | ----- | ----------------------------------------------------------------------- |
| format          | PASS   | 2.3s  |
| lint            | PASS   | 8.0s  |
| css-motion      | PASS   | 0.1s  |
| typecheck       | PASS   | 3.1s  | 6 project(s)                                                            |
| tests           | PASS   | 83.4s |
| knip            | PASS   | 18.9s | ratchet, baseline in scripts/ratchet                                    |
| ratchets        | PASS   | 5.8s  | suppressions, max file lines                                            |
| typos           | PASS   | 0.6s  |
| commit messages | PASS   | 0.1s  | 42ab2d3eda3c58d1f906c6121e233d606edce6aa..HEAD                          |
| gitleaks        | PASS   | 6.0s  | gitleaks git, gitleaks dir                                              |
| boundaries      | PASS   | 11.2s |
| openspec        | PASS   | 1.1s  |
| shell build     | PASS   | 6.5s  |
| core compile    | PASS   | 1.1s  |
| rust            | PASS   | 90.3s | cargo fmt --check, cargo clippy, cargo nextest, cargo deny, cargo shear |
| actionlint      | PASS   | 0.2s  |
| zizmor          | PASS   | 0.3s  |
| design:verify   | PASS   | 1.9s  |

check: all green

`committed --config committed.toml origin/main..HEAD`: exit 0. Rust used worktree-local copies of installed registry/advisory caches, a local target directory, `CARGO_NET_OFFLINE=true` and `RUSTUP_AUTO_INSTALL=0`. No native Codex run or download was needed. Only verification records changed after the final code gates.

Final tracked tasks: 43 checked, 2 deferred (1.3 manual integration and 4.2 native acceptance). The new R4-2/R4-3/R4-4 observations remain explicitly UNRUN.
