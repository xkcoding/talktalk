# Design

## Context

See `proposal.md` and `specs/credentials/spec.md`. No production secret component exists. S1 demonstrated Security.framework calls from compiled Bun; S3 demonstrated identity-dependent Keychain access. The existing isolation preload blocks the security CLI, but native FFI is outside JS monkey-patch containment, so ordinary tests must inject a fake before any native library is loaded.

First-hand sources: `spikes/s1-core-runtime/src/keychain.ts` (SecItem calls and CLI argv risk); `spikes/s3-core-packaging/REPORT.md` §3.4; ADR 0001 §4 (persistent development signing identity and dedicated keychain); ADR 0003 §2.4; `docs/security.md` S1/S2/S5; overview §2.12, §9, §12.1 Q18, §12.5 R-A9/R-A11; `design/system/status.json` credential states. Use the revised 13-item baseline, not the architecture's obsolete 48 count.

## Goals / Non-Goals

**Goals:** a refs-only ordinary data boundary, narrow transient value handling, pre-sink redaction and a testable injection entitlement check.

**Non-Goals:** implementing UI/Tauri commands, SQLite tables, lane host processes, external validation providers or a secret manager for other agents. No new stack or signing decision; ADR 0001 remains binding.

## Decisions

### Keychain port, narrow metadata and lazy FFI

`KeychainPort` exposes add/replace/read/delete by a stable app-namespaced service/account reference; callers cannot supply arbitrary foreign service names. Return typed native-status categories without native buffers. Production uses `bun:ffi` with Security.framework SecItem APIs and releases every owned CoreFoundation object on success and failure. Replacement uses the stable ref rather than delete-then-create; crashes reconcile presence through that ref without logging or replaying the value. Metadata persistence is a caller-injected port; C3 does not import same-batch core-store.

An opaque secret handle exposes bounded use inside a callback and rejects JSON serialization/ordinary inspection. Mutable buffers are cleared when released where possible; JavaScript/runtime copies prevent a guarantee of physical memory erasure. Module import must not open Keychain. The in-memory fake implements identical result categories, including denial, absence and uncertain write outcomes.

Alternative: `security add-generic-password -w ...`. Rejected because argv exposes the value. Alternative: environment/file as canonical storage. Rejected by SEC S1 and INV-CRED-001. Sources: S1 keychain implementation, ADR 0001 §4.

State meaning: `valid` requires an explicitly authorized validator's positive result, not just successful storage/read. If no validator exists yet, retain not_set/checking or return a typed validation-unavailable result to the caller rather than claiming valid. Denied Keychain access is keychain_denied, not invalid; unknown provider validity stays unresolved. C0 owns any needed reason code, C14 owns rendering, C10 owns attention.

### Separate value input from ordinary messages

Ordinary messages are scanned before their persistence/transport boundary. The UI ingress retains only an ephemeral paste candidate and substitutes redacted text before ordinary owner commands reach the core. Detection returns a safe offer ID; acceptance uses a dedicated, non-journaled secret-entry operation bound to the owner action. Its value expires after 5 minutes of injected time, cancel, disconnect or process loss. Saving requires confirmation of service/account and operation; no value or original paste is recoverable from the offer ID after restart. False positives can be inspected locally while still in the ephemeral input context, never reinserted into durable history.

There are exactly two value-bearing local paths: owner secret entry to the Keychain boundary, and an authorized lane-start handoff to the trusted host. These must never be general commands, snapshots, change events, receipts or journal frames. Transport authentication tokens have their separately specified handshake path. All other wire payloads carry refs/redacted text.

**Proposed invariant clarification for C0:** INV-CRED-001's "wire messages" means ordinary application wire messages; the already required §2.12 injection and owner secret entry use dedicated ephemeral secret paths. This makes the architecture implementable without weakening its durable/display prohibition. No governance file is edited here. Step-05 sign-off must cover this interpretation; C0 records the exact invariant wording before apply.

