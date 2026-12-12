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
