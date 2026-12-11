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

## Keychain port

`credential-context.ts` owns shared reference, request, binding and confirmation
types. Storage and entitlement code depend on that neutral module, so neither
needs to import the other's authorization types. Protocol symbols are imported
only through the public `@talktalk/protocol` package entry.

`credentialRef(id)` pins the native service to `dev.talktalk.credentials` and the
account to the immutable credential ID. Display service/account labels remain
metadata owned by the caller, so renaming a provider does not change its lookup.
`ScopedKeychain` requires an injected authorization gate on every operation. The
trusted caller binds owner confirmations to the exact reference and operation;
writes require `OwnerConfirmation`; reads require `ReadContext`: an owner confirmation ID or the immutable lane request.
The context is passed to the independent gate, which must resolve its current
confirmation/entitlement from trusted state, check ref/env, destination and versions,
and reject revoked/stale authority. Request metadata is not proof of authority.
Missing contexts and gate exceptions deny access. Never use an unconditional gate outside tests.

Create refuses duplicates. Replace updates in place. Reconcile checks the stable
reference using a metadata-only `SecItemCopyMatching` query without `kSecReturnData`; it reports presence, not whether a specific
uncertain replacement committed. Neither it nor any failure automatically retries.
Metadata persistence is outside this module and must store references/status only.
Read returns an owned `SecretValue` that the caller must dispose. Input values
remain caller-owned. Native/adapter exceptions become safe categories with no raw
message; a write exception is uncertain. Denial requests an app-wide banner;
storage success leaves validity unresolved (`checking`, validation unavailable).
External provider validation is not performed implicitly.

`SecretValue.use` is a synchronous trusted-boundary callback. Its byte copy is
cleared on return/throw; disposal clears the retained buffer. Consumers must not
retain copied strings or bytes. JavaScript and native copies mean this is lifetime
control, not a promise of physical memory erasure. `MemoryKeychain` is the explicit
test double, including uncertain writes that may or may not have applied.

## Native adapter

`nativeKeychain(authorize)` composes the same port with a lazy Security.framework
backend. Construction/import does not open Keychain. The first authorized call
loads the framework; allocation and load failures return `unavailable`, submitted
writes with an unknown outcome return `uncertain`. Replacement uses SecItemUpdate.
Native status/message buffers never enter errors. Every owned CF object is released
in reverse order; read bytes are copied into the opaque handle and then cleared.
Call `close()` when the component shuts down.

Native queries disable authentication UI: locked/denied access becomes
`keychain_denied`, to be resolved by an explicit owner action. A dedicated keychain
path restricts every query through a search-list array and every create through
`kSecUseKeychain`; opening it does not change the user's default/search list.
Ordinary tests inject `NativeApi` and cover native status conversion and resource
release without loading either framework. The opt-in native smoke is separate.

## Versioned redaction and sink coverage

`credentials-v4` declares provider-key prefixes (sk/gh/github_pat/AKIA/AIza),
arbitrary-scheme authorization headers, Cookie/Set-Cookie lines, private-key blocks,
and credential assignments with env suffixes, JSON keys and escaped/incomplete
quotes, camelCase/kebab keys, `:=`/`=>`, subscript assignments and CLI flag
values. Bare `_KEY` suffixes apply only to SCREAMING_SNAKE env names. Explicit
`apiKey`, `privateKey`, `secretKey`, `accessKey` and `signingKey` words remain
sensitive, including their snake/kebab variants. Routing keys and other benign
camelCase `Key` fields pass unchanged unless their values match a secret.
`corpus.ts` contains 49 synthetic cases (46 pattern, 3 exact-value), 18 benign
text controls and one parsed benign frame. This is bounded corpus recall,
not universal secret detection. Exact registrations are retained separately
per use/rotation; release only when the corresponding recipient can no longer emit
that value. Marker text is reserved and not rescanned inside `[redacted]`.

`Redactor.data` accepts plain JSON and inspects nested strings and keys. It masks
sensitive-key values even when pattern-free. An unsafe routing identity or key
collision refuses the frame. Scanner/getter/cycle/depth/size errors return safe
codes only; callers must not print the rejected object or serialize it as a fallback.

Every consumer must apply this boundary before its sink: conversation messages,
state/metadata, audit, receipts, outbox, journal, logs/diagnostics, notifications,
ordinary wire, tool results, diffs, error text, stdout/stderr and exported artifacts.
C3 supplies ports and conformance tests; C7/C11/C14/C16 own actual integration.
The dedicated confirmed owner-entry and one-use trusted host handoff are the only
value-bearing local paths; neither is an ordinary sink.

## Logical streams

