# Tasks: core-repo-onboarding

Owned paths: `packages/protocol/src/owner/rows.ts`, `packages/protocol/src/owner/commands.ts`,
`packages/protocol/src/version.ts`, their tests and fixtures under `packages/protocol/test/`, and the
new directory `apps/core/src/repos/`. C6, C9, C12, C16 and transport files are read and imported,
never edited. Tests follow ADR 0003 §2.4: injected fake ports, temporary roots and homes, no wall
clock and no sleeps. Red first: every test below is written before its code, must fail against the
base commit, and its failure is quoted in the PR (AGENTS R11). In each task the text before
"Verify:" lists what the test asserts; only the commands follow it.

## 1. Protocol 1.2

- [x] 1.1 Add optional `changes: {ids, commitSha, truncated}` to `RepoRow` (ids: `changeId`, at most 256; `commitSha`: `sha`). Tests: a fixture with `changes`, one rejected fixture per required field of `changes` (bad id, 257 ids, bad sha, missing `truncated`), and a decode case without `changes`. Verify: `bun test packages/protocol/test/rows.test.ts`
- [x] 1.2 Add optional `credentialConfirmation: {tier: 3, credentialIds}` (at most 64 `cred` ids) to the `template.save` arguments. Tests: decode success, `invalid_args` naming `credentialConfirmation.tier` for tier 2, and the secret-field scan still finding exactly three fields. Verify: `bun test packages/protocol/test/commands.test.ts packages/protocol/test/secrets.test.ts`
- [x] 1.3 Raise `PROTOCOL_VERSION` to `{1, 2}` with a comment naming this change, and update the pin in `owner-messages.test.ts`. Tests: a 1.2 repo row decoded with a 1.1-shaped `RepoRow` copy and a 1.2 `template.save` decoded with a 1.1-shaped argument copy both drop the new field and succeed. Verify: `bun test packages/protocol` and `bun run typecheck`

## 2. Storage and projection

- [x] 2.1 Create `apps/core/src/repos/records.ts` (migration namespace `repos` version 1 with tables `repos_repos` and `repos_templates`; record kinds `repos.repo` on store topic `repos` and `repos.template` on store topic `templates`) and `apps/core/src/repos/projection.ts` (`row(record)` mapping to `RepoRow` and `TemplateRow` decoded with the protocol schema, no row for a record that fails decoding or for any other kind, and `deleted(kind, id, version)` yielding a delete change only for the two kinds). Tests: a repo with and without `changes`, `confirmed` null and set, a template row whose `version` is `templateVersion`, a corrupt `path`, a foreign kind, and both deletes. Verify: `bun test apps/core/src/repos/projection.test.ts`

## 3. `repo.add`

- [x] 3.1 Implement the `repo.add` handler in `apps/core/src/repos/add.ts` per design D3: real path, `lstat` directory checks, `.git` directory, `openspec/` directory, refusal of the core root and of hidden or `Library` first components below home, the same real path returning the existing id with no write, a new `repo_…` id and label otherwise, every refusal `invalid_args` with `details.field: "path"`. Tests: each case of the spec scenario "Refused paths" (nonexistent, file, no `.git`, `.git` file, no `openspec/`, inside a temp `root`, under a hidden directory and under `Library` of a temp home) writes no record; a symlinked path is stored as its real path; the duplicate case returns the first id. Verify: `bun test apps/core/src/repos/add.test.ts`
- [x] 3.2 Map detected checks: `detectDefaults` output to `RepoCheck` (unique slug `id` of at most 64 characters, `argv` split on spaces, `source: "detected"`, `sideEffects: "none"`), and a detector error to an empty list. Tests: package scripts plus `openspec/`; a symlinked `package.json` pointing at a FIFO outside the repo is never opened (opening it would block and time the test out); an oversized `package.json` still registers the repo. Verify: `bun test apps/core/src/repos/add.test.ts -t "detect"`

## 4. `repo.confirmChecks`

- [x] 4.1 Implement the handler in `apps/core/src/repos/confirm-checks.ts` per design D6: `not_found` for an unknown repo, `invalid_args` for duplicate ids and for `sideEffects: "external"`, then C12's `confirmDefaults` writes plus the repo record's `confirmed` in one transaction, with POSIX quoting of `argv` that keeps `<id>` verbatim. Tests: the row shows `checksConfirmed: true`; `defaultsFor` over the store's `verification` records reports `confirmed` with the same commands; an empty list gives `none: true`; each refusal writes nothing; `/bin/sh -c` echoes back the same words for elements with spaces, quotes and `;`; `commandPolicy` does not report `external_program` for argv `bun run a;curl x`. Verify: `bun test apps/core/src/repos/confirm-checks.test.ts`

## 5. `template.save`

- [x] 5.1 Implement the handler in `apps/core/src/repos/template-save.ts` per design D7: `not_found` for an unknown repo, the C9 draft with empty `tools` and `externalEffects`, `credentialConfirmation` passed as `{confirmationId: commandId, tier: 3, credentialIds}`, C9 errors mapped with `protocolCode` and `details.field` prefixed by `template.`, and the mirror record written in the same transaction with `templateVersion`. Tests: first and second save (versions 1 and 2, same id); credential refs without confirmation give `not_permitted` and write nothing; with confirmation the stored confirmation carries the command id; an interpreter prefix gives `invalid_args` at `template.scope.prefixAllowlist[0]`; after every case `templateInStore` equals the mirror row, or both are absent. Verify: `bun test apps/core/src/repos/template-save.test.ts`
- [x] 5.2 Single writer guard. Tests: a scan of `apps/core/src` (test files excluded) finds `authz.template` writes built only in `authz/templates/store.ts` and `saveTemplateWrites` called only from `repos/template-save.ts`. Verify: `bun test apps/core/src/repos/template-save.test.ts -t "single writer"`