### Redaction is a streaming boundary, not a log formatter

`RedactorPort` accepts a logical stream identity and parsed/string data, and returns safe output or a typed refusal. Patterns cover synthetic provider-key formats, authorization bearer/basic headers, cookie values, private-key blocks and common assignment forms; the rules and benign controls are versioned. Exact values include every active injected/resolved value, including older rotations while a lane still holds them. Sort overlaps longest-first and make redaction idempotent. Empty exact values are rejected; short values are still masked even if that increases false positives.

For JSON, inspect nested strings and keys while preserving routing structure. If a required identity/schema key is secret-bearing, reject the frame instead of rewriting its identity. Do not use an unscanned JSON serialization as a diagnostic. For text streams, retain enough suffix for exact matches; pattern candidates are withheld until a safe delimiter or completion establishes their extent. Bound unresolved content at 1 MiB per logical stream: mask/drop the candidate and emit a safe size error rather than flush raw content. At EOF, mask an ambiguous suffix. Tests split every sentinel at every byte and logical delta boundary, including UTF-8 and stderr.

The lane host must parse → redact → journal → forward, in that order. Pattern-free injected canaries test exact-value coverage. Malformed raw input is dropped with code/offset only. Tool results, diffs and error text use the same boundary. Redaction does not promise to detect an arbitrary novel/encoded secret or undo a third-party process's own writes; those are R-A11 limits, not hidden passing cases.

Alternative: scan only stored transcripts or gitleaks at commit time. Rejected because journals, stderr and notifications leak earlier. Alternative: concatenate all output forever. Rejected because it is unbounded and defeats streaming. Source: overview §2.12/§9, INV-CRED-001/003.

### Forward injection contract and revocation fence

The public `prepareLaneSecrets` operation accepts refs and env names, the immutable task/attempt/generation, purpose=agent, entitlement/template version and destination allowlist. It consumes an injected authorization snapshot/fence. No value is resolved until this fence succeeds; resolution failure is all-or-nothing. Reserved environment names (HOME, CODEX_HOME, PATH, proxy settings, TT_* and dynamic-loader/runtime injection controls) cannot be repurposed as secret destinations; names must match the configured safe env-name grammar and be unique.

Core resolves refs just in time, installs its own redactors and gives a one-use opaque handoff to `lane-host`. The host receives the bundle through an inherited anonymous pipe from its trusted launcher; no secret bytes go into argv, a named file or general owner/helper socket. It installs the same exact-value redactors before spawning the sandboxed child with an explicitly constructed environment. The host acknowledges the identity/fence, not values. It then discards the transfer bytes and retains only the in-memory exact-match set needed while the agent can still emit them. Outbox payloads carry refs and mandate versions only.

This is a C3 interface requirement, not permission to edit C7's paths. C11 supplies authorization and pre-spawn revalidation; C7 implements the inherited-pipe receiver and secret-safe journal integration. If revocation precedes that last fence, start is refused. If it follows spawn, the system cannot retract memory already given to the agent: invalidate future injections, report the affected lane to the owner, and offer an explicit stop/re-dispatch decision. Do not silently claim that template revocation removed an active value. Verification-purpose recipients are rejected before any read; no inherited credential environment is merged.

Alternative: put secrets on the persistent lane socket/outbox or in a temporary .env file. Rejected by the retention invariant. Alternative: pass the core's entire environment. Rejected because it includes unrelated authority. Source: overview §2.12, accepted Q18, explicit-env lesson in `docs/agents/LESSONS.md`.

### Interface handoff and test ownership

