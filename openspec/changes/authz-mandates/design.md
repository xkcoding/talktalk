# Design: authz-mandates

## Context

See `proposal.md` for motivation. The mandate shape, pipeline and tiers are fixed by `docs/architecture/overview.md` §2.7 and §4.3; the S5 list comes from `docs/security.md`; tiers and chips from `design/system/status.json` `risks` and `design/screens/approval-card/spec.md` (plus `trust_config`, status gap G-3, added by `protocol`). Owner decisions that bind this design: OD6 (no decision model), Q12 (short owner-editable prefix allowlist for non-executing commands; interpreters never), Q18 (credential refs confirmed once per template at tier 3, listed on every dispatch card). Codex request shapes (command, cwd, `networkApprovalContext`, permission requests) come from the Codex app-server documentation, "Approvals" and "Permission requests" (CX, read 2026-12-10, overview §0).

`authz/` is domain code: everything except template persistence is sans-IO and pure, so the pipeline can be property-tested (ADR 0003 §2.4) and called inside another capability's `commit()`.

## Goals / Non-Goals

**Goals:** a mandate model that can only be widened by the owner; one normalized action type for every agent kind; a classifier whose rule table is reviewable data; exact grants; a pure decision function with a recorded decider.

**Non-Goals:** approval lifecycle and agent replies (`decision-relay`); UI for templates (`shell-lanes-approvals`); Bot tools (Slice 2); OS enforcement (`lane-host`).

## Decisions

### D1. Pipeline order: hard list, deny, allow, owner

Order is exactly overview §2.7: (1) normalize; (2) classify; (3) any S5 reason or `sandbox_widen` → owner; (4) deny list or hard-deny rule → deny; (5) no reasons and exact scope/grant match → allow; (6) else owner. Putting the hard list before deny means an S5 action that is also on a deny list still reaches the owner rather than being silently refused; the owner sees it and can deny. Alternative considered: deny first (fewer owner items for actions the template already forbids). Rejected for v1 because a silent deny of an externally visible or irreversible action hides an agent behaviour the owner should know about; revisit with step-08 data.

### D2. Rule table as data, reviewed by the owner

Hard-list and interpreter rules live in one typed table (`authz/rules/`) with an id, a matcher over the normalized action, reasons, and a fixture row per rule (positive and negative). The table carries a `ruleSetVersion`; decisions record it. The owner reviews the table in the PR (manual task). Alternative: rules embedded in classifier code paths — harder to review and to version.

Initial hard list (from `docs/security.md` S5 and overview §9):

| Reason | Matchers (examples; the table is authoritative) |
|---|---|
| external | any `git push`; `gh` write subcommands (`pr create/merge/comment`, `issue`, `release`, `api` with non-GET); network methods other than GET/HEAD; any host not in the mandate; mail/message senders |
| irreversible | force pushes (`--force`, `-f`, `--force-with-lease`, `+refspec`); remote branch/tag deletion; `git reset --hard`, `git clean -f*`, `git checkout -- <paths>`, `git restore` of unstaged work, `git stash drop/clear`; deleting paths outside write paths |
| credential | `security` CLI; reads of credential files (`.env*`, `~/.ssh`, `~/.netrc`, `.npmrc` with auth, keychain files); use of a credential ref; argv containing a secret pattern |
| trust_config | writes to `AGENTS.md`, `CLAUDE.md`, `.claude/`, `.codex/`, `.agents/`, `.omp/`, `lefthook.yml`, `.github/workflows/`, `.git/hooks/`; `git config core.hooksPath`; Codex exec-policy amendments |
| sandbox_widen (kind) | Codex `item/permissions/requestApproval` |

### D3. Normalizer: argv-first, conservative shell parsing

Codex reports commands as strings or argv depending on the item. Strings are parsed with a small POSIX-subset tokenizer (quotes, escapes, whitespace). Pipelines, `;`, `&&`, `||`, redirections, globs, command substitution, here-docs and variable expansion are **not** interpreted: a string containing them becomes `kind: exec` with `argv = ["sh","-c",<string>]`, which the interpreter rule classifies (shell with `-c` → interpreter, digest over nothing resolvable → owner). This keeps the parser small and fails toward the owner. Alternative: a full shell parser (bash-parser style) — larger attack surface and still incomplete (aliases, functions, env), with no gain because compound commands should reach the owner anyway.

