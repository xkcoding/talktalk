# Verification

verified_commit: f5508279a662cf11124ffa836e60711fa59b54ec
verified_at: 2026-12-10T20:41:32-07:00
executor: codex-cli 0.176.0
approval_posture: auto-review
verified_by: orchestrator (re-ran every check below inside the lane worktree)

## Checks

| Task | Check | Result | Evidence |
|---|---|---|---|
| 1.1 | `lead check: C0 credential states/refs/errors, INV-CRED-002/003/004 registered; owner approved credential.set transient exception` | pass | verified against packages/protocol; INV-CRED-001 wording lag recorded as deviation |
| 1.2 | `bun test apps/core/src/secrets/keychain-port.test.ts --randomize --rerun-each 10` | pass | exit 0, 0 fail (coordinator rerun) |
| 1.3 | `bun test apps/core/src/secrets/keychain-ffi.test.ts --randomize --rerun-each 10` | pass | exit 0, 0 fail (coordinator rerun) |
| 2.1 | `bun test apps/core/src/secrets/redaction.test.ts --randomize --rerun-each 10` | pass | exit 0, 0 fail (coordinator rerun) |
| 2.2 | `bun test apps/core/src/secrets/stream-redaction.test.ts --randomize --rerun-each 10` | pass | exit 0, 0 fail (coordinator rerun) |
| 2.3 | `bun test apps/core/src/secrets/paste.test.ts --randomize --rerun-each 10` | pass | exit 0, 0 fail (coordinator rerun) |
| 3.1 | `bun test apps/core/src/secrets/entitlement.test.ts --randomize --rerun-each 10` | pass | exit 0, 0 fail (coordinator rerun) |
| 3.2 | `bun test apps/core/src/secrets/injection.test.ts --randomize --rerun-each 10` | pass | exit 0, 0 fail (coordinator rerun) |
| 3.3 | `bun test apps/core/src/secrets/sink-safety.test.ts --randomize --rerun-each 10` | pass | exit 0, 0 fail (coordinator rerun) |
| 4.1 | `bash apps/core/src/secrets/native-smoke-run.sh (throwaway keychains, one-day self-signed identity)` | pass | 10/10 checks true incl. presentInItemsKeychain, absentFromDefaultSearchList, sameIdentityRebuild, changedIdentityDenied; cleanup true; search list restored |
| 4.2 | `bun test apps/core/src/secrets packages/protocol/test/invariant-registry.test.ts --randomize --rerun-each 10` | pass | exit 0 |
| 4.3 | `bun run check (full, 18 steps) + committed origin/main..HEAD` | pass | check: all green; committed exit 0 |

## Deviations from the plan

- INV-CRED-001 registry text still says refs-only; the approved credential.set exception + INV-CRED-004 govern (owner decision 2026-12-10); wording fix is a separate PR
- changed-identity probe raised a legacy file-keychain password prompt despite kSecUseAuthenticationUI fail; the owner clicked Deny. Follow-up: production must deny silently (data-protection keychain or ACL check before access)
- native smoke setup scripted (native-smoke-run.sh) instead of the manual GUI steps, owner-approved 2026-12-10
- gitleaks allowlist scoped to apps/core/src/secrets/corpus.ts lines containing 'synthetic' (coordinator)
- branch rebased onto origin/main by the coordinator; knip.jsonc entry lists merged with C2's
