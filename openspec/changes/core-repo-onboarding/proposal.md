# Proposal: core-repo-onboarding

- **Stage:** 06 (build), `docs/process/stages.md`. Slice 1 follow-up in the owning modules.
- **Owners:** C0 `protocol` (`packages/protocol/**`, capability `protocol`) for the wire addition,
  and the core (`apps/core/src/**`) for a new module directory `apps/core/src/repos/**` that this
  change creates and owns. It reuses C9 and C12 functions without editing their files.
- **Consumers:** `shell-dispatch-and-activation` (its open question Q1, task 1.3) and C16
  `slice1-closed-loop-e2e` tasks 3.1–3.3, 4.1–4.4, 5.1 and 5.2. Owner decision 2026-12-14: repo
  onboarding is this separate change.
- **Depends on:** `core-daemon-module-assembly` (the `CoreModule` and `ModuleGraph` shape that this
  module plugs into; see "Risks and dependencies").
- **Serves** `docs/product/vision.md`: §5 U1 (the owner dispatches an OpenSpec change from the app;
  without a registered repo and a list of its changes, the dispatch sheet has nothing to offer),
  §4 P3 (the owner saves the explicit template scope that every dispatch is judged against), P2
  (the owner confirms the default checks that verification runs), P1 and P9 (the system finds the
  dispatchable changes itself; the owner does not type ids), P6 (lean core: discovery reads git, a
  tool the core already runs, and adds no dependency).

## Why

The shell can dispatch only what the core publishes, and the core publishes no repos and no
changes:

1. **No handlers.** The protocol defines `repo.add`, `repo.confirmChecks` and `template.save`
   (`packages/protocol/src/owner/commands.ts:106-120`), but no core code registers them.
   `CommandReceipts.run` answers a command without a handler with `unavailable`
   (`apps/core/src/transport/receipts.ts`, `if (!handler) return refused("unavailable")`). The
   building blocks exist and are unused by any command: C12's `detectDefaults` and `confirmDefaults`
   (`apps/core/src/verify/default-checks.ts:70,99`) and C9's `saveTemplateWrites`
   (`apps/core/src/authz/templates/store.ts:234`).
2. **No rows.** No module writes anything on the store topics `repos` or `templates`. The owner
   endpoint serves an empty record projection (`apps/core/src/daemon/serve.ts:107`). C9 keeps
   templates on the private topic `authz.templates` (`authz/templates/store.ts:40`), so even a saved
   template never reaches the shell's `templates` subscription
   (`apps/shell/src/lanes/LanesModule.tsx:15-24`).
3. **No change list.** `RepoRow` has no field for the repo's changes
   (`packages/protocol/src/owner/rows.ts:284-292`). No topic or command lists them. The production
   dispatch sheet therefore gets `changes = []` and offers no 派发
   (`shell-dispatch-and-activation/proposal.md`, "Why" 1).
4. **Credential refs cannot be confirmed over the wire.** C9 saves a template with credential refs
   only with an owner confirmation at tier 3 (`authz/templates/template.ts:83-104`, Q18). The
   `template.save` arguments have no field for it, so a template with a credential ref is always
   refused. C16 requires every journey to inject a canary credential through a repo template
   (`slice1-closed-loop-e2e/specs/slice1-acceptance/spec.md`, "Canary credential scan").

Impact: none of the C16 journeys can dispatch, and the shell's dispatch entry stays hidden in the
production app.

## Current workflow and evidence

C14's dispatch sheet is proven only with a hard-coded change list on a demo composition
(`apps/shell/src/lanes/WorkSurfacesFlowDemo.tsx:9-10`). C12's default-check confirmation and C9's
template store are proven by unit tests that call the functions directly
(`verify/default-checks.test.ts`, `authz/templates/store.test.ts`), never through an owner command.
`openspec list --json` (CLI 2.3.0, run in this repository on 2026-12-14) lists working-tree changes,
including untracked drafts. `git ls-tree HEAD -- openspec/changes/` lists only committed ones. The
dispatch gate accepts only a committed change at `HEAD` (`apps/core/src/dispatch/gate.ts:115-147`,
`change_uncommitted`, "Change missing at base").

## What Changes

- **Protocol 1.2 (additive).** `RepoRow` gains an optional `changes: {ids, commitSha, truncated}`.
  It holds the dispatchable OpenSpec change ids committed at the repo's `HEAD`. `template.save` gains
  an optional `credentialConfirmation: {tier: 3, credentialIds}`. `PROTOCOL_VERSION` becomes
  `{1, 2}`. Older peers drop both fields on decode, so the effect is "no list" and "confirmation
  required", never a wrong action.
- **Core module `repos`** (new, `apps/core/src/repos/**`):
  - `repo.add`: validates the path (absolute, resolved to its real path, a directory with a `.git`
    directory and an `openspec/` directory, outside the core's data directory and outside hidden or
    `Library` directories directly under the home directory). It then records the repo with its
    label and detected default checks and returns `{repoId}`. A path that is already registered
    returns the existing id.
  - `repo.confirmChecks`: stores the owner's list for C12's verifier in the same transaction as the
    repo row update. It refuses `sideEffects: external` (not in Slice 1, owner decision 2026-12-14).
  - `template.save`: validates through C9's `saveTemplateWrites` unchanged, writes C9's records,
    and writes a mirror record on the `templates` topic in the same transaction. It returns
    `{templateId, version}` and maps C9's typed errors to protocol codes.
  - Change discovery: a read-only `git rev-parse` plus `git ls-tree` through the core's hardened git
    runner, with bounded time and output and an explicit environment. It runs after a repo is added,
    once after start, and on a fixed interval, and it rewrites the row only when the list changed.
  - A record projection for `repo` and `template` rows, a repo-path lookup for the dispatch wiring,
    and a module object that C16 registers.

