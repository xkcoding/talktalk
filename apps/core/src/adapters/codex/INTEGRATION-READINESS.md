# C7 integration readiness — 2026-12-12

Owner-authorized local rebase onto origin/main (`e8fe3bd`) completed without conflicts.
Both main configuration and the scoped generated-code exception remain. The adapter is pinned to
installed Codex 0.177.3; [SCHEMA-VERIFICATION.md](SCHEMA-VERIFICATION.md) records the exact generation-only
command, executable digest, complete regeneration and deliberate drift control. No native version,
inventory, login or agent command ran. No download, push, merge or PR occurred.

The production ContractHost now uses C7 containment, write fencing, durable C4 storage, C7 membership
cleanup, redacted journaling and the credential stream scanner. Offline tests inject fake processes;
they do not establish native compatibility. [RUN-PLAN.md](RUN-PLAN.md) is the concrete owner approval
handoff, with all transitive runtime import hashes in RUN-ATTESTATION.json.

## Offline evidence (task 4.3)

| Command                                                                                                               | Exit | Result                                                                  |
| --------------------------------------------------------------------------------------------------------------------- | ---- | ----------------------------------------------------------------------- |
| `bun test apps/core/src/adapters/codex --randomize --rerun-each 10`                                                   | 0    | 4460 pass, 0 fail; seed 3123859963                                      |
| `bun test apps/core/src/adapters/codex packages/protocol/test/invariant-registry.test.ts --randomize --rerun-each 10` | 0    | 4470 pass, 0 fail; seed 3397664036                                      |
| `bun test apps/core/src/adapters/codex/real-host.test.ts --randomize --rerun-each 10`                                 | 0    | 130 pass, 0 fail; seed 1205615581                                       |
| `bun apps/core/src/adapters/codex/run-plan.ts --check`                                                                | 0    | Binary, profile and 132-file runtime closure match; no native execution |

Schema generation passes locally (task 1.3); CI wiring remains C16-owned. S4 and synthetic replay
remain separate historical/offline evidence. Task 4.2 stays unchecked: the owner has explicitly
prohibited the real contract until fresh approval. Its checklist retains actual lane execution,
resumed outer-profile denial, settings-notification fields/write-receipt ordering and empty scoped
skills. Full real settings notices still fail closed by design; no native acceptance is claimed.

Red-first failures are quoted in their implementation commits. The complete repeat gate exposed
old schema fingerprints in synthetic fixtures; they were corrected without relabeling provenance.
Schema review also records both start/resume useSearchMcp additions and nullable Turn.clientTurnId.

## Fast gate and strict OpenSpec (task 4.4)

`openspec validate --all --strict`: exit 0, 18 passed, 0 failed.
`bun run check:fast`: exit 0, all applicable steps pass:

| step                  | status | time   | note                                                                             |
| --------------------- | ------ | ------ | -------------------------------------------------------------------------------- |
| format                | PASS   | 0.3s   | 1284 changed file(s)                                                             |
| lint                  | PASS   | 4.0s   | lint config changed: whole repo                                                  |
| css-motion            | SKIP   | 0.0s   | no changed CSS                                                                   |
| typecheck             | PASS   | 1.6s   | 6 project(s)                                                                     |
| tests                 | PASS   | 104.9s | talktalk, @talktalk/core, @talktalk/shell, @talktalk/protocol, @talktalk/testkit |
| tests --rerun-each 10 | PASS   | 8.6s   | 34 new/changed test file(s)                                                      |

An earlier overlapping fast run failed the testkit wide-directory reaping test. The serial
run above passed with the same code and unchanged test bounds; no unrelated test was weakened.
Only documentation and task evidence changed after the final code gates.

## Full gate and delivery (task 9.5)

`bun run check`: exit 0; all 18 steps PASS, including design:verify and every Rust gate:

| step            | status | time   | note                                                                    |
| --------------- | ------ | ------ | ----------------------------------------------------------------------- |
| format          | PASS   | 3.6s   |
| lint            | PASS   | 8.2s   |
| css-motion      | PASS   | 0.2s   |
| typecheck       | PASS   | 2.7s   | 6 project(s)                                                            |
| tests           | PASS   | 148.1s |
| knip            | PASS   | 23.4s  | ratchet, baseline in scripts/ratchet                                    |
| ratchets        | PASS   | 10.0s  | suppressions, max file lines                                            |
| typos           | PASS   | 3.4s   |
| commit messages | PASS   | 0.1s   | e8fe3bdd9c77f93b0d3f67cf6e43e52e7a447e44..HEAD                          |
| gitleaks        | PASS   | 4.5s   | gitleaks git, gitleaks dir                                              |
| boundaries      | PASS   | 14.8s  |
| openspec        | PASS   | 0.9s   |
| shell build     | PASS   | 6.3s   |
| core compile    | PASS   | 0.9s   |
| rust            | PASS   | 36.6s  | cargo fmt --check, cargo clippy, cargo nextest, cargo deny, cargo shear |
| actionlint      | PASS   | 0.7s   |
| zizmor          | PASS   | 0.4s   |
| design:verify   | PASS   | 3.1s   |

Rust used copies of installed registry/advisory caches in adapter-local node_modules/.r5-cargo,
with CARGO_TARGET_DIR in node_modules/.r5-target, CARGO_NET_OFFLINE=true and RUSTUP_AUTO_INSTALL=0.
Design dependencies were already installed under prior owner authorization; design verification
ran and was not skipped. No network executable or script was downloaded or run for these gates.

The initial full gate reported unused exports and an oversized test file, plus testkit timeouts.
Unused exports were removed; the MCP error regression joined the existing parameterized cases.
No lint, scanner, ratchet or test-timeout exemptions were added. The final full gate above passed.

`committed --config committed.toml origin/main..HEAD`: exit 0.
`bun apps/core/src/adapters/codex/run-plan.ts --check`: exit 0.
The obsolete downloaded 0.173.0 binary is absent. Temporary generation/build caches are removed;
the dedicated reviewed contract fixtures remain. Native execution has not occurred.

Final tracking: 51 of 52 tasks checked. Only 4.2 remains unchecked, by owner direction, pending
explicit approval of RUN-PLAN.md and passing real observations. Task 1.3 is locally satisfied;
CI invocation is still an integrating-change responsibility. All implementation and evidence are
committed locally; no push, force push, merge or pull request is authorized or performed.
