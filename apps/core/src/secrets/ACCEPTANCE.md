# C3 acceptance evidence after routing-key regression repair

Stage: 06. Change: `credentials-keychain`. This is owned-component evidence;
C7/C11/C14/C16 runtime composition is not claimed. Native smoke is **unrun** and
assigned to coordinator acceptance by the owner's 2026-12-10 clarification.
Task 4.1 stays unticked. The lane must not run it or wait for resources.

Task 1.1 uses the approved C0 `credential.set` exception plus INV-CRED-004.
Commit `e8d5b64` (rebased from `6b4c677`) records that INV-CRED-001 registry wording is not yet synced.
The coordinator owns the separate wording change. Round 2 explicitly authorizes
the `knip.jsonc` native entry declarations; the zero ratchet baseline is unchanged.

## Corpus and sinks (task 3.3)

Verification: `bun test apps/core/src/secrets/sink-safety.test.ts --randomize --rerun-each 10 > log; echo $?`.
Result: **330 pass, 0 fail, exit 0** (seed 40673482).

| Measure                                        | Result per corpus run                                            |
| ---------------------------------------------- | ---------------------------------------------------------------- |
| Pattern recall                                 | 46/46                                                            |
| Exact-value recall                             | 3/3                                                              |
| False negatives                                | 0/49                                                             |
| Benign text false positives                    | 0/18                                                             |
| Every two-part byte split, including endpoints | 1827 positions                                                   |
| Every two-part string delta split              | 1811 positions                                                   |
| Sink families                                  | 17                                                               |
| Text + nested JSON canary cases across sinks   | 1666/1666                                                        |
| Benign text cases across sinks                 | 306/306                                                          |
| Byte-at-a-time stdout/stderr/message streams   | 147/147                                                          |
| File/argv/log/general-wire negative controls   | 4/4 detect real sink output with omitted exact registration      |
| Foreign-login negative control                 | 1/1 detects a real scoped-gate bypass into the in-memory backend |

The `credentials-v4` corpus preserves all eight benign camelCase key names and a
requestKey/dedupeKey/serialKey frame. The parsed frame passes unchanged through
all 17 sinks (17/17); its serialized form and the eight assignments survive every
byte split. Explicit secret-key words and SCREAMING_SNAKE `_KEY` names remain
masked. The corpus retains camelCase/kebab secret keys, compound operators,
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
| 1    | `dbcbba5` | 43 text/data/split failures, including Expected false / Received true; shared syntax grammar and 15 new corpus cases                      |
| 2    | `30b410d` | Eight write/paste failures, including Expected true / Received false at the confirmation-aware gate; owner context required and forwarded |
| 3    | `c2f6715` | Ratchet exit 1, knip findings 0 to 11; seven dead exports removed, native entries registered with removal owners; ratchet now exit 0      |
| 4    | `c17e42e` | Expected false / Received true for a replayed credential tail; discarded lookbehind is detection-only and recovery waits for EOL          |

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
| 2.1  | `redaction.test.ts`                                                   | 970  | 0    | 0    |
| 2.2  | `stream-redaction.test.ts`                                            | 1740 | 0    | 0    |
| 2.3  | `paste.test.ts`                                                       | 100  | 0    | 0    |
| 3.1  | `entitlement.test.ts`                                                 | 350  | 0    | 0    |
| 3.2  | `injection.test.ts`                                                   | 110  | 0    | 0    |
| 3.3  | `sink-safety.test.ts`                                                 | 330  | 0    | 0    |

Full command: `bun test apps/core/src/secrets packages/protocol/test/invariant-registry.test.ts --randomize --rerun-each 10 > log; echo $?`.
Result: **3910 pass, 0 fail, exit 0**, 1669360 assertions across nine files,
seed 63071559 (rerun after the routing-key grammar repair). Read-only C3 invariant consistency passes; no shared registry
wording/schema edit was made. Native smoke remains unrun and coordinator-owned.
Task 1.1's executable check supports the already recorded manual owner exception.

## Routing-key regression repair

- `194926d`: the new text/data/stream/sink controls first produced 22 failures,
  including `{code: "unsafe_identity", ok: false}` for the benign routing frame.
  The generic key suffix now applies only to uppercase env names. Explicit
  api/private/secret/access/signing key labels remain sensitive. Task 2.1 repeated
  ten times passes 970 tests; positive text/data controls protect those secret labels.
