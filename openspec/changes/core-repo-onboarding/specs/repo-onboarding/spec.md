## Purpose

Repo onboarding lets the owner register a local repository, confirm its default checks and save its policy template through the owner channel. The core then discovers the repository's dispatchable OpenSpec changes read-only and publishes repo and template rows, so the shell can offer dispatch.

## ADDED Requirements

### Requirement: Repo registration
The core SHALL handle `repo.add{path}` from the owner by resolving `path` to its real path, applying the registration path rules, and recording the repo with its real path and a label (the last path component, at most 200 characters). It returns `{repoId}`. If the same real path is already registered, it returns the existing `repoId` and changes nothing.

#### Scenario: Register a repo
- **WHEN** the owner sends `repo.add` with the path of a git repository that has an `openspec/` directory
- **THEN** the result is `{repoId}` with a new `repo_…` id, and a `repos` subscription receives a repo row with that id, the real path, its label and `checksConfirmed: false`

#### Scenario: Path through a symlink
- **WHEN** the path given is a symlink to a valid repository (for example a temporary directory under `/var`, which resolves to `/private/var`)
- **THEN** the row's `path` is the resolved real path

#### Scenario: Same repo twice
- **WHEN** the owner sends `repo.add` again, under a new command id, with a different path that resolves to an already registered real path
- **THEN** the result is the existing `{repoId}` and no row changes

### Requirement: Registration path rules
A path SHALL be accepted only if its real path is a directory, `<real>/.git` is a directory (not a file and not a symlink), `<real>/openspec` is a directory, the real path is neither home nor an ancestor of home (including `/`), it is neither the core's data directory nor inside it, and its first component below the owner's home directory, if any, neither starts with `.` nor is `Library`. Every refusal SHALL be `invalid_args` with `details.field` `path` and SHALL write nothing.

#### Scenario: Refused paths
- **WHEN** the path does not exist, is a file, has no `.git` directory, has a `.git` file (a linked worktree or submodule), has no `openspec/` directory, is home or any ancestor of home, is the core's data directory or inside it, or lies under a hidden directory or `Library` directly below the home directory
- **THEN** the result is `invalid_args` with `details.field: "path"` and no record is written

#### Scenario: Ordinary project directory
- **WHEN** the path is `<home>/code/app`, a git repository with `openspec/`
- **THEN** it is accepted

### Requirement: Detected default checks on the repo row
On registration the core SHALL detect default checks with the verification capability's detector, reading only its definition files inside the real path and following no symlink. It SHALL publish them as `defaultChecks` with `source: "detected"`, `sideEffects: "none"` and `checksConfirmed: false`. An unreadable or oversized definition file SHALL yield no check from that file and SHALL NOT refuse the registration.

#### Scenario: Detection from package scripts
- **WHEN** a repo with `package.json` scripts `check:fast` and `test` and an `openspec/` directory is registered
- **THEN** `defaultChecks` contains checks with argv `bun run check:fast`, `bun run test` and `openspec validate <id> --strict`, each with a distinct id, `source: "detected"`, `sideEffects: "none"`

#### Scenario: Symlinked definition file
- **WHEN** `package.json` in the repo is a symlink to a file outside the repo
- **THEN** no check is detected from it and the file outside the repo is not opened

#### Scenario: Oversized definition file
- **WHEN** `package.json` exceeds the detector's 1 MiB limit
- **THEN** the repo is registered and no check is detected from that file

### Requirement: Default check confirmation
The core SHALL handle `repo.confirmChecks{repoId, checks}` from the owner. In one transaction it stores the list as the confirmed default checks that verification runs for that repo, and updates the repo row so that `defaultChecks` equals the list and `checksConfirmed` is true. Each check's `argv` SHALL reach verification as exactly those words in one simple command.

#### Scenario: Confirm the detected list
- **WHEN** the owner confirms a repo's detected checks unchanged
- **THEN** the repo row shows `checksConfirmed: true` with the same checks, and verification of a task in that repo reports its default checks as `confirmed`

#### Scenario: Confirm an empty list
- **WHEN** the owner confirms an empty list
- **THEN** `checksConfirmed` is true, `defaultChecks` is empty, and verification reports that no default check exists

#### Scenario: Words survive storage
- **WHEN** the owner submits a check with argv `["bun", "run", "a;curl x"]`
- **THEN** verification sees one unclassified script name and no separate `curl` command, and the core refuses confirmation

### Requirement: Default check confirmation refusals
`repo.confirmChecks` SHALL return `not_found` for an unknown `repoId`, `invalid_args` naming `checks[i].id` for duplicate check ids, and `invalid_args` naming `checks[i].sideEffects` for any check with `sideEffects: "external"`, because owner-approved external checks are not part of Slice 1. Every refusal SHALL write nothing.