## Capabilities

### New Capabilities
- `repo-onboarding`: registering a repo, confirming its default checks, saving its policy template
  through the owner channel, discovering its dispatchable changes, and publishing repo and template
  rows to the owner.

### Modified Capabilities
- `protocol`: ADDED requirements for the dispatchable change list on repo rows, the credential
  confirmation on `template.save`, and protocol version 1.2.

## Scope and explicit non-goals

In scope: `packages/protocol/src/owner/{rows,commands}.ts`, `packages/protocol/src/version.ts`,
their tests and fixtures, the new `apps/core/src/repos/**`, and this change directory.

Non-goals:
- `repo.remove` and `template.remove` handlers (dispatch does not need them; they keep answering
  `unavailable`), a refresh command, remote cloning, repo onboarding UI flows, the template editor
  and its tier-3 confirm step in the shell (C14).
- Owner-approved external checks (`sideEffects: external`, `verify_unclear`): not in Slice 1 (owner
  decision 2026-12-14). This change only refuses them.
- Changing how dispatch reads a template or a repo path: the dispatch gate, C9's template lookup
  and C12's verifier keep their current reads.
- Validating each listed change. The dispatch gate stays the authority (`openspec validate <id>
  --strict` at the committed base).
- `expectedVersion` on `template.save` (C9 design risk follow-up; not needed for dispatch).
- Edits to C6, C9, C12 or C16 files. The module is wired by C16's `buildModules`, and the dispatch
  wiring calls the exported repo lookup. Neither is done here.

## Guardrails and human review points

- Discovery is read-only and informational. A listed change can still be refused by the dispatch
  gate with its typed reason. A change that is not listed can never be dispatched by the shell,
  because the shell sends only ids the projection supplied (INV-SURFACE-001).
- The core reads a registered repo only through `git` with `GIT_DIR` pinned to `<repo>/.git`
  (`dispatch/git-identity.ts:171`), and reads only the definition files that C12's detector names,
  with `lstat` (no symlinks followed). It never reads outside the registered path.
- Owner review points: Q1 (the credential confirmation field), Q2 (the discovery interval), and
  the path refusal rule.

## Success criteria

- Over the owner channel: `repo.add` on a fixture repo returns a repo id, and a `repos` subscription
  shows the row with detected checks and `changes.ids` equal to the committed change directories at
  `HEAD` (no `archive`, no uncommitted draft). `repo.confirmChecks` turns `checksConfirmed` true,
  and C12's `defaultsFor` reports `confirmed`. `template.save` returns `{templateId, version: 1}`, a
  `templates` subscription shows the row, and C9's `templateInStore` returns the same template.
- 0 reads outside the registered path in the discovery and detection tests (fixture with symlinked
  definition files and a symlinked `openspec/changes` entry).
- Refused paths: 100% of the cases in the spec return `invalid_args` naming `path` and write
  nothing.
- A 1.1 client decodes a 1.2 repo row and ignores `changes`; a 1.1 core drops
  `credentialConfirmation` and refuses the save (fail closed).

## Security considerations

- Paths come from the owner, but they are still validated (docs/security.md S2, AGENTS.md N1).
  They are resolved with `realpath`, must be real directories with a `.git` directory (a gitfile
  worktree or submodule is refused, as `pinned` requires), and must not lie in the core's data
  directory or in a hidden or `Library` directory directly under the home directory. That rule
  covers other agents' and apps' data without naming them in source (the
  `talktalk/no-foreign-data-paths` lint).
- External tools: only `git`, through the existing runner (`dispatch/git.ts:23-89`). It uses an
  explicit environment (`PATH`, `LANG=C`, no global or system config, `GIT_TERMINAL_PROMPT=0`), a
  5 s timeout per command, an output cap, `core.hooksPath=/dev/null`, and alternates rejected. The
  `openspec` CLI is not run for discovery.
- `credentialConfirmation` lists credential ids only. It never carries a value. Secret-typed fields
  stay the three allowlisted ones (INV-PROTOCOL-006).
- Mirror template rows carry `scope.secrets` as `{credentialId, envName}` only, as `TemplateRow`
  already defines.

## Risks and dependencies

- Depends on `core-daemon-module-assembly` for `CoreModule.name`, the optional hooks and
  `ModuleGraph.ownerSurface().records`. Until it merges, the module is tested directly against a
  store fixture, and C16 cannot register it.
- Depends on C9 (`saveTemplateWrites`, record kind `authz.template`) and C12 (`detectDefaults`,
  `confirmDefaults`, record kind `verify.defaults`) being declared in the same graph. The module
  declares this dependency in its registration contract.
- The list can lag `HEAD` by up to one discovery interval. The gate remains correct, and the owner
  sees a new change after the next tick.
- The template mirror duplicates C9's current record. Both are written in one transaction by the
  only production writer (this handler), and a test asserts they agree.

## Open questions for the owner

- **Q1. Credential confirmation on `template.save`.** The code forces this: C9 refuses credential
  refs without a tier-3 confirmation from the owner command, and the command cannot carry one. The
  recommended answer, included in this change, is an optional `credentialConfirmation {tier: 3,
  credentialIds}` argument. The C14 template form must send it only from an explicit tier-3 confirm
  step; that UI is C14's follow-up. Alternative: drop the field. Templates with credential refs then
  stay unsavable, and C16's canary journey stays blocked.
- **Q2. Discovery interval.** The default is 60 s, with a `HEAD` check that skips the tree read when
  `HEAD` is unchanged. Alternative: no interval and a new `repo.refresh` command (a catalogue change
  and a shell control).
