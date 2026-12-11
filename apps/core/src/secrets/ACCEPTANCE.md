# C3 acceptance evidence

Stage: 06. Change: `credentials-keychain`. This is owned-component evidence;
C7/C11/C14/C16 runtime composition is not claimed. Native smoke is **unrun** and
assigned to coordinator acceptance by the owner's 2026-12-10 clarification. This
lane must not run it or wait for resources. Task 4.1 stays unticked; repository
gate completion under task 4.3 does not claim full native acceptance.

## Corpus and sinks (task 3.3)

Command: `bun test apps/core/src/secrets/sink-safety.test.ts
apps/core/src/secrets/stream-redaction.test.ts --randomize --rerun-each 10`.

| Measure                                               | Result per corpus run                                                     |
| ----------------------------------------------------- | ------------------------------------------------------------------------- |
| Pattern recall                                        | 14/14                                                                     |
| Exact-value recall                                    | 2/2                                                                       |
| False negatives                                       | 0/16                                                                      |
| Benign false positives                                | 0/9                                                                       |
| Every two-part byte split, including endpoints        | 601 positions                                                             |
| Every two-part string delta split                     | 585 positions                                                             |
| Sink families                                         | 17                                                                        |
| Text + nested JSON canary cases across sinks          | 544/544                                                                   |
| Benign cases across sinks                             | 153/153                                                                   |
| Byte-at-a-time stdout/stderr/message streams          | 48/48                                                                     |
| File/argv/log/general-wire negative controls          | 4/4 detect deliberately raw canaries                                      |
| Foreign-login negative control                        | 1/1 detects a synthetic forbidden-access event; no foreign read performed |
| Revoked + verification prepare attempts in sink suite | 2/2 refused, zero Keychain reads                                          |

The separate entitlement suite exercises 31 rejection test cases (33 requests) (scope,
reserved env, duplicates, verification, missing authority and partial resolution).
The injection suite checks revocation before transfer/before spawn/after spawn,
host failure before/after possible spawn, missing fence, wrong ACK and one-use
consumption. Its tests assert zero unauthorized spawns and retain redactors for
unknown outcomes. The native framework remains unloaded in all these suites.

Combined stream/sink command: 720 pass, 0 fail over ten randomized repetitions.
`check:fast` includes format, lint, types, affected tests and repeated changed tests.
The final gate summary is recorded separately at task 4.3.

A sink conformance test exposed a pattern-context/lookbehind interaction: with a
long unrelated exact registration, a header could be emitted before its token.
The pre-fix run failed all three logical-stream sink cases with
`expect(noCanaries(f.records)).toBe(true)` receiving `false`. The fix retains each
pattern's recognition context until the complete match can be emitted. Regression
cases cover every declared pattern while an unrelated longer exact value is active.
No scope or detection target was narrowed.

Historical exposure is **13 credential items** (10 paste blocks, 2 inline messages,
1 CLI row), from the change's signed baseline. That is context, not the synthetic
recall denominator or a claim that all possible secrets can be detected. The tests
cover the declared v1 formats and registered exact values, not arbitrary encodings.

## Full owned suite and invariant consistency (task 4.2)

Command: `bun test apps/core/src/secrets
packages/protocol/test/invariant-registry.test.ts --randomize --rerun-each 10`.

Result: **1700 pass, 0 fail**, 92,940 assertions across 9 files, seed 2650504287.
All four C3 invariant IDs have named tests. The shared registry consistency check
passes; 104 invariants owned by other active changes remain pending under C0's
approved rule. No registry/schema/shared-file edits were made here.

Native smoke: **unrun; coordinator-owned**. The opt-in runner and setup/cleanup
instructions are committed for acceptance outside this lane. No native evidence
is claimed. The earlier no-flags check exited 2 without native access; the runner
was not executed during this owner-directed follow-up. Passing this offline suite
does not establish native ACL/signing behavior or satisfy task 4.1.

## Final repository gates (task 4.3)

The current owned suite, including a final-audit cleanup regression, passes:
**1710 pass, 0 fail**, 92,990 assertions across 9 files, seed 1602391891.
`openspec validate --all --strict`: 17 passed, 0 failed. `bun run check:fast`:
all applicable steps pass (summary below). Native smoke was not run. The coordinator
owns task 4.1's throwaway-keychain CRUD/ACL/signing checks and redacted evidence.

| check:fast step       | status | scope                    |
| --------------------- | ------ | ------------------------ |
| format                | PASS   | 28 changed files         |
| lint                  | PASS   | 24 source/test files     |
| css-motion            | SKIP   | no changed CSS           |
| typecheck             | PASS   | 1 affected project       |
| tests                 | PASS   | core package             |
| tests --rerun-each 10 | PASS   | 8 new/changed test files |

Final audit found that a throwing host cleanup callback could escape the otherwise
safe injection result. The pre-fix regression failed `expect(...).not.toThrow()`
with a synthetic host diagnostic. `InjectionProtection.closeStreams()` now returns
false without propagating that diagnostic, retains outstanding cleanup callbacks
and core masks, and returns true only when closure succeeds. Consumers must check
this return value; false is not evidence of stream closure. This correction and its
regression are included in the task 4.3 commit, with no amendments to earlier commits.

Owner-authorized deviation: task 4.3 completes on repository checks even though
native task 4.1 remains unchecked for coordinator acceptance. No native acceptance
is inferred from the green tests. Task 1.1's approved protocol exception and unsynced
INV-CRED-001 registry text remain recorded in commit `6b4c677`; shared C0 files were
not changed. `NATIVE-SMOKE.md` supplies the coordinator's setup, checks and cleanup.