Paths: `realpath` relative to the request cwd; `..` and symlinks are resolved before matching (scope checks compare canonical paths).

### D4. Content digest

SHA-256 over a canonical list `[(relativePath, sha256(content))...]` sorted by path, plus the resolved script body for `package.json` scripts and the target recipe for `Makefile`/`justfile`. Resolution reads the worktree from the core (outside the sandbox), never executes anything. Runners whose target cannot be resolved produce `digest: null`, and `null` never matches a grant (overview §2.7 RC8).

### D5. Grants are exact matchers on the mandate

A grant is `{id, matcher, approvalId, createdBy: owner, at}` appended to `mandate.grants[]` with a version bump. Matchers: `exec{argv, cwd, digest?}`, `network{host, port, protocol}`, `write{path}` (exact path, not a glob). No wildcard grants in v1. Alternative: Codex `acceptForSession` — moves the grant into Codex's memory, outside the mandate and the audit log (overview §2.5.1, §12.4); rejected. Alternative: grants scoped to a repo template — would reduce cross-lane repeats (baseline 25) but widens scope beyond what the owner approved for one task; cross-lane reduction is done by the owner editing the template instead.

### D6. Decision output

`Decision {outcome: allow|deny|owner, reasons[], tier, decider: {kind: rule|grant|pending_owner|error, id}, options: [allow_once, allow_for_task?, deny], grantPreview?, ruleSetVersion, mandateVersion}`. `allow_for_task` appears only for tier ≤ 2 and only when the action is grantable (not `sandbox_widen`). `decision-relay` intersects `options` with the agent's `availableDecisions`.

### D7. Templates

Stored in the core DB (via `core-store` migrations) as owner-edited, versioned rows keyed by (repo realpath, task kind). Validation on save: interpreters in the prefix allowlist rejected; `externalEffects` must be empty; `maxFixRounds ≤ 2`; credential refs require a tier-3 confirmation token from the owner command. Mandate instantiation copies the template at a version, so later template edits do not change running tasks.

## Interfaces consumed

| From capability | What |
|---|---|
| `protocol` (C0) | Enums: action kinds, reasons, tiers (with `trust_config`), decision outcomes; error codes; invariant registry entries INV-AUTHZ-001..004, -007..-011 |
| `core-store` (C1) | `commit()` for templates and mandate updates; CAS on `mandate.version`; audit rows with decider; migration registration |
| `credentials` (C3) | Redaction of argv/paths before storage (batch 1.1, merged before apply) |
| `agent-adapters` (C2) | Capability flags (approval coverage) to compute coverage gaps; normalized `request.opened` shape (batch 1.1) |

## Interfaces provided

| To capability | What |
|---|---|
| `dispatch` (C11) | `instantiateMandate(template, subject, grantedBy, intent, capabilities)` usable inside C11's dispatch transaction; mandate read model; coverage gaps |
| `decision-relay` (C13) | `normalize(request, {worktree, fs, env, home})` — `env` is the effective environment of the agent's commands and `home` the lane's configured home, both as the lane host sets them; the executor runs every command inside the C7 sandbox (round 6 N5) (round 5: PATH resolves bare names; variables outside the allowlist send the action to the owner) — `decide(action, mandate)`, `appendGrant(mandateId, action, approvalId, actor)` (owner only, tier ≤ 2) |
| `lane-host` (C7) via `dispatch` | Mandate read paths and network hosts for profile generation |
| `bot-runtime-models` (C17, Slice 2) | The same `decide` for Bot tool calls |

## Risks / Trade-offs

