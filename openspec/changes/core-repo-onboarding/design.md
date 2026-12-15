# Design: core-repo-onboarding

Sources (read at `3f2a8171` unless noted): `packages/protocol/src/owner/{commands,rows,topics}.ts`,
`packages/protocol/src/{schema,fields,version,errors}.ts`, `openspec/specs/protocol/spec.md`,
`openspec/changes/archive/2026-12-10-protocol-states-and-wire/design.md` (D13 command table rows
`repo.add`, `repo.confirmChecks`, `template.save`; D14 row table), `apps/core/src/transport/{receipts,
snapshot}.ts`, `apps/core/src/daemon/{serve,commands,module}.ts`, `apps/core/src/store/{types,registry,
README}.*`, `apps/core/src/verify/{default-checks,verify,policy}.ts`,
`apps/core/src/authz/templates/{model,template,store}.ts`, `apps/core/src/authz/{register,errors}.ts`,
`apps/core/src/dispatch/{gate,git,git-identity,dispatch-txn,testing}.ts`,
`apps/shell/src/lanes/{LanesModule.tsx,dispatch-model.ts,work-surface-rows.ts}`,
`scripts/lint-rules/rules/no-foreign-data-paths.ts`, and the drafts
`openspec/changes/core-daemon-module-assembly/{proposal,design}.md` and
`openspec/changes/shell-dispatch-and-activation/{proposal,design}.md` (2026-12-14). See
`proposal.md` "Why" for the gaps.

## Context

- **Command handlers are synchronous and run inside the store transaction.**
  `CommandReceipts.run` calls `handler(ctx)` inside `store.commit` and does not await it
  (`transport/receipts.ts:64`). A handler reads through `ctx` and returns writes. `settings.update`
  already does bounded synchronous filesystem work in its handler (`daemon/commands.ts`,
  `readSettings`, `revision()`). Modules register handlers on the daemon's `CommandReceipts`. They
  cannot wrap `run`.
- **Topics map one to one onto store topics.** A subscription to `templates` asks the store for
  records and rows registered on the store topic `templates` (`transport/snapshot.ts`, `start()`,
  `openCommittedView`). Record rows reach the wire only through the graph's record projection
  (`projection({row, deleted})`, `transport/snapshot.ts:41-56`). `deleted` is called for kinds that
  contain a dot.
- **C9 and C12 already store what the commands decide.** C12 keeps the confirmed check list as
  record `verify.defaults` keyed by repo id, as `{command, source}` strings
  (`verify/default-checks.ts:99-109`). The verifier reads it with `defaultsFor(records, repoId, …)`
  (`verify/verify.ts:39`). C9 keeps the current template as record `authz.template`
  `<repoId>:<taskKind>`, plus one immutable record per version, on the private topic
  `authz.templates`. The dispatch gate reads that record (`dispatch/gate.ts:63,72`).
- **Dispatch needs a repo path, not a repo id.** `dispatch()` takes `config.repo` (an absolute path)
  from its caller (`dispatch/dispatch-txn.ts:19,165-176`). `naming()` derives `.git`, the worktree
  admin directory and the worktree path from it (`dispatch-txn.ts:20-29`), and `pinned()` requires
  `<repo>/.git` to be a directory (`dispatch/git-identity.ts:171-178`).
- **Old clients reject unknown row entities.** `Row` is a tagged union; an unknown `entity` fails
  decoding with "unknown variant" (`schema.ts:145-151`), which the client treats as
  `malformed_frame`. Unknown object fields are dropped (`schema.ts:4`).

## Goals / Non-Goals

Goals: the three handlers, repo and template rows on their protocol topics, a dispatchable change
list per repo, all testable against a store fixture without the daemon, and a registration
contract that C16 can wire after `core-daemon-module-assembly`.

Non-goals (design level): no edit to C9, C12, C6, C16 or transport files; no new error code or
`details.reason` slug; no new topic or row entity.

## Decisions

### D1. A new `repos` module that reuses C9 and C12 functions

`apps/core/src/repos/` holds the module. It imports `detectDefaults`, `confirmDefaults`
(`verify/default-checks.ts`) and `saveTemplateWrites`, `TEMPLATE_RECORD_KIND`
(`authz/templates/store.ts`) and `protocolCode` (`authz/errors.ts`), and calls them unchanged.

- Alternative: put the handlers in `verify/` and `authz/`, which the protocol design table names as
  the owners of repo commands and `template.save`. Rejected: those are C12 and C9 paths, and the
  owner decision of 2026-12-14 gives repo onboarding its own change. The functions those modules
  expose already carry their rules, so the new module only composes them.
