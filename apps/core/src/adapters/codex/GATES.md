# Repository delivery gates

## Task 10.3 verification on 2026-12-13

The final run covered the test split in `147b8e4`. Bun 1.4.4 used the installed
dependencies, including design. Cargo used the local offline cache, three build
jobs and dev/test profiles without debug symbols. No test timeouts, assertions
or gate limits changed. The native evidence is in [REAL-CONTRACT.md](REAL-CONTRACT.md).

| Command                                               | Exit | Result                                                             |
| ----------------------------------------------------- | ---- | ------------------------------------------------------------------ |
| `bun test adapters/codex --rerun-each 10`             | 0    | 7400 passed, 0 failed, 59980 assertions, 50 files, seed 1424811812 |
| `openspec validate --all --strict`                    | 0    | 18 passed, 0 failed                                                |
| `bun run check:fast`                                  | 0    | All applicable steps passed                                        |
| `bun run check`                                       | 0    | All 18 steps passed, including Rust and design                     |
| `committed --config committed.toml origin/main..HEAD` | 0    | Commit messages passed                                             |

### Fast gate

| step                  | status | time   | note                                                                             |
| --------------------- | ------ | ------ | -------------------------------------------------------------------------------- |
| format                | PASS   | 1.1s   | 1325 changed file(s)                                                             |
| lint                  | PASS   | 7.8s   | lint config changed: whole repo                                                  |
| css-motion            | SKIP   | 0.0s   | no changed CSS                                                                   |
| typecheck             | PASS   | 3.5s   | 6 project(s)                                                                     |
| tests                 | PASS   | 128.4s | talktalk, @talktalk/core, @talktalk/shell, @talktalk/protocol, @talktalk/testkit |
| tests --rerun-each 10 | PASS   | 268.4s | 56 new/changed test file(s)                                                      |

### Full gate

| step            | status | time   | note                                                                    |
| --------------- | ------ | ------ | ----------------------------------------------------------------------- |
| format          | PASS   | 2.9s   |
| lint            | PASS   | 5.7s   |
| css-motion      | PASS   | 0.1s   |
| typecheck       | PASS   | 2.8s   | 6 project(s)                                                            |
| tests           | PASS   | 131.9s |
| knip            | PASS   | 14.6s  | ratchet, baseline in scripts/ratchet                                    |
| ratchets        | PASS   | 7.7s   | suppressions, max file lines                                            |
| typos           | PASS   | 2.6s   |
| commit messages | PASS   | 0.2s   | e8fe3bdd9c77f93b0d3f67cf6e43e52e7a447e44..HEAD                          |
| gitleaks        | PASS   | 4.8s   | gitleaks git, gitleaks dir                                              |
| boundaries      | PASS   | 10.1s  |
| openspec        | PASS   | 0.3s   |
| shell build     | PASS   | 2.5s   |
| core compile    | PASS   | 0.4s   |
| rust            | PASS   | 18.5s  | cargo fmt --check, cargo clippy, cargo nextest, cargo deny, cargo shear |
| actionlint      | PASS   | 0.3s   |
| zizmor          | PASS   | 0.2s   |
| design:verify   | PASS   | 0.6s   |

### First attempt and correction

Before the split, the same five commands exited 0, 0, 0, 1 and 0 respectively.
The adapter repeats passed all 7400 cases across 48 files with seed 3643711844.
The full gate passed 17 steps, including tests and design. Its line check reported
419 lines in `contract.test.ts` and 435 in `isolation.test.ts` against a limit of 400.
Task 10.6 moved the acceptance and launch suites into separate files. Both the
original pair and the resulting four files passed 94 cases with 228 assertions.
The line check then found zero oversized files.

## Historical task 4.4 verification

The following figures describe the earlier revision `451ddf6`. Its outstanding
pin and native checks were subsequently resolved in tasks 1.3 and 4.2.

`openspec validate --all --strict`:

```text
Totals: 17 passed, 0 failed (17 items)
```

`bun run check:fast`:

| step                  | status | time  | note                                                                             |
| --------------------- | ------ | ----- | -------------------------------------------------------------------------------- |
| format                | PASS   | 0.1s  | 1218 changed file(s)                                                             |
| lint                  | PASS   | 3.3s  | lint config changed: whole repo                                                  |
| css-motion            | SKIP   | 0.0s  | no changed CSS                                                                   |
| typecheck             | PASS   | 1.5s  | 6 project(s)                                                                     |
| tests                 | PASS   | 29.2s | talktalk, @talktalk/core, @talktalk/shell, @talktalk/protocol, @talktalk/testkit |
| tests --rerun-each 10 | PASS   | 4.5s  | 23 new/changed test file(s)                                                      |

```text
check:fast: all green
```

Additional verification: owned tests and invariant registry 3530/3530 executions; matrix 73/73
variants with zero forbidden writes; ratchet zero suppressions, overlong files or unused findings.
All commits ran their hooks. No hook was bypassed and no branch was pushed, merged or opened as a PR.