- Stream regression: every byte split of the benign key assignments and serialized frame
  passes unchanged. Shared-label secret split fuzz includes the new explicit key
  variants. Task 2.2 repeated ten times passes 1740 tests.
- `5835dfc`: parsed benign frames traverse all 17 real sink adapters unchanged.
  Task 3.3 repeated ten times passes 330 tests. No native API was invoked.

The grammar change preserves the structural-identity refusal rule: an actual
secret in requestKey still cannot be forwarded with a changed routing identity.
The optional new assignment syntaxes were not added in this focused repair.

## Post-rebase structural fixes

The coordinator rebased this branch onto `origin/main`, bringing in C1's shared
core preload and C2, and retained both knip entry lists. This lane did not commit
shared config. The previous preload approval blocker is resolved by that rebase.

- `1ceb176`: replace every deep relative protocol import under secrets with the
  public `@talktalk/protocol` package entry. All needed IDs, `isIdOf` and `Scheduler`
  are exported; no protocol-package edit was needed. The pre-fix import audit
  exited 1 for three files; the final audit and typecheck exit 0. The three affected
  suites repeated ten times passed 580 tests.
- `23b8277`: extract reference, binding, lane-request and confirmation contracts into
  `credential-context.ts`. The existing boundary gate failed before this change:
  `no-circular: entitlement.ts -> keychain-port.ts -> entitlement.ts` (exit 1).
  After extraction it exits 0. Four authorization/handoff/paste suites repeated
  ten times pass 690 tests. A leftover unused import caught by lint/typecheck during
  extraction was removed before committing; the final full gate is green.

## Final repository gates (task 4.3)

Each command was rerun after the routing-key repair as `cmd > log 2>&1; echo $?`,
reporting its own exit status. Full check reports 17 PASS and design SKIP because
`design/node_modules` is absent. The fast gate also exits 0. Branch commit-message
validation is repeated after the evidence commit so it includes the final HEAD.
Local logs are in `node_modules/.cache/r4-{full,fast,ratchet,openspec,committed}.log`.

| Command                                               | Exit | Result                                                |
| ----------------------------------------------------- | ---- | ----------------------------------------------------- |
| `bun run check`                                       | 0    | Full repository gate: 17 PASS, design SKIP            |
| `bun run ratchet`                                     | 0    | Suppressions, oversized files and knip findings all 0 |
| `openspec validate --all --strict`                    | 0    | 17 passed, 0 failed                                   |
| `committed --config committed.toml origin/main..HEAD` | 0    | Branch commit messages valid                          |
| `bun run check:fast`                                  | 0    | All applicable fast gates pass                        |

Full gate summary:

| Step            | Status                            |
| --------------- | --------------------------------- |
| format          | PASS                              |
| lint            | PASS                              |
| css-motion      | PASS                              |
| typecheck       | PASS                              |
| tests           | PASS                              |
| knip            | PASS                              |
| ratchets        | PASS                              |
| typos           | PASS                              |
| commit messages | PASS                              |
| gitleaks        | PASS                              |
| boundaries      | PASS                              |
| openspec        | PASS                              |
| shell build     | PASS                              |
| core compile    | PASS                              |
| rust            | PASS                              |
| actionlint      | PASS                              |
| zizmor          | PASS                              |
| design          | SKIP: design/node_modules missing |

Rust includes fmt, clippy, nextest, deny and shear. Design verification was not
executed; the standard gate reports this dependency-based skip. No gate or hook
was bypassed, and the ratchet baselines were not changed. Local loopback listeners
were permitted for the ordinary isolated test suite; native smoke was not run.

Fast gate summary required by AGENTS.md:

| Step                  | Status | Scope                                    |
| --------------------- | ------ | ---------------------------------------- |
| format                | PASS   | 34 changed files                         |
| lint                  | PASS   | 26 source/test files                     |
| css-motion            | SKIP   | No changed CSS                           |
| typecheck             | PASS   | 6 affected projects                      |
| tests                 | PASS   | talktalk, core, shell, protocol, testkit |
| tests --rerun-each 10 | PASS   | 8 new/changed test files                 |

Task 4.3 is complete under the owner's lane boundary: **11/12 tasks checked**.
Only task 4.1 stays unchecked for coordinator native acceptance. No shared config,
protocol-package source, native smoke, push, merge or PR action was performed in
this routing-key follow-up.
