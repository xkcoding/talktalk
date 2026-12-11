# C3 acceptance evidence after security review

Stage: 06. Change: `credentials-keychain`. This is owned-component evidence;
C7/C11/C14/C16 runtime composition is not claimed. Native smoke is **unrun** and
assigned to coordinator acceptance by the owner's 2026-12-10 clarification.
Task 4.1 stays unticked. The lane must not run it or wait for resources.

Task 1.1 uses the approved C0 `credential.set` exception plus INV-CRED-004.
Commit `6b4c677` records that INV-CRED-001 registry wording is not yet synced.
The coordinator owns that separate wording change. No shared C0 file was edited
in this security-review rework.

## Corpus and sinks (task 3.3)

Verification: `bun test apps/core/src/secrets/sink-safety.test.ts --randomize --rerun-each 10`.
Result: **320 pass, 0 fail, exit 0** (seed 4083093349).

| Measure                                        | Result per corpus run                                            |
| ---------------------------------------------- | ---------------------------------------------------------------- |
| Pattern recall                                 | 31/31                                                            |
| Exact-value recall                             | 3/3                                                              |
| False negatives                                | 0/34                                                             |
| Benign false positives                         | 0/9                                                              |
| Every two-part byte split, including endpoints | 1331 positions                                                   |
| Every two-part string delta split              | 1315 positions                                                   |
| Sink families                                  | 17                                                               |
| Text + nested JSON canary cases across sinks   | 1156/1156                                                        |
| Benign cases across sinks                      | 153/153                                                          |
| Byte-at-a-time stdout/stderr/message streams   | 102/102                                                          |
| File/argv/log/general-wire negative controls   | 4/4 detect real sink output with omitted exact registration      |
| Foreign-login negative control                 | 1/1 detects a real scoped-gate bypass into the in-memory backend |

The `credentials-v2` corpus covers env suffixes, JSON-quoted keys, arbitrary auth
schemes, compact labels, escaped/incomplete quotes and exact values overlapping
pattern labels. Every corpus case runs through exhaustive byte and delta splits.
An additional split fuzz covers every shared assignment label and overlapping
exact prefix. These counts are bounded synthetic recall, not universal detection
or a claim about arbitrary encodings or historical data.

Negative controls now exercise production sink/adapter paths. They do not read
foreign apps, native Keychain, files or networks. The foreign negative control
bypasses only the scoped wrapper around the memory fake. Normal foreign-service
requests are denied before storage. Terminal stream IDs are reclaimed; 128
sequential end/cancel streams pass. Oversize candidates emit a mask and safe size
notice, discard through EOL (PEM through END), and resume subsequent content.

## Independent review dispositions

Each review item has its own commit with pre-fix or mutation failure evidence.
The mutations were restored before verification and commit. All ten items were
accepted; items 8 and 9 required stronger tests because the production checks
already existed.

| Item | Commit    | Verified change                                                           |
| ---- | --------- | ------------------------------------------------------------------------- |
| 1    | `48d0d2f` | Complete assignment/header values, env suffixes, JSON and quote handling  |
| 2    | `85668f3` | Shared grammar for partial streaming labels and exhaustive splits         |
| 3    | `99215d4` | Fixed-point cutoff adjustment for overlapping exact values                |
| 4    | `3c046ac` | Refused after a granted spawn fence becomes unknown; masks remain         |
| 5    | `16ecb75` | Immutable read context for current authorization; metadata-only reconcile |
| 6    | `6a98fe4` | Geometric scan scheduling, cap continuation, end/cancel ID release        |
| 7    | `76f36e9` | Query-content assertions and independent native placement checks          |
| 8    | `82308f2` | Template ID, mandate ID and ref/env remap mutation tests                  |
| 9    | `a2a38b8` | Revocation before transfer forbids registration as well as spawn          |
| 10   | `c57d987` | Expanded shared corpus and real-path negative controls                    |

Native placement checks are prepared, **not executed**: the coordinator must prove
the synthetic item exists in `items.keychain-db` and is absent from the default
search list, alongside CRUD, denied access, signing identity and cleanup. See
`NATIVE-SMOKE.md`. Offline tests do not establish native ACL/signing behavior.

## Task verification and invariant consistency (task 4.2)

Each executable task command was rerun with `--randomize --rerun-each 10`.
Paths below are under `apps/core/src/secrets/` unless noted.

| Task | Verification target                                                                        | Pass | Fail | Exit |
| ---- | ------------------------------------------------------------------------------------------ | ---- | ---- | ---- |
| 1.1  | `packages/protocol/test/secrets.test.ts packages/protocol/test/invariant-registry.test.ts` | 70   | 0    | 0    |
| 1.2  | `keychain-port.test.ts`                                                                    | 70   | 0    | 0    |
| 1.3  | `keychain-ffi.test.ts`                                                                     | 170  | 0    | 0    |
| 2.1  | `redaction.test.ts`                                                                        | 580  | 0    | 0    |
| 2.2  | `stream-redaction.test.ts`                                                                 | 1020 | 0    | 0    |
| 2.3  | `paste.test.ts`                                                                            | 80   | 0    | 0    |
| 3.1  | `entitlement.test.ts`                                                                      | 350  | 0    | 0    |
| 3.2  | `injection.test.ts`                                                                        | 110  | 0    | 0    |
| 3.3  | `sink-safety.test.ts`                                                                      | 320  | 0    | 0    |

Full command: `bun test apps/core/src/secrets packages/protocol/test/invariant-registry.test.ts --randomize --rerun-each 10`.
Result: **2710 pass, 0 fail, exit 0**, 874160 assertions across nine files,
seed 141505416. All four C3 invariants have named tests; the read-only registry
consistency check passes. Other active changes' pending invariants remain outside
this lane. No shared registry/schema edits were made.

Task 1.1's row is supporting protocol/registry evidence; owner authorization and
the approved wording exception remain its manual gate. Task 4.1 is **unrun**, with
no native smoke evidence. Full native acceptance belongs to the coordinator.

## Final repository gates (task 4.3)

`openspec validate --all --strict`: **17 passed, 0 failed, exit 0**.
`bun run check:fast`: **exit 0**, all applicable gates green:

| Step                  | Status | Scope                    |
| --------------------- | ------ | ------------------------ |
| format                | PASS   | 32 changed files         |
| lint                  | PASS   | 25 source/test files     |
| css-motion            | SKIP   | No changed CSS           |
| typecheck             | PASS   | 2 affected projects      |
| tests                 | PASS   | talktalk, @talktalk/core |
| tests --rerun-each 10 | PASS   | 8 new/changed test files |

The first review gate run caught TS4111 in new query dictionary assertions.
Commit `804c1ef` uses index access as required by the project configuration;
the subsequent full fast gate passes. Hooks remain enabled. All review fixes
quote their regression failures in their commit bodies.

Owner-authorized delivery deviation: complete the lane goal with **11/12 tasks**,
leaving only native task 4.1 unchecked for coordinator acceptance. No native
Keychain smoke, push, merge or PR was performed. Native placement, ACL/signing
and cleanup still need coordinator evidence. No shared C0 files were changed.
