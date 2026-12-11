# C3 acceptance evidence after round 2

Stage: 06. Change: `credentials-keychain`. This is owned-component evidence;
C7/C11/C14/C16 runtime composition is not claimed. Native smoke is **unrun** and
assigned to coordinator acceptance by the owner's 2026-12-10 clarification.
Task 4.1 stays unticked. The lane must not run it or wait for resources.

Task 1.1 uses the approved C0 `credential.set` exception plus INV-CRED-004.
Commit `6b4c677` records that INV-CRED-001 registry wording is not yet synced.
The coordinator owns the separate wording change. Round 2 explicitly authorizes
the `knip.jsonc` native entry declarations; the zero ratchet baseline is unchanged.

## Corpus and sinks (task 3.3)

Verification: `bun test apps/core/src/secrets/sink-safety.test.ts --randomize --rerun-each 10 > log; echo $?`.
Result: **320 pass, 0 fail, exit 0** (seed 3278600146).

| Measure                                        | Result per corpus run                                            |
| ---------------------------------------------- | ---------------------------------------------------------------- |
| Pattern recall                                 | 46/46                                                            |
| Exact-value recall                             | 3/3                                                              |
| False negatives                                | 0/49                                                             |
| Benign false positives                         | 0/9                                                              |
| Every two-part byte split, including endpoints | 1827 positions                                                   |
| Every two-part string delta split              | 1811 positions                                                   |
| Sink families                                  | 17                                                               |
| Text + nested JSON canary cases across sinks   | 1666/1666                                                        |
| Benign cases across sinks                      | 153/153                                                          |
| Byte-at-a-time stdout/stderr/message streams   | 147/147                                                          |
| File/argv/log/general-wire negative controls   | 4/4 detect real sink output with omitted exact registration      |
| Foreign-login negative control                 | 1/1 detects a real scoped-gate bypass into the in-memory backend |

The `credentials-v3` corpus adds camelCase/kebab keys, compound operators,
quoted subscripts and CLI flags to the prior env/JSON/header/quote cases.
Every corpus case runs exhaustive byte and delta splits. Additional shared-label
and exact-overlap fuzz remains active. Parsed-object tests cover camelCase/kebab
keys. These counts measure declared synthetic cases, not arbitrary encodings.

Negative controls run production sink/adapter paths against memory fakes, without
foreign app data, native Keychain or network access. Normal foreign-service reads
are denied before storage. End/cancel releases stream IDs. At the size cap, PEM
lookbehind never re-enters the scanner; output resumes only after the END line.

Historical exposure remains **13 credential items**: 10 paste blocks, 2 inline
messages and 1 CLI row, from the signed baseline. These are historical context,
not the denominator for synthetic recall and not a universal detection claim.

## Round 2 review dispositions

| Item | Commit    | Red evidence and correction                                                                                                               |
| ---- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | `c4b19c0` | 43 text/data/split failures, including Expected false / Received true; shared syntax grammar and 15 new corpus cases                      |
| 2    | `443b1f7` | Eight write/paste failures, including Expected true / Received false at the confirmation-aware gate; owner context required and forwarded |
| 3    | `c286369` | Ratchet exit 1, knip findings 0 to 11; seven dead exports removed, native entries registered with removal owners; ratchet now exit 0      |
| 4    | `acc94fc` | Expected false / Received true for a replayed credential tail; discarded lookbehind is detection-only and recovery waits for EOL          |

Every item has a separate commit quoting its failing-before evidence. Original
round 1 fixes and mutation controls remain in history and are included in the
current suites. No reviewer item was rejected.

Native placement, CRUD, denied access, signing identity and cleanup remain
**unrun**. The coordinator must prove the synthetic item is in
`items.keychain-db` and absent from the default search list. See `NATIVE-SMOKE.md`.

## Task verification (task 4.2)

Every executable task was run as `cmd > log 2>&1; echo $?`; every exit code below
is the command's own status. All test commands use `--randomize --rerun-each 10`.
Paths are under `apps/core/src/secrets/` unless marked otherwise.

| Task | Target                                                                | Pass | Fail | Exit |
| ---- | --------------------------------------------------------------------- | ---- | ---- | ---- |
| 1.1  | `packages/protocol/test/secrets.test.ts + invariant-registry.test.ts` | 70   | 0    | 0    |
| 1.2  | `keychain-port.test.ts`                                               | 130  | 0    | 0    |
| 1.3  | `keychain-ffi.test.ts`                                                | 170  | 0    | 0    |
| 2.1  | `redaction.test.ts`                                                   | 800  | 0    | 0    |
| 2.2  | `stream-redaction.test.ts`                                            | 1530 | 0    | 0    |
| 2.3  | `paste.test.ts`                                                       | 100  | 0    | 0    |
| 3.1  | `entitlement.test.ts`                                                 | 350  | 0    | 0    |
| 3.2  | `injection.test.ts`                                                   | 110  | 0    | 0    |
| 3.3  | `sink-safety.test.ts`                                                 | 320  | 0    | 0    |

Full command: `bun test apps/core/src/secrets packages/protocol/test/invariant-registry.test.ts --randomize --rerun-each 10 > log; echo $?`.
Result: **3520 pass, 0 fail, exit 0**, 1398610 assertions across nine files,
seed 560057830. Read-only C3 invariant consistency passes; no shared registry
wording/schema edit was made. Native smoke remains unrun and coordinator-owned.
Task 1.1's executable check supports the already recorded manual owner exception.

## Repository gate status (task 4.3 remains incomplete)

All four commands were run as `cmd > log 2>&1; echo $?`:

| Command                                               | Exit | Result                                                                  |
| ----------------------------------------------------- | ---- | ----------------------------------------------------------------------- |
| `openspec validate --all --strict`                    | 0    | 17 passed, 0 failed                                                     |
| `bun run ratchet`                                     | 0    | Suppressions, oversized files and knip findings: 0, unchanged baselines |
| `committed --config committed.toml origin/main..HEAD` | 0    | Branch commit-message validation passes                                 |
| `bun run check:fast`                                  | 1    | Missing shared core test preload; task 4.3 stays unchecked              |

Final fast-gate summary on the authorized tree, with local loopback listeners
permitted and all test isolation guards enabled:

| Step                  | Status | Scope                                        |
| --------------------- | ------ | -------------------------------------------- |
| format                | PASS   | 33 changed files                             |
| lint                  | PASS   | 25 source/test files                         |
| css-motion            | SKIP   | No changed CSS                               |
| typecheck             | PASS   | 6 affected projects                          |
| tests                 | FAIL   | Test-root guard: apps/core lacks bunfig.toml |
| tests --rerun-each 10 | PASS   | 8 new/changed test files                     |

The root knip configuration change expands the affected test scope to testkit.
Its existing test-root guard fails with Expected `[]`, Received `["apps/core"]`.
The shared `apps/core/bunfig.toml` already exists on `origin/main` at `0c68779`,
but is absent from this lane's history. A minimal local preload draft made the
full fast gate pass; native smoke was never invoked. Sandbox-only loopback failure
was resolved by running the identical gate with local listeners permitted.

Automatic approval review rejected staging `apps/core/bunfig.toml` because it is
outside the secrets/knip scope and was classified under shared-file restrictions.
Owner approval to restore the exact main-branch config is pending. The unapproved
draft was removed so the committed lane stays clean. No gate, ignore rule, hook
or ratchet baseline was weakened to work around the rejection. Task 4.3 and the
round 2 goal are not complete; task 4.1 remains separately coordinator-owned.