Any check that fails the verifier's runnable policy after change-id substitution SHALL be refused with `invalid_args` at `checks[i].argv`.

#### Scenario: Mislabelled external check
- **WHEN** the owner submits a direct curl command or a shell wrapper marked `sideEffects: "none"`
- **THEN** the core refuses the command and neither record changes

#### Scenario: External check refused
- **WHEN** a confirmed list contains a check with `sideEffects: "external"`
- **THEN** the result is `invalid_args` naming that check's `sideEffects`, and neither the repo row nor the stored list changes

#### Scenario: Unknown repo
- **WHEN** `repo.confirmChecks` names a repo id that is not registered
- **THEN** the result is `not_found` and nothing is written

#### Scenario: Duplicate ids
- **WHEN** two checks in the list share the id `test`
- **THEN** the result is `invalid_args` naming the second check's `id` and nothing is written

### Requirement: Template save over the owner channel
The core SHALL handle `template.save{template, credentialConfirmation?}` from the owner by applying the authorization capability's template rules unchanged, treating a `credentialConfirmation` as the owner's tier-3 confirmation recorded with the command id. On success it returns `{templateId, version}`, and dispatch for that repo and task kind uses the saved template.

#### Scenario: First save
- **WHEN** the owner saves a valid template without credential refs for a registered repo and task kind `change`
- **THEN** the result is `{templateId, version: 1}` and dispatch for that repo finds the template

#### Scenario: Second save
- **WHEN** the owner saves the same repo and task kind again with a changed budget
- **THEN** the result has the same `templateId` and `version: 2`

#### Scenario: Credential refs with confirmation
- **WHEN** the template lists credential ref C and the command carries `credentialConfirmation: {tier: 3, credentialIds: [C]}`
- **THEN** the save succeeds and the stored confirmation carries the command id, tier 3 and `[C]`

### Requirement: Template save refusals
`template.save` SHALL return `not_found` for an unknown `repoId`. Any refusal by the authorization capability SHALL carry the protocol code that capability maps its error to, with `details.field` naming the offending field under `template.`. Every refusal SHALL write nothing.

#### Scenario: Credential refs without confirmation
- **WHEN** the template lists a credential ref, the command carries no `credentialConfirmation`, and no earlier save confirmed that ref set
- **THEN** the result is `not_permitted`, and no template or row changes

#### Scenario: Interpreter in the prefix allowlist
- **WHEN** the template's prefix allowlist contains `["python3"]`
- **THEN** the result is `invalid_args` with `details.field` `template.scope.prefixAllowlist[0]`, and nothing changes

#### Scenario: Unknown repo
- **WHEN** `template.save` names a repo id that is not registered
- **THEN** the result is `not_found` and nothing changes

### Requirement: Dispatchable change discovery
For each registered repo the core SHALL determine the change list read-only from the commit at the repo's `HEAD`: directories committed directly under `openspec/changes/`, except `archive` and except names that are not valid change ids. When discovery fails, the row SHALL carry no change list.

#### Scenario: Committed changes only
- **WHEN** a repo has committed changes `add-greeting` and `fix-typo`, an archived change under `openspec/changes/archive/`, an uncommitted draft directory `draft-x`, and a committed file `openspec/changes/README.md`
- **THEN** the row's `changes.ids` is `["add-greeting", "fix-typo"]` and `changes.commitSha` is the repo's `HEAD` commit

#### Scenario: Invalid names and symlinks
- **WHEN** the committed tree has entries `Bad_Name/` and a symlink `linked` under `openspec/changes/`
- **THEN** neither appears in `changes.ids`, and the symlink target is not read

#### Scenario: More than 256 changes
- **WHEN** 300 or 16,000 change directories are committed
- **THEN** `changes.ids` holds the first 256 in sorted order and `changes.truncated` is true

#### Scenario: Discovery fails
- **WHEN** git exceeds its time bound, exceeds the output bound, or fails (for example the repo was deleted or its object storage uses alternates)
- **THEN** the row carries no `changes`, and the core keeps serving other repos

### Requirement: Discovery runs git read-only and bounded
Discovery SHALL use only git, with a private Git directory, HEAD and objects pinned to the registered repo, an absolute executable, fixed PATH, no repository config or lazy fetching, a bounded time per call, a bounded output size, hooks disabled and an explicit environment without user or system git configuration. It SHALL never modify the repository and never read outside the registered path or its `.git` directory.

#### Scenario: Repository configuration is isolated
- **WHEN** a project config includes an outside file, or a promisor remote has a missing tree and a configured SSH command
- **THEN** discovery reads no included file, invokes no remote command, and returns unknown for missing objects

#### Scenario: Repository unchanged by discovery
- **WHEN** discovery runs against a fixture repo
- **THEN** the repo's working tree, index, refs and `.git/config` are byte-identical before and after

