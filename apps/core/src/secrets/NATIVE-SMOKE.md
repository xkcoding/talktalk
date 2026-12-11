# Opt-in native smoke (task 4.1)

Status: **unrun; coordinator-owned acceptance**. Owner decision (2026-12-10):
**do not run real Keychain smoke in the credentials-keychain lane, and do not wait
for resources here**. Task 4.1 stays unticked. The coordinator prepares the throwaway
resources and runs the following procedure in its acceptance checkout. Committing
this runner is a handoff, not native verification or authorization to run it here.

Default `bun test` never imports the runner or loads Keychain.
The runner without its flags only prints this prerequisite and exits 2. Building
or typechecking it is not evidence of native behavior.

## One-command run (owner-approved 2026-12-10)

`bash apps/core/src/secrets/native-smoke-run.sh` replaces the manual setup below. It creates the two
throwaway keychains with a random in-memory password, generates a one-day self-signed code-signing
identity with `/usr/bin/openssl`, imports it into the signing keychain only (the PEM/P12 files are
deleted right after import), pre-authorizes `/usr/bin/codesign`, runs the runner, and on exit deletes
both keychains and restores the user keychain search list. During the run only the signing keychain
is added to the search list (codesign cannot find an identity in an unlisted keychain); the items
keychain stays out of it, so `absentFromDefaultSearchList` still proves the item scope.

Known behaviour: the changed-identity probe triggers a legacy file-keychain password prompt despite
the UI-fail flag; the owner must click **Deny** (never type a password). First run 2026-12-10:
all ten checks and cleanup passed.

## Coordinator acceptance setup (manual alternative)

At acceptance, confirm authorization for use **and deletion** of the two
throwaway keychains below. They must contain no personal or production material.
No login keychain, existing development identity, agent login or foreign app data
is permitted. No change to the user's default keychain or search list is authorized
by this runner. If the platform requires one, stop and ask rather than modifying it.

Using Keychain Access, create two disposable file-based keychains saved at these
paths **inside the acceptance checkout** (create the parent directory first):

- `node_modules/.cache/c3-native-smoke-resources/items.keychain-db`: empty, unlocked.
- `node_modules/.cache/c3-native-smoke-resources/signing.keychain-db`: unlocked,
  containing one disposable self-signed code-signing identity and its private key.

Use Certificate Assistant to create the identity with code-signing usage in that
throwaway signing keychain. Authorize `/usr/bin/codesign` to use that key for this
smoke. Obtain the certificate's SHA-1 fingerprint from its details (40 hex digits,
no colons). The fingerprint is public; never send passwords or private keys in chat.
Do not export the private key or place it in a PEM/P12 file. Keychain passwords
remain owner-managed; the runner does not take or store them. Coordinator setup may need
Keychain Access UI confirmation; the agent must not improvise a credential import.

The coordinator runs this command only at the authorized acceptance step, replacing
the fingerprint only:

```sh
bun apps/core/src/secrets/native-smoke.ts --run --dedicated-test-resources --identity=<40-hex-fingerprint>
```

## What it does

1. Resolve the two exact paths and refuse paths outside the dedicated resource root.
2. Create a private temporary build directory under that root. Compile two distinct
   Bun probes and sign both with the supplied test identity, hardened runtime and
   JIT entitlement. A third distinct probe is signed ad hoc.
3. Generate synthetic values only in memory and deliver them to the probes via
   anonymous stdin pipes, never argv, files, logs, general wire or environment.
4. Check create/read/replace/re-read, reading after rebuild with the same identity,
   denied access with a different identity (ad hoc), delete and absence afterward.
   Each query is explicitly scoped to `items.keychain-db` and disables auth UI.
5. In `finally`, attempt item cleanup, delete **both supplied test keychains** through
   Security.framework, verify their paths are gone, and remove compiled probes.
   A failed cleanup fails the smoke. The runner never changes a search list/default.
6. Write `native-smoke-evidence.json` under this directory with only pass/fail flags.
   No native exception text, stdout/stderr dump, value, hash or password is recorded.

Keep the public fingerprint available until the run ends. If interrupted hard,
remove these two disposable keychains with Keychain Access and remove only the
`run-*` directories under the dedicated resource root; confirm there is no test
item left before reporting cleanup. Do not rerun after an uncertain external
operation without checking the remaining test resources.

## Evidence boundaries

A passing fake-native suite establishes error mapping and resource ownership, not
macOS ACL behavior. The native smoke must report all eight checks and cleanup as
true before task 4.1 can be ticked. A denied or unavailable setup is not a pass.
C0's registry pending-invariant rule and green `check:fast` cannot substitute for
this required native evidence. Record its status separately in ACCEPTANCE.md.

The runner independently verifies the created app-scoped synthetic account with
metadata-only `security find-generic-password` queries: it must exist in
`items.keychain-db` and return item-not-found (exit 44) through the default search
list. It never uses `-w` or `-g`, and suppresses query output. Provision both
throwaway keychains outside the default search list. The runner does not modify
that list. These two checks are required for a passing ten-check report and remain
unrun in this lane; the coordinator must verify them at native acceptance.
