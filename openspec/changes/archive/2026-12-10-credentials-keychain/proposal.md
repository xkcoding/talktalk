# Proposal

Stage: 05 (acceptance criteria). Slice 1, C3, batch 1.1. Awaiting owner sign-off; no product code is authorized.

## Why

Credential pastes currently unblock lanes by putting secrets in conversations. Keychain references, redaction before persistence, and narrowly authorized forward injection must replace that workflow without silently giving every lane the owner's environment.

Serves `docs/product/vision.md` §1 credential pain; §4 P1, P3, P5, P6, P8; §5 U1/U2; §7 D-010, D-013; and `docs/security.md` S1/S2/S5. The current workflow is documented in `docs/product/current-state.md` §3/§7. `scripts/baseline/out/baseline.json` records `credentials.credentialItemsTotal = 13` (10 paste blocks, 2 inline messages, 1 Codex CLI row) and `authorizations.byActionClass.keychain-or-credentials = 5`. The older count of 48 in architecture prose is superseded by this baseline.

## What Changes

- Define Keychain-backed credential refs and typed availability/denial results, with an in-memory fake.
- Redact secret patterns and exact known values before messages, journal entries, diagnostics or artifacts leave their ingress boundary.
- Detect pasted credentials, retain only a redacted message, and offer an explicit save-to-Keychain operation.
- Resolve only mandate-listed refs into a short-lived, non-serializable lane-start handoff; register redactors before starting the child; never inject verification processes.

Non-goals: credential UI, provider integrations, reading CLI login files, subscription bridging, runtime lane/process management, or claiming protection from a malicious process already entrusted with a secret.

## Capabilities

### New Capabilities

- `credentials`: Keychain references, secret-safe ingress and authorized lane injection.

### Modified Capabilities

None.

## Impact

Implementation owns `apps/core/src/secrets/**` only and depends on `protocol` (C0). `dispatch`, `lane-host`, `work-surfaces`, `core-transport` integration and invariant registry changes are owned elsewhere; this change exports ports and conformance tests without adding same-batch dependencies.

Guardrails and human checkpoints: credential creation, replacement and deletion require explicit owner confirmation. Per accepted architecture §12.1 Q18, a versioned repo template may authorize a listed injection once (tier 3), visibly listed at every dispatch and revocable; this is not an agent "Allow for task" grant. Missing or uncertain authorization fails closed to the owner. No actual Keychain access occurs in normal tests.

Success: zero secret occurrences in all tested durable/display sinks, 100% recall over the declared synthetic pattern and exact-value corpus, zero unauthorized or verification injections, and deterministic recovery from Keychain denial. These are acceptance targets, not measured results or a universal secret-detection guarantee.

Security and risks: string memory cannot promise perfect erasure; encoded or unknown secrets exceed exact-match coverage; injected values are readable by the lane. The design makes explicit the narrow transient secret-input/handoff boundary required by architecture §2.12, while ordinary wire messages remain refs-only. Owner review of that boundary is required at step 05; governance files are unchanged.