- [Owner question volume rises at first: exact matching asks for every new argv] → templates and the prefix allowlist are owner-editable; the acceptance metrics count owner items per change; step 08 tunes templates, not the pipeline.
- [Classifier misses an S5 form (for example, a custom alias)] → compound and unknown forms route to the owner (D3); lane sandbox denies the control dir and non-allowlisted network (backstop).
- [Digest of a script that imports other files does not cover the imports] → acceptable for v1: the grant binds the entry file; the sandbox limits effects. Recorded for step 08.
- [Concurrent template edits from the shell are last-writer-wins] → the protocol's `template.save` has no expected-version field, so the owner command cannot pass `expectedVersion` and a stale editor's save becomes the next version (each save is still atomic, version-checked against the store and kept as an immutable version record, so nothing is lost or merged). `saveTemplateWrites` already refuses a mismatched `expectedVersion` with `stale_template`; follow-up: add the field to the `template.save` command change and pass it through.
- **Authorization is defense in depth, not the security boundary (owner decision 2026-12-11, cross-review round 6).** The C7 lane sandbox is the boundary; C9 decides what may run without asking the owner and is a second line. Two residual risks have no fix inside C9:
  - **N5 — time of check to time of use.** `normalize` and `decide` work on a snapshot of paths, file types and the environment. Between the decision and execution the agent (or anything else writing the worktree) can replace a named file with a FIFO, a device or a link to a credential, or change PATH entries. A grant is rechecked on the next request, but a last-moment pathname recheck by the executor would still race. The executor (C13 relaying the decision, C7 running the command) MUST run every command inside the C7 sandbox, which denies the control directory and reads outside its explicit allowlist (overview §2.6.2: the worktree, system paths, the lane tmp, git metadata and the mandate's read paths) whatever authz decided.
  - **N6 — credential detection is by name.** Hardlinks, copies or renames of credential content under an innocent name (`alias.txt`) cannot be recognised by name, and the filesystem port exposes no inode identity. Credentials in locations the C7 sandbox denies (outside its read allowlist, and the control directory) are protected by the sandbox whatever their name; credentials inside the worktree, or in any other location the sandbox allows reading, under an innocent name or as a hardlink are not protected by authz. Repositories must not keep credentials in the worktree; C3 keeps credentials in the Keychain and injects them only as mandate-listed environment variables.

## Migration Plan

New tables (templates, mandates, grants) via `core-store` migrations; no existing data.

## Open Questions

- Initial content of the prefix allowlist beyond the Q12 list (`git status`, `git diff`, `git log`, `ls`, `cat` inside the worktree); the owner can edit it per template, so this does not change the spec.

## Deviations recorded during apply

- **Prefix allowlist is fail-closed (cross-review #3; narrowed by the 2026-12-11 owner decision below).** D7 rejected only interpreters on template save, which made the allowlist a denylist: an unlisted code-running program (`awk`) could be saved and allowed by prefix. A prefix entry is now accepted only if it extends a vetted read-only invocation (`apps/core/src/authz/rules/readonly.ts`), and an action is allowed by prefix only while it uses none of that entry's write- or code-capable options (`git diff --output`, `--ext-diff`, …). The vetted list is in `rules/RULES.md` for the owner's review (task 3.2); everything else needs an exact argv.
- **Vetted prefixes narrowed to grammar-parsed read-only tools (cross-review round 2, #3/#9/N3; narrowed further by the 2026-12-11 owner decision below).** `git diff`, `git log`, `git show` and `git blame` are removed (configured drivers, textconv and pagers run code). Every vetted program has an explicit option grammar; an option outside it, or a directory operand for a program that descends (`grep`, `diff`), makes the invocation not read-only, so it needs an exact argv or the owner. The list is in `rules/RULES.md`.
- **Git helper rule (cross-review round 2, N1; superseded by the 2026-12-11 owner decision below).** Any `git` invocation is an interpreter without a digest (owner) when the repository config declares a helper (diff.external, diff/merge drivers, textconv, filters, core.fsmonitor/pager/sshCommand/editor/askPass/hooksPath, pager.*, alias.*, include/includeIf, credential helpers, gpg programs), a `.gitattributes` names a filter or driver, or the config cannot be read and parsed completely. The lane's global git config is the lane host's responsibility (C7).

### Owner decision 2026-12-11: shrink auto-allow (cross-review round 3)

After three review rounds kept finding holes in the per-program resolvers, the owner decided to stop patching per hole and radically shrink what can ever be allowed without asking. This replaces the three entries above, D4's script/recipe resolution, D5's network matcher and D7's prefix validation where they differ.

- **Prefix allowlist: `ls` and `pwd` only (F1, F3).** These read no file contents and run no helper under any option in their grammar. cat, head, tail, wc, stat, file, grep, diff, realpath, basename, dirname and every `git` prefix are rejected on template save. The option grammars stay, to say which arguments are files and which options name a file the program reads (`grep -f`, `file -f`, `file -m`).
- **Exact template argv (F1).** Allows a command only if it is not an interpreter and either has no option at all, or every option is in its program's grammar, none names a file, and a program that descends has no directory operand. Anything else asks the owner.
- **git is never auto-allowed (F2).** Every `git` invocation is an interpreter without a digest: hooks (`post-index-change` on `git status`), submodule helpers and configured drivers can run code under any subcommand. No prefix, exact argv or grant can allow it. `normalize/git.ts` is deleted.
- **Content digest only for `<runner> <file>` (D4; F4, F5).** Only `sh|bash|node|bun|python3 <file>`, the runner by name or from a system directory, one argument that looks like a path and no option. The digest covers the worktree file and requires `bunfig.toml` (bun) or `sitecustomize.py`/`usercustomize.py` beside the script (python3) to be absent. Every other interpreter form has no digest, so the owner is asked every time and no grant can be made: make/just, npm/pnpm/yarn (installs included), `bun run`, package scripts, preloads and `-r/--require`, runner options or extra arguments, `awk -f`, programs inside the worktree. The recipe, bunfig and package-script resolvers are deleted.
- **Network grants record the method (D5; F6, F7, F8).** A network grant is `{host, port, protocol, method}`. A request whose method is unknown (a Codex network approval for anything but a curl command the grammar reads) is never grantable: no Allow for task, owner every time. A grant puts its destination in scope only for its own method. A network approval keeps the command's argv and the files curl would send (`-H @file`, `-d @file`, `-F name=@file`, `-T file`), so credential, secret-in-argv and scope rules classify them; data/form/JSON options mean POST and `-T` means PUT.
- **Spec updated.** `specs/authorization/spec.md` now states this decision: the content-digest requirement and its scenarios use `bun scripts/x.ts` (npm scripts and worktree programs have no digest), the prefix example is `ls`, the exact-argv example is `wc -l README.md`, and scenarios cover option-named files, git and build tools, network methods and recursive reads.
- **Build tools are interpreters (follow-up).** Every invocation of cargo, go, swift, swiftc, gradle, mvn, xcodebuild, bazel, cmake, ninja, meson, sbt, ant, dotnet and msbuild may run repository code (build scripts, proc macros, `go generate`, plugins): no digest, owner every time, never allowed by exact argv. This replaces the narrower `cargo run` / `go run` entries.
- **Recursive content reads are never grantable (follow-up).** The simpler fail-closed option was chosen over walking the tree for credential files: a non-interpreter command that may read file contents below a directory (a recursive flag `-r`/`-R`/`--recursive`/`-d recurse`, any directory operand, or `rg`/`ag`/`ack`/`ug`) gets `recursiveRead: true`, has no grant matcher (no Allow for task) and is not allowed by exact argv. Programs that read only names and metadata below a directory or never descend (`ls`, `find`, `du`, `tree`, `cat`, `wc`, …) are exempt. The flag test is deliberately over-inclusive (`sort -rn` counts); an action without the field is treated as recursive.
- **Vetted list for exact argv and grants (cross-review round 4).** The interpreter list was a denylist: a program missing from it (eslint, pytest) that loads repository config or plugins was exact-allowable. Now an exact template argv, and a grant without a content digest, can only cover a vetted program (`rules/readonly.ts`: ls, pwd, cat, head, tail, wc, stat, file, grep, diff, realpath, basename, dirname, sort, uniq, cut, tr, echo, printf, true, test) whose options all parse with its grammar, none naming a file, within its operand limit, with no directory operand for a program that descends. Every other program asks the owner every time without Allow for task. Options naming an input-list file (`file -f`, `file -m`, `grep -f`/`--file`) and options outside the grammar (`--exclude-from`, `sort -o`) make an invocation unvetted; a stored grant for such an argv no longer matches.
- **curl/wget bodies are external whatever `-X` says (round 4).** Any body, data, form, JSON or upload option (`-d`, `--data*`, `-F`, `--form*`, `-T`, `--upload-file`, `--json`, wget `--post-*`/`--body-*`) classifies the command, or the network approval carrying it, as external; with `-X GET`/`HEAD` the method is left unknown, so it is never grantable.
- **Round 5 (cross-review).** (F1) Classification reads no file contents: the filesystem port has `lstat`/`stat` for types, and `readFile` is used only for a bound runner script's digest, at most 8 MiB. (F2) Credential files are recognised by name anywhere (`*.keychain*`, `*.p12`, `*.pfx`, `*.pem`, `*.key`, `*.p8`, keystores, `*.ppk`, `id_*`, `kubeconfig`, gcloud credentials, `.pgpass`, `.htpasswd`); `*.mobileprovision` is not, as it holds no private key or token. (F3) `tail -f/-F` removed. (F4) A vetted reader (cat, head, tail, wc, file, grep, diff, uniq, cut) must name at least one file, never `-`, each a regular file by lstat; `tr` (stdin only) leaves the list; `file -s/-z` and `grep -Z` are removed. (F5) `normalize` requires the effective environment: a variable outside the allowlist in `normalize/env.ts` (other than the mandate's credential variables), or HOME/TMPDIR in the worktree, sends the action to the owner with no exact allow and no grant. (F6) `sort` leaves the list (it spills to TMPDIR). (F7) Bare names resolve through the effective PATH: a vetted program must resolve directly into `/bin` or `/usr/bin`, a program resolving into the worktree or TMPDIR is an interpreter without a digest, and a runner's real path is part of its digest.
- **Round 6 (cross-review; owner decision 2026-12-11).** (N1) A program is identified by its real path: found or resolving in the worktree or TMPDIR makes it an interpreter without a digest, and a vetted program's real path must carry the requested name in `/bin` or `/usr/bin` (a link named `ls` to `/bin/sh` is not `ls`). (N2) `normalize` also requires the lane's configured `home`; HOME must resolve to it by real path and TMPDIR outside the worktree; only a plain `sh -c` is unwrapped, never a login, interactive or rcfile shell. (N3) Credential names match after NFKC and lower-casing. (N4) TZ, LANG, LC_*, TERM and PATH must have strict value forms. N5 (time of check to time of use) and N6 (credentials under innocent names or hardlinks) are residual risks, recorded under Risks: authz is defense in depth and the C7 sandbox is the boundary.
- **Template persistence (task 1.4; D7 realised with core-store-extensions).** A template is a module record of kind `authz.template` (migration namespace `authz`, table `authz_templates`, private topic `authz.templates`), one current record per (repo id, task kind) with id `<repoId>:<taskKind>`, plus one immutable record per version, `<repoId>:<taskKind>@v<n>`, inserted by the save that creates it and never updated, so every earlier version can be read back in full (review r8 #2; `templateVersionInSnapshot`). Each save also writes audit rows with the credential confirmation refs. The template version is the record version, so the store's version compare-and-set guards concurrent saves; an owner's `expectedVersion` other than the stored one is `stale_template` (protocol `conflict`). The key is the repo id rather than its realpath (the repo row maps one to the other). Save-time validation is unchanged (`saveTemplate`) and runs again on every read of a stored template (review r8 #1); `templateInSnapshot` / `templateInTransaction` read the current version, and a missing or undecodable record is the "no template → hold for owner" result.
- **Corpus labels.** Rows n1 (`npm install` network approval, method unknown), o1, o2, o4 (`git status`, `git diff --stat`, `git log`) are relabelled from allow to owner tier 1. Task 5.2 (the owner's label review) stays manual.