- Alternative: add the handlers to the daemon (`daemon/commands.ts`, as `settings.update`).
  Rejected: that is a C6 path, and the daemon would then depend on authz and verify.

### D2. Two record kinds and one projection

| Record kind | Store topic | Id | Fields |
|---|---|---|---|
| `repos.repo` | `repos` | repo id | `path` (real path), `label`, `detected: RepoCheck[]`, `confirmed: RepoCheck[] \| null`, `changes: {ids, commitSha, truncated} \| null` |
| `repos.template` | `templates` | template id | the `TemplateRow` fields (`repoId`, `taskKind`, `scope` without C9's `tools` and `externalEffects`, `budget`) and `templateVersion` |

The projection maps `repos.repo` to a `RepoRow`. It sets `defaultChecks` to `confirmed ?? detected`,
`checksConfirmed` to `confirmed !== null`, and `changes` only when it is not null. It maps
`repos.template` to a `TemplateRow` with `version = templateVersion`, so the row version is the
template version a mandate cites (protocol design D14). Every other kind maps to no row. `deleted`
returns a delete change for the two kinds and nothing for others, so C16 can compose it with other
modules' projections. Every projected row is decoded with the protocol schema before it is
returned. A record that fails decoding maps to no row and logs the kind and id only.

- Why a template mirror: the gate must keep reading C9's record, and the shell subscribes to
  `templates`. C9 registered its kind on `authz.templates`, and changing that is a C9 edit. The
  handler writes the mirror in the same transaction as C9's two records, and it is the only
  production writer of `authz.template`, so the two cannot diverge. A test compares
  `templateInStore` with the mirror after each save.
- Alternative: have the projection read C9's record when it sees a `templates` subscription.
  Rejected: the projection receives only the records of the subscribed store topics, and the change
  stream would never carry template edits.
- `confirmed` is kept on the repo record, and also written to `verify.defaults` in the same
  transaction, so the projection needs only one record per row. The verifier keeps its own record.

### D3. `repo.add` validates synchronously in the handler

The handler resolves `realpathSync(path)`, then checks with `lstat`: the real path is a directory,
`<real>/.git` is a directory (not a gitfile and not a symlink), and `<real>/openspec` is a
directory. Reject home and all its ancestors (including `/`) before probing project files.
The real path must also not be the core's data root or inside it, and its first
component below the home directory must not start with `.` and must not be `Library`. `root` and
`home` are passed to the module factory by C16, from the same values `serve` receives. A path
whose real path is already registered returns that repo's id and writes nothing. Otherwise the
handler runs `detectDefaults(real)`, which reads only `package.json`, `Makefile`, `Cargo.toml` and
`go.mod` with `lstat` and `readRegular`, at most 1 MiB each (`default-checks.ts:70-97`). It maps
each detected command to a `RepoCheck` and inserts the record. A detection error (an oversized or
unparsable file) gives an empty detected list, never a refused add. Every refusal is `invalid_args`
with `details.field: "path"` and an English message. No `details.reason` slug is added.

- Alternative: validate before the transaction. Rejected: modules cannot run code before
  `store.commit` (Context), and the stored real path is re-checked by `pinned()` on every
  later git use, so a time-of-check gap gains nothing.
- Alternative: name the other agents' directories in a denylist. Rejected: the
  `talktalk/no-foreign-data-paths` lint forbids those literals outside `adapters/`, and the
  "hidden or `Library` under home" rule covers them and other apps' data without naming them.
- Alternative: refuse a path that is not already canonical. Rejected: temporary directories on
  macOS resolve through `/private` (C16's fixture repo lives there), and storing the real path gives
  the same safety.
- Mapping of detected checks: `id` is the command lowercased with every run of other characters
  replaced by `-`, truncated to 64, de-duplicated with `-2`, `-3`, …. `argv` is the command split
  on spaces (C12's commands are fixed literals without quoting), `source: "detected"`,
  `sideEffects: "none"`.

### D4. Discovery reads the committed tree at `HEAD` with git

For a repo, discovery runs `git rev-parse --verify HEAD^{commit}`. If the sha equals the stored
`changes.commitSha`, it stops. Otherwise it runs `git ls-tree -z <sha> -- openspec/changes/` with a
32 MiB stdout budget, streaming NUL-separated records of up to 1 MiB each and keeps entries of type `tree` whose name is not `archive` and decodes as a
protocol `changeId`. The ids are sorted and de-duplicated, and at most 256 are kept with
`truncated` set when more existed. Both commands run through `repos/git.ts` with an absolute executable, fixed
`PATH`, hooks and lazy fetching disabled, no system or global configuration and a 5 s timeout.
After `pinned()` rejects unsafe storage, the reader resolves HEAD from loose or packed refs
and writes a detached HEAD to a disposable private Git directory. Only the validated object
directory is shared. Git cannot read the project's config or follow its includes. A failure (timeout, output cap, git error, unsafe storage) sets `changes` to null, which
means "unknown"; the shell then offers no change for that repo.

The module commits the result as an internal command (`actor: "module:repos"`) only when `ids`,
`commitSha` or `truncated` differ from the stored value. It patches only the `changes` field inside
the transaction, so a concurrent `repo.confirmChecks` is not lost.

Triggers: a `repos.repo` insert seen on the store change stream, once for every registered repo
on the first scheduler turn after `register` (after recovery), and every 60 s on the injected
`Scheduler`. Registration never awaits Git. Runs are
serialized per module: one repo at a time, and a tick that finds a run in progress is skipped.

- Alternative: `openspec list --json` with a timeout. Rejected: it lists working-tree changes,
  including untracked drafts the gate refuses as `change_uncommitted` (seen on 2026-12-14 in this
  repository: `openspec list` showed drafts absent from `git ls-tree HEAD`). It also needs a Node
  CLI on the daemon's `PATH`, and it reads the working tree, not the commit the gate validates.
- Alternative: read `<repo>/openspec/changes` with `readdir`. Rejected for the same working-tree
  reason, and because it would follow directory symlinks unless every entry is `lstat`ed.
- Alternative: compute the list in the projection. Rejected: the projection is synchronous and runs
  for every snapshot; a git call there blocks the event loop, and a commit outside the core would
  never produce a change event.
- Alternative: no interval, plus a `repo.refresh` command. It needs a catalogue change and a shell
  control; this is owner question Q2.

### D5. The list rides on `RepoRow` as an optional field

`RepoRow` gains `changes: s.optional(s.object({ ids: s.array(changeId, { max: 256 }), commitSha: sha,
truncated: s.boolean() }))`, and `PROTOCOL_VERSION` becomes `{1, 2}` (`version.ts` rule: an
optional field bumps minor). A 1.1 shell drops the field; a 1.2 shell treats an absent field as
"no dispatchable change known".

- Alternative: a new row entity `change` on a new topic. Rejected: a 1.1 client fails decoding an
  unknown entity (Context), so a 1.2 core would break an older shell. It also needs a new topic.
- Alternative: a command that returns the list. Rejected: it is a pull that the shell must repeat,
  contrary to C14 D1 (the shell renders projections), and it adds a command to the catalogue.
- `commitSha` lets the shell and C16 tell which commit the list reflects; `truncated` keeps the
  1 MiB frame bound honest without silently dropping ids.
- The 256-id limit applies to the sorted result of a successful scan. A 16,000-entry
  tree can exceed 1 MiB of raw output, so the reader streams it and periodically keeps
  only the smallest 257 ids. Git orders directories as if suffixed with a slash. Stopping
  at the first 256 entries could produce the wrong list. On a timeout, incomplete entry,
  oversized entry or exhaustion of the 32 MiB work budget, publish unknown because the
  first 256 ids cannot be established from partial output.

### D6. `repo.confirmChecks` writes C12's record and the repo row together

The handler refuses an unknown repo (`not_found`), duplicate check ids (`invalid_args`,
`checks[i].id`) and any `sideEffects: "external"` (`invalid_args`, `checks[i].sideEffects`, message
"external checks are not available in Slice 1"). Before writing, it checks each quoted command with C12's
`commandPolicy`, substituting a valid change id for `<id>`. Any status other than `runnable`
returns `invalid_args` at `checks[i].argv`. It then returns the writes of
`confirmDefaults(repoId, mapped)(ctx)` plus an update of the repo record's `confirmed`. C12's
handler refuses non-owner actors, so its rejection passes through unchanged. Each `argv` becomes
one command string by POSIX quoting: an element made only of `[A-Za-z0-9_@%+=:,./-]` is kept, the
exact element `<id>` is kept as C12's change-id placeholder (`default-checks.ts`,
`replaceAll("<id>", …)`), and anything else is wrapped in single quotes with `'` written as `'\''`. A test feeds the result to
`/bin/sh -c 'printf "%s\0" …'` and gets the same words back, and checks that C12's exported
`commandPolicy` does not report `external_program` for `["bun", "run", "a;curl x"]` (it would if
the `;` split the command). `source` is stored as given (`detected` or `owner`).

- Alternative: join with spaces. Rejected: an element with a space or a shell operator would
  change meaning in C12's parser (`verify/policy.ts:9-78`).

### D7. `template.save` composes C9 and adds the confirmation and the mirror

The handler refuses an unknown `repoId` (`not_found`). It builds C9's draft with `tools: []` and
`externalEffects: []` and calls `saveTemplateWrites(ctx, draft, { actor, newId, at, confirmation })`.
`confirmation` is present iff the command carries `credentialConfirmation`, and it is
`{confirmationId: commandId, tier: 3, credentialIds}`. C9's rules decide everything else:
`not_owner`, bounds, shape, prefix allowlist, confirmation coverage, a stored record that does not
decode. On refusal the error code comes from `protocolCode` (`authz/errors.ts`), with
`details.field` prefixed by `template.`. On success the handler adds the mirror insert or update
and returns `{templateId, version}`. C9's audit refs (the confirmation id and credential ids) are
kept on the record writes as C9 builds them.

- Alternative: treat every owner `template.save` as the tier-3 confirmation. Rejected: Q18 asks for
  an explicit confirmation, and C9 records it as a separate fact with its own id.

### D8. Registration contract

The module factory takes `{ ports, root, home }` and returns:

- `module: CoreModule` named `repos`. `declare(registry)` registers migration namespace `repos`
  with tables `repos_repos` and `repos_templates` and the two record kinds. `register({ store,
  commands })` registers the three handlers, subscribes to the store topic `repos` for inserts, schedules
  discovery with zero delay and arms the interval. `stop()` cancels pending startup, the interval and the subscription and
  lets an in-flight git call finish under its own timeout.
- `projection: { row, deleted }` for `ModuleGraph.ownerSurface().records`, composed by C16 with
  other modules' projections.
- `registeredRepo(records, repoId)`: the real path of a registered repo or `undefined`, for the
  dispatch wiring that supplies `config.repo`.

Required in the same graph: C9's `registerAuthz` (record kind `authz.template`) and C12's
`registerDefaults` (record kind `verify.defaults`), declared before the store opens. Missing kinds
make the handlers fail with the store's `unknown_entity`, so C16's module test must cover the
composed graph. No effect type, executor or recovery hook is registered, so
`core-daemon-module-assembly`'s executor check is unaffected.

### D9. Testability

- Protocol: round-trip and rejection fixtures for the new field and argument, the version pin in
  `owner-messages.test.ts`, and a 1.1-shape decode test.
- Handlers: a store fixture (`dispatch/fixture.ts` `fixture`, as `verify/default-checks.test.ts`
  uses) with `registerAuthz`, `registerDefaults` and the module's `declare`, and commands run
  through a real `CommandReceipts`. Temp directories only; `home` and `root` are temp paths.
- Discovery: fixture repos from `dispatch/testing.ts` `repository()`, plus an archived change, an
  uncommitted draft, a file named like a change, a symlinked change entry and an invalid id. Fake
  ports drive the interval. A `git` stub that hangs proves the timeout path.

## Risks / Trade-offs

- [The list lags `HEAD` by up to 60 s] → the gate is still the authority. The owner sees a new
  change after the next tick; Q2 offers a command instead.
- [`pinned()` walks the object directories on every call] → the `HEAD` check runs every tick and
  costs one walk. The tree read runs only when `HEAD` moved. Measured in the discovery test with a
  fixture of 256 change directories.
- [Mirror divergence if another writer appears] → a test asserts that this handler is the only
  production code that writes `authz.template` (source scan of `apps/core/src`, tests excluded) and
  that the mirror equals `templateInStore` after every save case.
- [Synchronous filesystem work in the writer transaction] → bounded to a few `lstat` calls and at
  most four definition files of 1 MiB, the same order as `settings.update`.
- [A repo moved or deleted after registration] → discovery sets `changes` to null, and the gate
  refuses dispatch with `change_invalid`. Repo removal is a non-goal.

## Migration Plan

New migration namespace `repos` (version 1: two record tables). No existing data changes. The
protocol change is additive (1.1 → 1.2). Rollback: revert the commits. The `repos` tables stay
unused, and C9's and C12's records remain valid for their own readers.
