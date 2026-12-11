# credentials Specification

## Purpose

Keep owner-managed credentials in macOS Keychain, expose references to the rest of the app, and deliver only explicitly authorized values to a lane through a transient secret boundary.

## Requirements

### Requirement: Credential references separate metadata from values

Persistent credential metadata SHALL contain only credentialId, service, account, kind and protocol state/version fields. Values SHALL live only in Keychain; general commands, projections, receipts, outbox payloads, audit, journals, logs and notifications SHALL contain refs or redacted text. Invariants: INV-CRED-001, INV-PROTOCOL-002.

#### Scenario: Create replace and remove
- **WHEN** the owner confirms creation, replacement or removal of a named credential through the dedicated secret-input operation
- **THEN** only Keychain receives the value and general result/state records contain the reference and operation status
- **AND** a retry after an uncertain write reconciles by the stable credential reference rather than creating another item or copying the value into an outbox row

### Requirement: Credential access follows explicit owner entitlement

Secret reads, writes and uses SHALL require an owner-confirmed operation or an active versioned template entitlement for named refs and lane injection destinations. A template SHALL receive tier-3 confirmation once, remain visible at every dispatch and be revocable. Missing or uncertain entitlement SHALL block and request the owner. Invariants: INV-AUTHZ-001, INV-AUTHZ-003, INV-CRED-001.

#### Scenario: Template change is not an agent grant
- **WHEN** an agent requests an additional ref, environment name or destination, or the template version changes
- **THEN** the prior entitlement does not cover the change and no value is read or injected until the owner confirms it
- **AND** an agent approval marked Allow for task cannot authorize credential use

### Requirement: Keychain failures remain typed and secret-free

Credential operations SHALL distinguish not_set, checking, valid, invalid and keychain_denied using protocol states. Keychain access denial SHALL not be reported as invalid provider authentication. Validity checks against external hosts SHALL require explicit scope. Errors SHALL contain no value or raw native data. Invariants: INV-CRED-001, INV-PROTOCOL-002.

#### Scenario: Locked Keychain and invalid token
- **WHEN** Keychain denies access or an explicitly authorized host rejects a credential
- **THEN** the first result is keychain_denied with an actionable banner signal, while the second is invalid with an attention signal
- **AND** no lane starts with an absent value and no automatic external probe is used to resolve uncertain validity

### Requirement: Other applications retain ownership of login

talktalk credential code SHALL NOT open, copy, migrate or modify other apps' or agent CLIs' credential/config data directories. Agent readiness SHALL come from its CLI's structured status. Invariant: INV-CRED-002.

#### Scenario: Codex login remains Codex-owned
- **WHEN** a Codex instance needs its existing login
- **THEN** talktalk passes only the approved process configuration and lets Codex use its own login, without reading its auth files or creating a Keychain copy

### Requirement: Redaction precedes every ordinary sink

Redaction SHALL combine versioned patterns with exact matching for every value resolved or injected by this capability. It SHALL process nested string content, unsafe keys and text outputs before ordinary persistence, transport or display, including agent stdout/stderr and journal records. Scanner failure SHALL fail closed. Invariants: INV-CRED-001, INV-CRED-003.

#### Scenario: Patterns and exact values across sinks
- **WHEN** synthetic API keys, bearer headers, cookies, private-key blocks and a pattern-free injected sentinel occur in owner text, agent JSON, stderr, diffs or errors
- **THEN** every occurrence is replaced before any sink receives it, including nested content and malicious JSON keys
- **AND** structural identity fields that would be corrupted by redaction cause a typed frame refusal rather than silently routing a changed ID

#### Scenario: Redactor unavailable
- **WHEN** parsing or redaction fails for a frame or diagnostic
- **THEN** only a safe error code and nonsecret source identity are emitted; raw bytes are not logged, journaled or forwarded

### Requirement: Streaming redaction handles boundary splits

Streaming redaction SHALL prevent a known value or supported pattern from leaking when split across reads, message deltas or stderr chunks. It SHALL preserve safe text order with bounded buffering and discard an unsafe incomplete suffix at close. An oversized unresolved candidate SHALL be masked or rejected. Invariants: INV-CRED-001, INV-CRED-003.

#### Scenario: Split secret and truncated stream
- **WHEN** every possible split of a synthetic secret is streamed, including UTF-8 splits and EOF within a pattern candidate
- **THEN** concatenating all emitted chunks cannot reconstruct the secret, and no raw buffered suffix is flushed on EOF or error

### Requirement: Paste detection does not persist the paste

Detected credential input SHALL produce redacted conversation text and a save-to-Keychain offer, never an automatic save. A pending value SHALL remain only in a dedicated ephemeral input context and expire on cancel, timeout, disconnect or process loss. False-positive review SHALL never unredact durable history. Invariants: INV-CRED-001, INV-CRED-003.

