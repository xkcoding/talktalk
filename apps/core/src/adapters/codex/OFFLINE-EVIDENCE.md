# Offline verification and separate acceptance gates

Task 4.3 cross-review re-verification, 2026-12-11, following implementation commit `a4e9ad7`.

```text
bun test apps/core/src/adapters/codex packages/protocol/test/invariant-registry.test.ts --randomize --rerun-each 10
seed=3601372474
3870 pass
0 fail
24520 expect() calls
Ran 3870 tests across 27 files. [3.37s]
```

All owned tests and the read-only invariant-registry checks passed. Ordinary tests used memory
ports, virtual time and synthetic fixtures; they did not start a real agent or read login files.
The 73-case design matrix is enumerated in `REPLAY.md`, with every variant present and zero
forbidden outbound methods/decisions. The registry retains INV-ADAPTER-001 through 005; C8 made
no registry or same-batch integration edits.

| Evidence gate                                          | Result                                            | What it establishes                                                                          |
| ------------------------------------------------------ | ------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Owned offline tests and invariant registry             | PASS, 3870/3870 executions                        | Deterministic adapter behavior and registered invariant references                           |
| Required replay matrix                                 | PASS, 73/73 variants, zero forbidden writes       | Synthetic versioned protocol coverage; no real execution claim                               |
| Captured schema and type facts                         | PASS                                              | All 972 generated files retained, full fingerprints and pinned field shapes checked          |
| Explicit approved generator regeneration               | PASS                                              | Exact cached 0.173.0 generator, zero drift; see `SCHEMA-VERIFICATION.md`                     |
| Native extra-file negative control                     | PASS (expected exit 1)                            | Changed captured input rejected before regeneration; temporary file removed                  |
| Task 1.3 owning CI/pin-maintenance review              | REQUIRED, PENDING                                 | Lead confirms no invocation on origin/main; C16 or CI follow-up owns this deferred sub-check |
| S4 historical sandbox investigation                    | Historical PASS, one documented partial criterion | Launch recipe and external outer sandbox; configured MCP entries remain listed but disabled  |
| Exact read-only-thread/external-turn command execution | REQUIRED, UNRUN                                   | Task 4.2 must supply fresh command-item/exit/observable evidence                             |
| Post-resume outer-profile confinement                  | REQUIRED, UNRUN                                   | Fresh epoch, successful in-lane execution, denied probe and unchanged target required        |
| Other real contract observations                       | REQUIRED, UNRUN                                   | File approval, answered versus cleared, fresh login/isolation and observed approval lifetime |

The earlier S4 run used workspace-write or omitted the thread sandbox; it does not prove the
owner-approved corrected combination. Its eight approvals and historical login are not substituted
for new contract observations. No fabricated approval deadline or model self-report is accepted.

`REAL-CONTRACT.md` documents the prepared runner and missing real host/authorization. The two
schema-only invocations used the owner's limited approval; that approval is consumed and is not
permission to execute the cached binary again. Root CI wiring and a real contained host remain
owning-integration inputs. Overall change acceptance is **incomplete**, despite green offline gates.

The review corrections and their failing pre-fix assertions are recorded in `CROSS-REVIEW.md`.
The downloaded `.codex-pin-0.173.0` directory was deleted on 2026-12-11 after the offline work;
no new generator or native Codex invocation was performed. Task 1.3's integration sub-check and
task 4.2's real acceptance remain unchecked by explicit lead disposition.

## Second cross-review verification (2026-12-11)

Following implementation commit `015245b`, the exact requested command
`bun test adapters/codex --rerun-each 10` exited 0: 4,120 pass, zero fail,
seed 726542255. Including invariant-registry verification exited 0: 4,130 pass,
zero fail, seed 2906592825, across 30 test files. Replay/protocol/record verification
exited 0: 920/920 executions, 73/73 variants and zero forbidden writes.

Round-two corrections and subsequent repository gate exit codes are in `ROUND-2.md`.
The generator was not re-executed and the downloaded binary remains absent. Tasks 1.3
(manual integration sub-check) and 4.2 (real acceptance, including the new settings/skills
checklist) remain unchecked. No replay result is presented as native evidence.