| Capability | Interface assumption |
|---|---|
| protocol (dependency) | CredentialRef/credential states, actor and entitlement IDs, safe errors; C0 registers INV-CRED-001/002/003 and new INV-CRED-004 |
| authorization / dispatch (consumers) | Owner-confirmed versioned entitlement, current pre-spawn fence, declared refs/env destinations, no credential Allow-for-task shortcut |
| lane-host (consumer) | Memory-only startup receiver, exact-value retention across core restart, redaction before journal, explicit env, no secret replay |
| work-surfaces / shell-foundation (consumers) | Local paste scan, ephemeral input, dedicated owner secret-entry operation, redacted ordinary commands; implemented in their own changes |
| core-transport (integration peer) | No secret input on ordinary command/log/snapshot paths; dedicated input is unbuffered/unlogged beyond its bounded ephemeral lifetime |
| verification | Always credential-free; no use of prepareLaneSecrets |

All C3 implementation, fake, tests, corpus and opt-in native-smoke entrypoints stay under `apps/core/src/secrets/**`. Tests register a fake at construction; no lazy native fallback. Native tests require explicit authorization, dedicated throwaway test Keychain and identity, synthetic values and cleanup, never the login keychain. This authoring run does not execute them.

## Risks / Trade-offs

- Values entrusted to a lane are visible to that lane → least-ref template, destination sandbox and honest owner notice; no promise of malicious-process containment by redaction alone.
- Keychain update and metadata commit cannot be one SQLite transaction → stable refs and reconciliation; do not call this exactly-once value storage.
- Redaction delays output or masks benign text → bounded buffers, deterministic benign corpus and local ephemeral review.
- An inactive/rotated secret can still be echoed → retain exact match protection in its live host until all corresponding streams close; no plaintext redaction registry on disk.

## Migration Plan

After sign-off/C0, introduce ports and fake tests before enabling FFI. Later C11/C7/C14/C16 compose the boundaries. Do not import historical credential pastes. Disabling the capability prevents new injections; owner-approved Keychain items are not deleted on rollback. No live credential operation is part of step 05.

## Open Questions

No additional owner preference is needed: Q18 already chose once-per-template confirmation. The owner reviews the explicit transient-path clarification at sign-off. Actual provider validators and external hosts are configured by the owner when first used, not guessed by this change.

## Security-review refinements

The v2 redaction grammar includes environment-name credential suffixes, quoted JSON
keys, arbitrary authorization schemes and nested quote escaping. Static and stream
scanners share that grammar; unterminated quoted values mask to line end. New tests
must demonstrate each review counterexample before the corresponding fix.


Read authorization receives an immutable owner-confirmation or lane-request context.
The storage gate resolves current authority independently; the context is not a grant.
Reconciliation uses existence metadata only and never requests `kSecReturnData`.


Streaming retains bounded text blocks and schedules scans geometrically while a
candidate is withheld. At the 1 MiB limit it emits a mask and safe size notice,
discards the candidate through EOL (PEM through END), and resumes later content.
Explicit end/cancel releases sink stream IDs; stale deltas after terminal operations
are invalid integration input. Malformed streams remain closed until end/cancel.


Round 2 extends the same grammar to camelCase/kebab secret suffixes, compound
assignment operators, quoted subscripts and CLI values. Partial flags/operators
retain their recognition context across chunks. The synthetic v3 corpus and
parsed-object tests cover those forms; no separate streaming label list is added.


Create/replace/remove now require an owner confirmation context at the storage
port, including paste saves. `confirmationId` is an identifier, not authority:
the injected gate must resolve its current owner/ref/operation binding. Lane
contexts cannot authorize writes. Missing or malformed owner context fails before
authorization or storage; denied paste saves still consume the ephemeral offer.


Discarded PEM lookbehind is detection-only and never re-enters redaction input.
After detecting END at an oversize boundary, discard its remaining line before
resuming. END can occur inside another quoted value whose label is already gone;
resuming mid-line would lose that context and expose a suffix.


After the coordinator rebase, shared credential reference/request/confirmation
contracts live in `credential-context.ts`. Both the Keychain port and entitlement
resolver depend on it; it depends only on the public protocol types. This removes
the type-only storage/entitlement cycle without changing authorization behavior.
All protocol imports use `@talktalk/protocol`; no protocol or shared config edit
is required. The existing dependency boundary gate is the structural regression.
