# Credentials boundary

Owned by OpenSpec `credentials-keychain` (C3). Consumers compose these ports; C3
does not implement transport, dispatch, persistence, UI or lane-host processes.

## Prerequisite review (task 1.1)

Reviewed against merged C0 at `a1a7360` during step 06:

- `packages/protocol/src/ids.ts`: `CredentialId`, `TemplateId`, `TaskId`,
  `AttemptId` and `MandateId` supply shared identities. There is no exported
  `CredentialRef` object; C3 composes its local reference from these IDs.
- `states.ts`: credential states are `not_set`, `checking`, `valid`, `invalid`,
  `keychain_denied`. A successful storage operation does not establish validity.
- `owner/rows.ts`: `CredentialRow` contains safe metadata, never a value.
- `owner/commands.ts`: `credential.set` is the owner-entry exception; its result
  contains only `credentialId`. Check/remove take references. C3 returns typed
  local failures; integrations map them to existing protocol error codes without
  adding unregistered reason codes or native error text.
- Archived C0 `design.md` D11 records the exact owner-entry exception to
  INV-CRED-001. `docs/product/acceptance-slice1.md` P1 item 5 and
  `docs/process/stages.md` step 05 record its acceptance. The accepted credential
  injection section and INV-CRED-004 cover the dedicated transient host handoff.
- INV-CRED-001/002/003/004 are registered to C3. The registry's INV-CRED-001
  sentence still says all wire messages carry references. Interpret it with
  C0's accepted owner-entry exception and INV-CRED-004's nonpersistent handoff;
  neither exception permits ordinary logs, journals or general-wire envelopes
  to carry values. C3 leaves shared files unchanged.

Verification: `bun test packages/protocol/test/secrets.test.ts
packages/protocol/test/invariant-registry.test.ts --randomize --rerun-each 10`
passed 70 tests, zero failures. The registry test permits pending invariants for
active changes; this is prerequisite evidence, not proof of C3 implementation.