#### Scenario: Owner saves or declines a detected paste
- **WHEN** the owner submits a supported secret pattern and later accepts or dismisses the save offer
- **THEN** the stored message is redacted in both cases; acceptance writes through the separately confirmed Keychain operation and dismissal releases the pending value
- **AND** after a restart the owner must re-enter the value; a stored offer cannot recover the paste

### Requirement: Lane injection is scoped and memory-only

Injection SHALL resolve only current mandate refs into approved environment names for one task/attempt/generation. Values SHALL pass only through a dedicated nonpersistent local handoff to the trusted lane host and agent spawn environment, after installing exact-value redaction. No value SHALL enter argv, a file, general wire messages or logs. Invariants: INV-CRED-001, INV-AUTHZ-003; new INV-CRED-004 (scoped transient injection).

#### Scenario: Successful injection and revoked authorization
- **WHEN** a current entitlement lists two refs and a third unrelated credential exists
- **THEN** the lane receives exactly the two named values, their redactors are active before the child emits output, and audit contains only refs, environment names and entitlement version
- **AND** if revocation wins the pre-spawn fence, nothing is spawned; if it follows spawn, future use is blocked and the owner is told the running lane already received the values

#### Scenario: Partial resolution or process loss
- **WHEN** one requested ref cannot resolve or the lane host fails during secret handoff
- **THEN** no partial environment starts an agent, transient values are released, and recovery does not persist or replay the secret envelope
- **AND** a new owner-authorized dispatch must re-resolve its current refs; an uncertain agent start is not retried by credentials

### Requirement: Verification never receives injected credentials

The injection boundary SHALL reject verification-purpose recipients regardless of template refs or caller-supplied environment. Inherited credential variables SHALL not enter the environment it constructs. Invariants: INV-VERIFY-001, INV-CRED-004.

#### Scenario: Verify recipient and inherited token
- **WHEN** a verify start requests injection or a parent environment contains an undeclared secret
- **THEN** verification receives no injected values, the injection request is rejected, and an ordinary lane receives only its approved allowlisted environment

### Requirement: Critical errors

Acceptance MUST fail on a secret in any ordinary sink, a raw pre-redaction journal write, unauthorized Keychain access/injection, a secret in argv/disk, verification injection, foreign-login reads, or redaction failure that forwards raw input. Invariants: INV-CRED-001, INV-CRED-002, INV-CRED-003, INV-CRED-004, INV-VERIFY-001.

#### Scenario: Sink canaries
- **WHEN** canary secrets traverse successful, denied, revoked, malformed, crash and cancellation paths
- **THEN** sink inspection finds zero canary occurrences and every forbidden-access negative control fails its assertion without printing the canary

### Requirement: Acceptance metrics

The report SHALL count pattern/exact-value cases, split positions, all sink families and unauthorized injection attempts. Targets SHALL be 100% recall on the declared synthetic corpus, zero false positives on its labeled benign set, zero persisted/displayed canaries and zero unauthorized injections. Invariants: INV-CRED-001 through INV-CRED-004.

#### Scenario: Measured credential gate
- **WHEN** offline tests run with an in-memory Keychain fake and randomized ordering repeated 10 times
- **THEN** every listed corpus case and sink passes, with passed/total counts and false-positive/false-negative counts reported
- **AND** the report cites baseline credentials.credentialItemsTotal = 13 and its 10/2/1 breakdown as historical exposure, not a denominator for synthetic recall or a claim of universal detection

#### Scenario: Assignment and header syntax variants
- **WHEN** input uses env names ending in `_TOKEN`, `_SECRET`, `_PASSWORD`, `_API_KEY` or `_KEY`, JSON-quoted keys, arbitrary authorization schemes, or escaped/unterminated quotes
- **THEN** redaction masks the complete credential value through its closing delimiter or line end without leaving a tail
- **AND** whole-text and streaming recognition use the same label grammar, including separator-free `apikey`, `accesstoken`, `refreshtoken` and `clientsecret`

#### Scenario: Programming and command-line credential assignments
- **WHEN** text or parsed data uses camelCase/kebab secret keys, `:=` or `=>` operators, quoted subscript assignments, or `--flag value` / `--flag=value`
- **THEN** the shared grammar identifies the complete credential value in whole-text, parsed-data and streaming paths
- **AND** every corpus example remains safe at every byte and string split, including partial CLI prefixes and operators

#### Scenario: Writes carry owner confirmation through the storage boundary
- **WHEN** create, replace or remove is requested, including a paste save
- **THEN** the port requires an owner-confirmation context and passes its ID with the stable ref and operation to the independent authorization gate
- **AND** missing context, lane-only authority or a confirmation rejected by the current gate causes no storage access