Use one `StreamRedactor` per logical stdout/stderr/message-delta stream, with the
same active `Redactor` throughout its lifetime. Never create a new scanner per
chunk or release exact registrations while buffered content remains. Safe prefixes
advance before EOF; incomplete pattern candidates and exact-match lookbehind stay
in memory. The retained text bound is 1 MiB per stream. Scans occur geometrically as withheld
text grows, with bounded append blocks, so tiny deltas do not repeatedly rescan the
whole candidate. At the cap, emit `[redacted]` and a `redaction_limit` notice, discard
through EOL (through the END line for PEM), then continue. This conservative policy may also
mask benign text on that line. Malformed encodings and mode changes close the stream.
`SecretSafeSinks` counts active IDs and releases them on explicit end/cancel; callers
must never send old deltas after these terminal operations. Failed streams remain
closed until end/cancel, preventing an error from silently resetting lookbehind.
EOF masks ambiguous suffixes, including partial exact matches; cancellation drops
them. Byte mode decodes UTF-8 incrementally; string deltas may split surrogate pairs.
C7 must enforce its active-stream count limit as well as this per-stream bound.

## Paste input

`PasteOffers` belongs to the ephemeral owner input context. It persists only the
redacted message and returns opaque offer IDs; it never saves automatically.
`save` requires an owner-bound confirmation of the exact ref (native service and
account) and create/replace operation, then uses the independently authorized
Keychain port. The integration must authenticate the owner and bind that port's
authorization gate to the same confirmation ID. `SaveConfirmation.confirmationId`
is forwarded on create/replace; the gate must verify its current owner, ref and
operation binding in trusted state. Missing or non-owner write contexts are denied
before invoking that gate or storage. A caller-provided boolean alone is
not authentication. Display metadata is confirmed by the owning UI.

Pending input expires after five minutes of injected time, cancellation,
disconnection or disposal. A clock check supplements the scheduled expiry. Any
attempted save consumes the offer, including denial or uncertainty; recovery uses
reference reconciliation, never replay. A new instance cannot recover an old offer.
Local false-positive inspection uses a bounded callback and never updates history.
There are at most 32 pending values, each at most 64 KiB. No durable offer storage,
general-wire serialization or background external validation is provided.

## Entitlement resolution

`resolveLaneSecrets` requires a fresh authorization snapshot supplied by C11/C2,
not a grant object supplied by a lane. It checks owner-template origin, active
status, the exact ref/env set, destination, task/attempt/generation and immutable
mandate/template versions before any read, between reads and after resolution.
Changed scope/version, agent grants, uncertainty and verification purpose all deny.
The port's independent read gate must enforce this same owner authority. Consumers
surface `not_permitted` to the owner; they do not interpret it as an auto-retry.

Names use uppercase env grammar, must be unique and cannot repurpose home/path,
proxy, TT, XDG, dynamic-loader, language-runtime, git, SSH or TLS controls. No parent
environment is merged. A partial resolution disposes all acquired values and yields
no bundle. `ResolvedSecrets` is opaque and caller-owned until handed off/disposed;
its safe request metadata may be audited, its values may not.

## C7/C11 handoff obligations

`prepareLaneSecrets` resolves current refs and installs core exact-value masks
before returning a one-use opaque `SecretHandoff`. `consume` passes values only to
a trusted host adapter, checks its identity ACK, constructs only the approved
secret environment and clears the transient environment after the synchronous
start call. Consumption includes failure: no automatic retry or replay envelope.

C7 implements `TrustedSecretHost` with an inherited anonymous pipe from its trusted
launcher, never argv, a named file, general owner/helper socket, journal or outbox.
The adapter is a trusted transient capability, not a general serializer. Registration
must install every host mask atomically before ACK and roll back on a thrown
registration. It must not spawn during registration. `start` must invoke its fence
exactly once immediately before spawn and obey a false result. The returned ACK
contains identities/refs only. The explicit environment must never merge the
parent's environment; a separate allowlist supplies nonsecret runtime configuration.

C11 supplies current authorization snapshots and the pre-spawn commit fence. It
subscribes `InjectionProtection.revalidate()` to authorization changes. Revocation
before spawn refuses; after a started or uncertain spawn, notify the owner once,
block new injections and offer stop/re-dispatch. Neither revocation nor handoff
cancellation claims to retract an active value. A lost host after possible spawn
returns `unknown`; never automatically dispatch again.

Core/host exact registrations remain alive for active/uncertain recipients and
older rotations. Call `protection.closeStreams()` only after confirmed termination
and all relevant streams closing. Core restart must not clear the host registry;
C7 owns its independent in-memory lifetime. Core socket disconnect alone is not
termination. `closeStreams()` returns false if host cleanup fails; retain the
protection and treat closure as unconfirmed until it returns true. Cleanup errors
never propagate raw diagnostics, and core masks remain installed while host cleanup
is outstanding. C7 parses → redacts → journals → forwards; C11 persists only refs and
versions in mandates/outbox. These are integration obligations, not a claim that
those other changes are implemented by C3. Verification purpose is rejected before
any read and must use C12's separately constructed credential-free environment.