## 6. Discovery

- [x] 6.1 Implement `apps/core/src/repos/discover.ts` per design D4 with the isolated Git reader in `repos/git.ts` (9.1): `rev-parse --verify HEAD^{commit}`, then `ls-tree -z <sha> -- openspec/changes/` with streamed output bounded per D4 (9.5), keeping `tree` entries that decode as `changeId` and are not `archive`, sorted and unique, at most 256 with `truncated`; any failure returns "unknown". Tests, on repos built with `repository()` from `dispatch/testing.ts`: the spec scenarios "Committed changes only", "Invalid names and symlinks", "More than 256 changes", "Discovery fails" (deleted repo, alternates file, incomplete output or output over the byte budget) and "Hanging git" (a hung child injected at the process boundary and a separate PATH override test), and "Repository unchanged by discovery" (hashes of the working tree, index, refs and `.git/config` before and after). Verify: `bun test apps/core/src/repos/discover.test.ts`
- [x] 6.2 Implement the refresher in `apps/core/src/repos/refresh.ts`: triggers on a `repos.repo` insert, once at `register`, and every 60 s on the injected scheduler; skips the tree read when `HEAD` equals the recorded `commitSha`; commits as `module:repos` only when `ids`, `commitSha` or `truncated` changed, patching only `changes`; one discovery at a time; `stop()` cancels the timer and the subscription. Tests with `fakePorts`: "New commit picked up", "Start after restart", "Nothing changed" (no commit and no tree read over three ticks), "Confirmation during discovery", no tick after `stop()`, and a failing discovery leaving `changes` absent. Verify: `bun test apps/core/src/repos/refresh.test.ts`

## 7. Module and owner channel

- [x] 7.1 Add `apps/core/src/repos/module.ts` per design D8: a factory taking `{ports, root, home}` and returning the `repos` module (`declare`, `register`, `stop`), the projection and `registeredRepo(records, repoId)`. Tests: exactly the three command names are registered on a `CommandReceipts`; no effect type, executor or recovery hook is registered; `registeredRepo` returns the real path and `undefined` for an unknown id; `repo.remove` and `template.remove` answer `unavailable`; a graph without C9's or C12's record kind makes `template.save` and `repo.confirmChecks` fail with nothing written; a graph without the module answers `unavailable` for all three commands and has empty `repos` and `templates` snapshots. Verify: `bun test apps/core/src/repos/module.test.ts`
- [x] 7.2 Owner-channel journey in process: a store with `registerAuthz`, `registerDefaults` and the module, a `CommandReceipts`, and a `SnapshotStream` over `repos` and `templates` with the module projection; run `repo.add`, `repo.confirmChecks` and `template.save`, then reopen the store and subscribe again. Tests: every frame decodes as `CoreFrame`; each command's rows arrive with `seq` not above its `receipt.seq`; a replayed `commandId` returns `duplicate: true` with no new frame; the reopened snapshot holds exactly the repo and template rows; each template row's `scope.secrets` holds only `credentialId` and `envName`. Verify: `bun test apps/core/src/repos/owner-channel.test.ts`

## 8. Gates

- [x] 8.1 Final gate after review fixes, with the `check:fast` summary table in the local report (AGENTS R9). Verify: `openspec validate --all --strict` and `bun run check:fast` both exit 0.

## 9. Independent review fixes

- [x] 9.1 MED-1 Isolate Git discovery from repository configuration, lazy fetches and inherited PATH. Prove an outside include is ignored and a missing promisor object cannot invoke SSH. Verify: `bun test apps/core/src/repos/discover.test.ts`
- [x] 9.2 MED-2 Refuse non-runnable checks at `checks[i].argv` after placeholder substitution, including curl and shell wrappers marked `none`. Neither store record may change. Verify: `bun test apps/core/src/repos/confirm-checks.test.ts`
- [x] 9.3 LOW-4 Refuse the real home directory, every ancestor and the filesystem root, including aliases. Verify ordinary siblings still register. Verify: `bun test apps/core/src/repos/add.test.ts`
- [x] 9.4 LOW-6(c) Apply the 128-byte rev-parse limit only to stdout. Long stderr warnings must not hide a valid commit, and oversized stdout must still fail. Verify: `bun test apps/core/src/repos/discover.test.ts`
- [x] 9.5 LOW-6(d) Stream wide trees and retain the first 256 distinct valid ids in sorted order with `truncated: true` for 16,000 entries. Preserve bounded reads and fail closed on incomplete output. Verify: `bun test apps/core/src/repos/discover.test.ts`
- [x] 9.6 LOW-6(a) Register commands before any startup Git process. Schedule the existing repositories immediately on the injected scheduler, serialize scans and cancel pending startup on stop. Verify: `bun test apps/core/src/repos/module.test.ts`
- [x] 9.7 Replace `using` for the discovery scratch directory and test spies with explicit cleanup that dependency-cruiser parses. Preserve behavior, test cases and assertions. Verify: `bun run deps:check`, `bun test apps/core/src/repos` and `bun run check:fast`.
- [x] 9.8 Give the single-writer guard 60 seconds on loaded CI. Keep the full production source scan and all assertions without retries. Verify: `bun test apps/core/src/repos/template-save.test.ts -t "single writer" --rerun-each 10`.
