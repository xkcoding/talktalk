## ADDED Requirements

### Requirement: Dispatchable changes on repo rows
A `repo` row SHALL carry an optional `changes: {ids, commitSha, truncated}`: the sorted, distinct OpenSpec change ids committed under `openspec/changes/` at commit `commitSha`, excluding `archive`, at most 256, with `truncated` true iff more existed. Each id is a valid `changeId`; `commitSha` is 40 lowercase hex characters.

#### Scenario: Repo row with a change list
- **WHEN** a repo row `{entity: "repo", id, version, asOf, path, label, defaultChecks, checksConfirmed, changes: {ids: ["add-greeting"], commitSha: "<40 hex>", truncated: false}}` is decoded
- **THEN** decoding succeeds and `changes.ids` is `["add-greeting"]`

#### Scenario: Invalid change list
- **WHEN** a repo row carries `changes.ids` with an id `"Bad_Id"`, more than 256 ids, or a `commitSha` that is not 40 lowercase hex characters
- **THEN** decoding fails with `malformed_frame`, naming the field

### Requirement: Absent or refused change list
A repo row without `changes` SHALL mean the core knows no dispatchable change for that repo, and a client SHALL then offer no change of that repo for dispatch. The list is informational: `task.dispatch` keeps its own gate and refusal reasons for listed and unlisted ids alike.

#### Scenario: Repo row without a change list
- **WHEN** a repo row without `changes` is decoded
- **THEN** decoding succeeds and the row has no change list

#### Scenario: Listed change refused at dispatch
- **WHEN** the owner dispatches a change id that the repo row lists and the dispatch gate refuses it
- **THEN** the result is the gate's `gate_refused` with its registered reason, exactly as for an unlisted id

### Requirement: Credential confirmation on template save
`template.save` SHALL accept an optional `credentialConfirmation: {tier: 3, credentialIds}` with at most 64 `cred` ids. It states that the owner explicitly confirmed, at tier 3, exactly these credential refs of the template. It carries ids only, never a credential value, and is not a secret-typed field.

#### Scenario: Confirmation decodes
- **WHEN** `template.save` arrives with `credentialConfirmation: {tier: 3, credentialIds: ["cred_…"]}`
- **THEN** the arguments decode, and the confirmation is passed to the owning capability

#### Scenario: Wrong tier
- **WHEN** `template.save` arrives with `credentialConfirmation.tier` equal to 2
- **THEN** the result is `invalid_args` naming `credentialConfirmation.tier`, and nothing is applied

#### Scenario: Secret allowlist unchanged
- **WHEN** the protocol's schema set is scanned for secret-typed fields after this addition
- **THEN** exactly the three allowlisted fields are found

### Requirement: Unconfirmed credential refs are refused
A `template.save` whose template lists credential refs SHALL be refused with `not_permitted`, and nothing SHALL change, unless its `credentialConfirmation` covers exactly those refs or the owning capability keeps an earlier confirmation of the same refs.

#### Scenario: Refs without confirmation
- **WHEN** a template with credential ref C is saved without `credentialConfirmation` and no earlier save confirmed C
- **THEN** the result is `not_permitted` and no template changes

#### Scenario: Confirmation of other refs
- **WHEN** a template with credential refs C and D is saved with `credentialConfirmation.credentialIds` equal to `[C]`
- **THEN** the result is `not_permitted` and no template changes

### Requirement: Protocol version 1.2
`PROTOCOL_VERSION` SHALL be `{major: 1, minor: 2}`. The optional `changes` row field and the optional `credentialConfirmation` argument are the only differences from 1.1. Peers at 1.1 and 1.2 SHALL interoperate: a receiver drops a field it does not know.

#### Scenario: Older shell receives a 1.2 repo row
- **WHEN** a client built against 1.1 decodes a repo row carrying `changes`
- **THEN** the row is applied without `changes` and no error is raised

#### Scenario: Older core receives a confirmation
- **WHEN** a 1.2 client sends `template.save` with `credentialConfirmation` for a template with credential refs to a core that decodes with the 1.1 schema
- **THEN** the field is dropped, the save is refused with `not_permitted`, and no template changes (fail closed)

#### Scenario: Version constant
- **WHEN** the protocol package is loaded
- **THEN** `PROTOCOL_VERSION` equals `{major: 1, minor: 2}` and a peer at `{1, 1}` is compatible