#### Scenario: Hanging git
- **WHEN** the pinned Git process does not exit
- **THEN** discovery gives up within the per-call bound, the process group is killed, and the row carries no `changes`

### Requirement: Discovery triggers
The core SHALL run discovery for a repo after it is registered, for every registered repo once after the core finishes recovery, and for every registered repo at a fixed interval (60 s by default) on the core's injected scheduler. At most one discovery SHALL run at a time.

#### Scenario: New commit picked up
- **WHEN** a new change is committed in a registered repo and the interval elapses on the fake scheduler
- **THEN** a `repos` subscriber receives one `changed` frame whose row lists the new change

#### Scenario: Start after restart
- **WHEN** the core restarts after a change was committed while it was down
- **THEN** registration returns before startup Git reads begin, and the first scheduler turn starts discovery without waiting for the interval. The row lists the new change when discovery completes.

### Requirement: Discovery writes only on change
Discovery SHALL skip the tree read when `HEAD` resolves to the recorded commit. It SHALL update the repo row only when the list, the commit or the truncation flag changed, and it SHALL patch only the change list, so a concurrent check confirmation is never overwritten.

#### Scenario: Nothing changed
- **WHEN** the interval elapses three times with `HEAD` unchanged
- **THEN** no `changed` frame is sent for that repo and no git tree read runs

#### Scenario: Confirmation during discovery
- **WHEN** `repo.confirmChecks` commits while a discovery of the same repo is in flight
- **THEN** after both, the row shows the confirmed checks and the discovered list

### Requirement: Repo and template rows on the owner topics
The core SHALL publish each registered repo as a `repo` row on topic `repos` and each saved template as a `template` row on topic `templates`, whose version is the template version, in snapshots and as `changed` frames ordered by the commands that caused them. A stored record that does not decode SHALL be left out, never sent malformed.

#### Scenario: Template row matches dispatch
- **WHEN** a template is saved
- **THEN** the `templates` row has the same id, version, repo, task kind, scope and budget as the template dispatch uses, and its `scope.secrets` holds only `credentialId` and `envName`

#### Scenario: Snapshot after restart
- **WHEN** the core restarts with two registered repos and one saved template
- **THEN** a new subscription to `repos` and `templates` receives exactly those two repo rows and one template row

#### Scenario: Receipt orders the row
- **WHEN** `repo.add` returns with `receipt.seq` N
- **THEN** a `repos` subscriber that has applied changes up to `seq` N shows the new repo row

#### Scenario: Corrupt record
- **WHEN** a stored repo record has a `path` that is not absolute
- **THEN** that repo is absent from the snapshot and every other row is still sent

### Requirement: Module registration contract
Repo onboarding SHALL be one core module named `repos` that declares its own storage, registers exactly the handlers for `repo.add`, `repo.confirmChecks` and `template.save`, and supplies a record projection and a repo path lookup by repo id. It SHALL declare no effect type, executor or recovery hook, and it requires the authorization template and verification default-check record kinds in the same module graph.

#### Scenario: Path lookup for dispatch
- **WHEN** the dispatch wiring asks for the path of a registered repo id, and of an unknown id
- **THEN** it receives the registered real path, and `undefined` for the unknown id

#### Scenario: Removal commands not handled
- **WHEN** the owner sends `repo.remove` or `template.remove` to a core with the module registered
- **THEN** the result is `unavailable` and nothing changes

#### Scenario: Missing dependency
- **WHEN** a graph registers `repos` without the authorization or verification record kinds and the owner sends `template.save` or `repo.confirmChecks`
- **THEN** the command fails with a typed error and writes nothing

### Requirement: Behaviour unchanged without the module
Until a module graph registers `repos`, the core's behaviour SHALL be unchanged: the three commands answer `unavailable` and the `repos` and `templates` snapshots are empty.

#### Scenario: Production graph without the module
- **WHEN** the core runs with a module graph that does not include `repos`
- **THEN** `repo.add`, `repo.confirmChecks` and `template.save` answer `unavailable` as before, and the `repos` and `templates` snapshots are empty

### Requirement: Critical errors
These SHALL never happen and SHALL each be caught by a test: a read or write outside a registered repo and its `.git` directory; a registered path that breaks the path rules; a listed change not committed at `commitSha`; an external check stored as confirmed; credential refs saved without a covering tier-3 confirmation; a template row disagreeing with the template dispatch uses; a credential value in any repo or template row, record, audit entry or log line.

#### Scenario: Each critical error has a failing test
- **WHEN** each item above is introduced deliberately (path check removed, uncommitted directory listed, external check accepted, confirmation skipped, mirror not written, value copied into a row)
- **THEN** at least one test of this capability fails for each
