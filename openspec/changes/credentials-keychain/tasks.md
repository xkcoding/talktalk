# Tasks

Implementation and verification record under owner step-05 sign-off and the approved C0 exception below. All new source, tests, corpus, local runners and documentation stay in `apps/core/src/secrets/**`; registry/schema changes belong to C0. Referenced future test paths are not evidence that tests already exist or ran.

Ordinary tests inject an in-memory Keychain before any FFI load, use the isolation preload, deterministic clock/scheduler/IDs, and synthetic sentinels only. No real Keychain/CLI/network, wall-clock waits, retries or module mocks (ADR 0003 §2.4). No historical secret data is imported.

## 1. References and Keychain port

- [x] 1.1 Confirm protocol credential states/refs/errors and C0's INV-CRED-001 clarification plus INV-CRED-002/003/004 registration; manual: lead checks merged interfaces and owner acceptance of the dedicated transient secret paths; no shared-file edit in C3.
- [x] 1.2 Implement the opaque value handle, app-scoped Keychain port and in-memory fake with stable refs, replace/reconcile, denial/absence/uncertainty categories; document the API locally. Verify: `bun test apps/core/src/secrets/keychain-port.test.ts --randomize --rerun-each 10`.
- [x] 1.3 Implement lazy Security.framework FFI behind that port, native resource release and error conversion; add fake-native failure tests without loading native Keychain in default tests. Verify: `bun test apps/core/src/secrets/keychain-ffi.test.ts --randomize --rerun-each 10`.

## 2. Redaction and owner input

- [x] 2.1 Implement versioned pattern and exact-value redaction with overlap/idempotence/unsafe-key handling; add synthetic secret and benign corpus plus sink coverage documentation. Verify: `bun test apps/core/src/secrets/redaction.test.ts --randomize --rerun-each 10`.
- [x] 2.2 Implement bounded logical-stream redaction for deltas/stdout/stderr, every byte split, UTF-8 boundaries, incomplete EOF and malformed input; prove no raw suffix escapes. Verify: `bun test apps/core/src/secrets/stream-redaction.test.ts --randomize --rerun-each 10`.
- [x] 2.3 Implement paste detection and ephemeral save-offer state, explicit confirmed Keychain save, cancel/timeout/disconnect disposal and local-only false-positive inspection; test that persisted messages are always redacted. Verify: `bun test apps/core/src/secrets/paste.test.ts --randomize --rerun-each 10`.

## 3. Entitlements and forward injection

- [x] 3.1 Implement the versioned template entitlement gate, safe unique env names, reserved-name rejection and all-or-nothing value resolution; add revocation and scope-mismatch tests. Verify: `bun test apps/core/src/secrets/entitlement.test.ts --randomize --rerun-each 10`.
- [x] 3.2 Implement the one-use memory-only handoff API and injected pre-spawn fence/redactor-registration contract; test successful, partial, revoked, host-loss and verification-purpose cases with fake hosts/sinks. Document C7/C11 integration obligations without editing their files. Verify: `bun test apps/core/src/secrets/injection.test.ts --randomize --rerun-each 10`.
- [x] 3.3 Verify all declared sink families with synthetic canaries and negative controls for file/argv/log/general-wire leaks and foreign-login reads; produce corpus recall/false-positive counts. Verify: `bun test apps/core/src/secrets/sink-safety.test.ts --randomize --rerun-each 10`.

## 4. Integration and delivery gates

- [ ] 4.1 Add a local opt-in native smoke runner and document setup/cleanup under secrets; manual: after explicit owner permission, use only a dedicated throwaway test Keychain and synthetic value to verify create/read/replace/delete plus denied access and signing-identity behaviour, save redacted evidence, and clean the test resources. Never use the login keychain; default tests must not invoke the runner.
- [x] 4.2 Run the full owned test set and read-only invariant consistency check; verify: `bun test apps/core/src/secrets packages/protocol/test/invariant-registry.test.ts --randomize --rerun-each 10`. Report native smoke separately as passed/failed/unrun.
- [x] 4.3 Run final repository gates and attach their summaries; verify: `openspec validate --all --strict`, `bun run check`, `bun run check:fast`, `bun run ratchet` and `committed --config committed.toml origin/main..HEAD`. A red repository gate is not done. Per the owner decision below, this lane completes 4.3 with repository-gate evidence; full native acceptance remains with the coordinator under unticked task 4.1.


## Owner clarification (2026-12-10)

- Task 1.1 is allowed on the approved C0 `credential.set` exception plus INV-CRED-004. Commit `e8d5b64` (rebased from `6b4c677`) records that INV-CRED-001 registry wording is not yet synced. This lane must not edit shared C0 files; the coordinator owns the separate wording fix.
- Do not run task 4.1's real Keychain smoke in this lane and do not wait for test resources. Commit the prepared opt-in runner and handoff instructions, but leave 4.1 unticked. The coordinator runs it at acceptance using throwaway keychains and records the native evidence and cleanup.
- Finish and commit every other task, including 4.3, and leave this lane clean. Green repository gates complete the lane delivery, not the coordinator's outstanding native acceptance.

## Security review rework

The independent review reopened the affected implementation and verification tasks.
All ten review items now have separate fix/test commits with regression evidence.
Each reopened task was reverified and its checkbox restored in its own commit.
See `apps/core/src/secrets/ACCEPTANCE.md` for current counts and gate exit codes.
Task 4.1 remains coordinator-owned and must not run in this lane.


## Round 2 re-review

Reopened tasks 1.2, 2.1, 2.2, 2.3, 3.3, 4.2 and 4.3 for recall,
write authorization and repository ratchet regressions. The owner explicitly
allows `knip.jsonc` entries for opt-in native/C16 wiring, with removal ownership.
Restore ticks only after verification; task 4.1 remains unchecked and unrun.


Round 2 verification passed all owned task commands, OpenSpec strict, ratchet
and branch commit-message checks. The earlier shared-preload blocker was resolved
by the coordinator rebasing onto origin/main, which already includes C1's config
and C2. This lane must not commit shared config.

## Post-rebase full-gate repair

The coordinator requires `bun run check`, not only the fast gate. Public protocol
imports and the storage/entitlement type cycle are repaired in separate commits.
Task 4.3 is verified: the full gate, ratchet, OpenSpec strict and branch
commit-message validation all exit 0. The fast gate also exits 0. Evidence is
recorded in ACCEPTANCE.md. Task 4.1 stays coordinator-owned and unrun.


## Routing-key regression

Reopened 2.1, 2.2, 3.3, 4.2 and 4.3 for the camelCase bare-key false positive.
Routing and benign key fields must survive text, parsed frames, sinks and stream
splits unchanged; explicit secret-key words and uppercase env names stay masked.
Restore each tick only after its verification. Task 4.1 remains unchecked.


Routing-key follow-up verification is complete: 2.1, 2.2 and 3.3 pass their own
ten-repeat commands; 4.2 passes 3910 tests. Full check, fast check, ratchet,
OpenSpec strict and branch commit-message validation all exit 0. Task 4.3 is
restored; only coordinator-owned native acceptance task 4.1 remains unchecked.
