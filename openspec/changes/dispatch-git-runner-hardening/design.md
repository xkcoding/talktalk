# Design: dispatch-git-runner-hardening

Sources read on `main` at `640f1ca0`: `apps/core/src/dispatch/{git,git-identity,gate,candidate,worktree,termination,digest,testing,outbound,unknown,journal-facts,matrix-core,send-campaign,quiescence,verification-port}.ts`,
`apps/core/src/dispatch/domain/owner-commands.ts`, `apps/core/src/verify/{git-safe,push-pr,archive,sandbox,runner}.ts`,
`apps/core/src/lanes/endpoint/endpoint.ts`, `apps/core/src/adapters/codex/{resolution,lifecycle,transport}.ts`,
`apps/core/src/store/outbox-rules.ts`, `openspec/changes/{u1-dispatch-lanes,approval-unknown-write-outcome,core-repo-onboarding,slice1-closed-loop-e2e}/`,
`.github/workflows/ci.yml`. Git behaviour below marked "verified" was checked with `/usr/bin/git`
2.54.0 in a scratch directory under `/tmp` on 2026-12-15.

## Context

See proposal.md (Why). Every git call the dispatch module makes goes through two functions in
`dispatch/git.ts`:

- `run(cwd, cmd, extra, input, timeoutMs, maxBytes)` (L23–L89) spawns `cmd` with an explicit
  environment: `PATH` from the daemon, `LANG=C`, `TMPDIR`, `GIT_TERMINAL_PROMPT=0`,
  `GIT_OPTIONAL_LOCKS=0`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`, then `extra`. It is
  also C12's runner for git, `gh` and `openspec` (`verify/git-safe.ts` L78, L96; `verify/push-pr.ts`
  L16; `verify/archive.ts` L137) and C11's runner for `openspec validate` (`dispatch/gate.ts` L150).
- `invokeGit(root, args, …)` (L132–L163, exported as `tryGit`/`git`) pins `GIT_DIR`,
  `GIT_COMMON_DIR` and `GIT_WORK_TREE` from the attempt record (`git-identity.ts` `pinned`, L171–L195),
  prepends the `-c` options of L91–L116, and for `status`, `worktree`, `checkout`, `add`, `ls-files`
  and `fetch` lists the configuration (`config --includes --name-only --list -z`, L121) to clear filter
  drivers (L119–L130).

The git calls the dispatch module makes against owner-registered repositories:

| Call site | Subcommands | Writes | Network |
|---|---|---|---|
| `gate.ts` L113–L147 `validateCommit` | `check-ref-format`, `rev-parse`, `status`, `ls-tree`, `cat-file blob` | no | no |
| `worktree.ts` L41–L84 `checkTree`/`addTree` | `rev-parse`, `symbolic-ref`, `for-each-ref`, `worktree add -b`, `worktree remove --force --force`, `update-ref -d` | worktree, branch | no |
| `candidate.ts` L17–L94 | `ls-files`, `hash-object -w --no-filters`, `update-index` (private index), `write-tree`, `check-ref-format`, `rev-parse`, `show-ref`, `fetch origin <target>:refs/talktalk/targets/…`, `show -s --format=%cI`, `commit-tree`, `update-ref` | objects, private refs | `fetch origin` |
| `digest.ts` L11–L18 | `rev-parse HEAD`, `status --porcelain=v2` | no | no |
| `termination.ts` L67–L85 | `rev-parse`, `symbolic-ref`, `worktree remove --force`, `update-ref -d` | worktree, branch | no |
| `testing.ts`, `matrix-core.ts` L58 (tests only) | `init`, `config`, `add`, `commit`, `remote add` | fixture repo | no |

The dispatch module never pushes. C12 pushes, fetches, merges and archives through
`safeGit` (`verify/git-safe.ts`), which calls `run()` with its own `-c` list and refusal regex.

## Goals / Non-Goals

**Goals:** git work in the core runs one known program in a known environment; no repository-local
configuration can make the core execute a program or read a file outside the repository's own
configuration file; refusals are typed and reach the owner; an unknown answer or session write is
never reported as "not sent".

**Non-Goals:** see proposal.md (Scope and non-goals). In addition: no change to timeouts, output
caps, storage checks (`pinned`, `checkStorage`) or the protocol allowlist.

## Decisions

### D1. Two layers: the process layer in `run()`, the repository layer in `invokeGit`

- **Process layer, `run()`:** when `cmd[0] === "git"`, it executes the resolved absolute git (D2) with
  the pinned environment and forced configuration (D3, D4) and `GIT_NO_LAZY_FETCH=1` (D6). This needs
  no knowledge of the repository, so it applies to every caller, including C12's `safeGit` and the
  test fixtures that call `run(…, ["git", …])`, without editing them.
- **Repository layer, `invokeGit`:** it knows the repository (the pinned `GIT_COMMON_DIR`), so it
  lists that repository's configuration file and refuses what cannot be neutralised (D5).

Alternatives:

- Everything in `run()`. Rejected: `run()` sees a repository only through caller-supplied
  environment variables; refusing there would add a new failure to every C12 call path, a change in
  C12's behaviour that C12's spec does not cover. C12 already has its own refusal step
  (`git-safe.ts` L82–L90); aligning it is a C12 follow-up.
- A new runner module, leaving `run()` as is. Rejected: C12's git calls through `run()` would keep
  the relative-`PATH` lookup (attack 3).
- Run the core's git under Seatbelt as `verify/sandbox.ts` does for verification. Rejected for this
  change: macOS only (the dispatch suites run on Linux CI), and the worktree, candidate and fetch
  calls need write and network grants that would have to be designed per call. The forced and refused
  configuration removes the proven execution paths without it.

### D2. The git program is `/usr/bin/git`

`run()` replaces `cmd[0] === "git"` with `/usr/bin/git` on both platforms. On macOS `/usr/bin/git` is
the system shim that runs the selected developer directory's git (on the development Mac: Apple Git
2.54.0, the same build `xcrun --find git` returns); `DEVELOPER_DIR` is not in the pinned
environment. On the CI `ubuntu-24.04` image it is git 2.56.1.

Alternatives: resolve through `xcrun --find git` and `realpath` as `verify/sandbox.ts` L146–L148 does.
Not needed here: the sandbox needs the real file path for its Seatbelt allow rule; the runner only
needs a program the repository cannot replace, which the system path is. Resolve `git` through the
daemon's `PATH`: that is attack 3.

Consequence: on a development Mac with a Homebrew git first on `PATH`, the dispatch suites now use
Apple's git. Every subcommand in the Context table exists in git 2.39 and later.

### D3. Pinned environment

For git, the environment is exactly:

| Variable | Value | Source |
|---|---|---|
| `PATH` | `/usr/bin:/bin` | new; as `lane-start.ts` L98 |
| `LANG`, `TMPDIR`, `GIT_TERMINAL_PROMPT`, `GIT_OPTIONAL_LOCKS`, `GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_GLOBAL` | as today (`git.ts` L38–L43) | unchanged |
| `GIT_NO_LAZY_FETCH` | `1` | new (D6) |
| `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>`, `GIT_CONFIG_VALUE_<n>` | the forced keys (D4) | new |

Caller additions (`extra`) are accepted only for: `GIT_DIR`, `GIT_COMMON_DIR`, `GIT_WORK_TREE`,
`GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY`, `GIT_NO_REPLACE_OBJECTS`, `GIT_ALLOW_PROTOCOL`,
`GIT_LITERAL_PATHSPECS`, `GIT_ATTR_NOSYSTEM`, `GIT_EDITOR`, `GIT_PAGER`, and
`GIT_{AUTHOR,COMMITTER}_{NAME,EMAIL,DATE}`. A caller value for a key of the table above is accepted
only when it equals the runner's value (C12 passes `GIT_CONFIG_GLOBAL=/dev/null`, `git-safe.ts` L69).
Any other key makes `run()` throw `GitEnvRefused` before spawning. The inventory of keys passed today
by `dispatch/**` and `verify/**` (searched for `GIT_[A-Z_]*`) is covered by the allowlist. Nothing is
inherited from `process.env`, as today.

For any other program (`openspec`, `gh`, `process.execPath`), `run()` keeps today's environment but
filters the inherited `PATH`, dropping every empty or non-absolute entry. An empty entry means the
current directory, so both forms let `cwd` choose the program. Pinning these tools to absolute paths
is out of scope (proposal, non-goals): `openspec` and `gh` are not under `/usr/bin`.

### D4. Forced configuration through `GIT_CONFIG_COUNT`

Verified precedence: a `GIT_CONFIG_COUNT` entry overrides the repository's `.git/config`, and a
command-line `-c` overrides the `GIT_CONFIG_COUNT` entry. So the forced values beat repository
configuration, and C12's own `-c core.sshCommand=ssh` (`git-safe.ts` L16) still wins and now
resolves through `PATH=/usr/bin:/bin` to `/usr/bin/ssh`. Git strips `GIT_CONFIG_COUNT` and
`GIT_CONFIG_PARAMETERS` from the environment of the remote side of a local-path transport, so a
local bare remote's own hooks still run: verified with a `reference-transaction` hook on a bare remote
receiving a push under a forced `core.hooksPath=/dev/null` (the hook logged `preparing`, `prepared`,
`committed`). C16 counts pushes with exactly that hook.

Forced keys (every git invocation through `run()`):

| Key | Value | Program it would otherwise run |
|---|---|---|
| `core.sshCommand` | `/usr/bin/ssh` | ssh transport and lazy fetch (attack 1) |
| `core.fsmonitor` | `false` | file-system monitor hook (`status`, `add`) |
| `core.hooksPath` | `/dev/null` | every hook, for example `post-checkout` on `worktree add` |
| `core.askPass` | empty | credential prompt program |
| `core.editor`, `sequence.editor` | `false` | editor |
| `core.pager` | `cat` | pager (also never started: stdout is a pipe) |
| `credential.helper` | empty (resets the helper list) | credential helpers |
| `diff.external` | empty | external diff |
| `commit.gpgSign`, `tag.gpgSign`, `push.gpgSign`, `log.showSignature` | `false` | signing on `commit`, `tag`, `push` and signature checks on `log`/`show` (`commit-tree` signs only with `-S`, verified) |
| `gpg.program`, `gpg.openpgp.program`, `gpg.x509.program`, `gpg.ssh.program` | `/usr/bin/false` | signing program, in case a path signs anyway |
| `submodule.recurse` | `false` | recursion into submodule repositories |
| `maintenance.auto`, `gc.auto` | `false`, `0` | background maintenance processes |

`invokeGit` keeps its `-c` options (`git.ts` L91–L116); they overlap on `core.fsmonitor`,
`core.hooksPath`, `submodule.recurse` and `maintenance.auto`, which is harmless.

Alternative: put the forced keys in `argv` with `-c`. Rejected: C12 builds its own `argv`
(`git-safe.ts` L77), so only the environment reaches C12's invocations without editing C12; and `-c`
values also land in `GIT_CONFIG_PARAMETERS`, which gives no precedence advantage over the repository
file.

### D5. Refused configuration and the listing that finds it

Some executable configuration cannot be overridden from outside the file: includes are followed by
every command (verified: an included file's `core.abbrev` was in effect; the existing listing with
`--includes` reads it as well), `extensions.partialClone` is read as a repository format extension,
and per-name keys (`remote.<name>.uploadpack`, `merge.<driver>.driver`) cannot be enumerated without
reading the file. `invokeGit` therefore lists the repository's own configuration file first:

```
/usr/bin/git config --file <GIT_COMMON_DIR>/config --no-includes --name-only --list -z
```

run through `run()` with `cwd` `/` and no repository variables, so the listing itself discovers no
repository and follows no include (verified: the listing showed `include.path` and
`core.sshcommand` and did not apply the included file). Before the listing, `<GIT_COMMON_DIR>/config`
must be absent (a fresh `init`) or a regular file (`lstat`); a symlink or other type is refused,
because git would follow it to another file.

Refused keys (names compared lower-case, as the listing prints them; subsections kept):

| Pattern | Why it cannot be forced |
|---|---|
| `include.path`, `includeif.<cond>.path` | always followed; reads any file |
| `extensions.partialclone`, `remote.<name>.promisor` | enables lazy fetch from a remote the file names |
| `remote.<name>.uploadpack`, `remote.<name>.receivepack`, `remote.<name>.vcs` | per-remote program or remote helper |
| `credential.<url>.helper` | URL-scoped helper; `git-safe.ts` refuses it too |
| `core.gitproxy`, `core.alternaterefscommand` | multi-valued or per-alternate command |
| `merge.<driver>.driver`, `diff.<driver>.command`, `diff.<driver>.textconv` | per-driver program; an empty value is not inert |
| `extensions.worktreeconfig` | refused today (`git.ts` L125) |

`filter.<driver>.{clean,smudge,process}` and `.required` are cleared with `-c` from the same listing,
now before every subcommand instead of six (`git.ts` L140), as today's flags do. Git LFS repositories
therefore keep working without running `git-lfs`.

The refusal is `GitConfigRefused` with the offending key, never its value (values can hold tokens,
for example in URLs). It is surfaced like `alternatesWarning` today: `gitFailure`
(`git-identity.ts` L40–L42) maps it to an owner-facing Simplified Chinese message naming the key; the
gate returns `change_invalid` with that message as `output` (`gate.ts` L162); the worktree executor
fails setup with it (`failed(agent_start)`, `worktree.ts` L139–L151); the quiescence sampler and the
candidate executor fail with it, set `lastProgress` and keep their existing periodic re-sampling,
which is read-only and is refused again at the listing (`quiescence.ts` L86–L108,
`verification-port.ts` L119–L154). All three compare against `alternatesWarning` today and will use
one predicate for both warnings.

The listing runs once per `gitOperation` scope (`git-identity.ts` L90–L92) for each configuration
file, keyed by inode, size and modification time; any difference re-lists. Outside a scope it runs
for every call. Candidate creation runs one `hash-object` per file (`candidate.ts` L29), so listing
per call inside a scope would double its process count.

Alternatives: parse `.git/config` in TypeScript. Rejected: git's syntax (quoting, continuation lines,
subsection case rules) is easy to get subtly wrong, and the listing is git's own parser with includes
off. Refuse only the three proven keys. Rejected: the same classes have siblings that are as easy to
plant. Refuse every `http.*` key. Rejected for now: those settings do not execute programs and are
common in ordinary repositories (`http.postBuffer`); a cookie or TLS file option reads a file and sends
data only to the remote the owner configured. Recorded as a non-goal.

Authorization scope: the refused-key table is the whole scope of this automatic decision. A key not
in either table is honoured. A refused repository is never dispatched; the owner sees the key and
decides whether to remove it.

### D6. Lazy fetch off, version-checked

`GIT_NO_LAZY_FETCH=1` is set for every git invocation (verified: with it, attack 1 did not run its
script; without it, it did). It is defence in depth for dispatch calls, where the D5 refusal already
stops partial-clone repositories on any git version, and the main protection for C12 calls, which do
not run the D5 listing.

Git silently ignores an unknown environment variable, so support is checked once per process:
`/usr/bin/git --no-lazy-fetch version` must exit 0 (upstream release notes place the option and the
variable in Git 2.44; the check, not the number, decides). On failure every git call through `run()`
throws `GitUnavailable` with a message naming the missing capability. Observed support: 2.54.0 on the
development Mac, 2.56.1 on CI `ubuntu-24.04`; the `macos-15` job does not load this module.

Fallback considered: continue without the switch and rely on D5. Rejected because C12's paths would
then have no lazy-fetch protection; failing closed matches P5 and the owner's instruction to refuse
what cannot be neutralised.

### D7. What stays honoured for fetch and push

`remote.origin.url` (and the rest of `remote.origin.*` that does not name a program, such as
`fetch` refspecs, which C11 overrides with `--refmap=`) stays honoured: C11 fetches `origin` by name
(`candidate.ts` L50–L57) and C12 reads the URL and pushes to it (`git-safe.ts` L110–L115, L166–L169).
Transport authentication is unchanged: ssh with what `/usr/bin/ssh` reads for the account (its user
configuration and default identities; the runner passes no `HOME` or `SSH_AUTH_SOCK`, as today), or a
local-path remote. HTTPS with a repository-local credential helper did not work for C12 pushes before
this change (`credential.helper=` and `credential.*.helper` refusal in `git-safe.ts`) and now does not
work for C11's fetch either. A repository-local `core.sshCommand` is no longer honoured; host-specific
keys belong in the account's ssh configuration.

HIGH-3 is deferred to the origin-pin follow-up (owner decision 2026-12-15).
Changing `remote.origin.url` can redirect a push to a local repository whose hooks then run.
In separate changes, `repos` will pin the owner-confirmed origin URL at repository registration
and `verify` (C12) will refuse a push if the URL has changed. This change preserves local-path
remote hooks because C16 counts pushes using the remote's `reference-transaction` hook (D4).

### D8. Unknown outcomes in `outbound.ts`

Executor mapping, as exhaustive switches with a `never` default:

| Path | Result | Executor result |
|---|---|---|
| `agent.answer` via `deliver` | `delivered` | `completed` (unchanged) |
| | `no_waiter`, `no_lane_host` | `failed` with that error (unchanged: nothing was delivered or sent) |
| | `outcome_unknown` | `ambiguous` (new) |
| session `send`/`respond` | ok | `completed` (unchanged) |
| session `respond` | `transport_lost` with `response_write_unknown` or `write_outcome_unknown` | `ambiguous` |
| session `send` | `transport_lost` except `session_closed` or `lifecycle_closed` | `ambiguous` |
| | any other refusal | `failed` (unchanged) |
| any | thrown error | `ambiguous` (unchanged, L143–L145) |

`agent.answer` and `agent.turn` are `once` effects (`outbound.ts` L107). An `ambiguous` result makes
the row `unknown` and runs `onUnknown` in the same transaction; a `once` row is never claimable again
(`store/outbox-rules.ts` L240; INV-OUTBOX-006 test in `store/outbox-results.test.ts` L36). The dispatch
unknown hook (`unknown.ts` L46–L63) already handles `agent.answer`: it arms the resolution timer, and
when the timer finds the row still unconfirmed (L37–L45) the task moves to
`outcome_unknown(lost_contact | lane_host_lost)` (`lostContact`, L18–L30). From there
`nextGeneration` refuses `task.retry` (`domain/owner-commands.ts` L15 requires `failed`) and accepts
only `task.resolveUnknown` with `redispatch`, which starts a new attempt and never resends the old
answer. This is the "owner retry refused" option of the owner's instruction; no new state or command
is needed.

`interrupt` is `idempotent`; an ambiguous interrupt is re-run automatically by design, which is safe
for an interrupt. Its mapping is unchanged.

After #46, both answer executors use the session refusal contract in
`app/approval/answer/mapping.ts`. Codex turns a transport loss during a response into
`response_write_unknown` via `adapters/codex/session-runtime.ts` and `resolution.ts`, even if the
transport was already closed. A raw `connection_closed` returned directly by `respond` remains a
failure in both executors. For turns, `lifecycle.ts` forwards raw closure reasons from
`transport.ts` even during a write. Only the session and lifecycle guards prove no send began.

The approval relay maps the `tt` unknown delivery to `failed` with a distinct error only because
`relay.tt` is `idempotent`; C11's `agent.answer` is `once`, so `ambiguous` is the matching choice.

Alternative: `failed` with error `outcome_unknown`. Rejected: a failed `once` row reads as "not
delivered" to `onResult` consumers, and the uncertainty would live only in a string.

### D9. `matrix-core.ts` L145

`check((await endpoint.write(…)).written, "write failed")` accepts `"unknown"`. It becomes
`.written === true`. This is test-harness code (the crash child spawned by `crash-matrix.test.ts`);
the red evidence is the source assertion in task 5.4.

### D10. Tests and red-first evidence

- New `apps/core/src/dispatch/git-runner.test.ts` holds the attack tests and the runner tests. Each
  attack test runs against the unchanged code first; the failure is quoted in the commit body and the
  PR (AGENTS R11).
  - Attack 1: a fixture repository from `repository()` (`dispatch/testing.ts`) with
    `core.repositoryformatversion=1`, `extensions.partialClone=origin`, `remote.origin.promisor=true`,
    `remote.origin.url=ssh://example.invalid/x`, `core.sshCommand=<script that creates a marker>`, and
    one loose tree object removed. `digest(repo)` and `git(repo, ["ls-tree", "-r", "HEAD"])` must not
    create the marker and must reject with `GitConfigRefused` naming `extensions.partialclone`; a
    direct `run(repo, ["git", "ls-tree", "-r", "HEAD"], pinnedEnv)` (the C12 path, no listing) must
    not create the marker either.
  - Attack 2: `include.path` and `includeIf.gitdir:/.path` naming a FIFO outside the repository. A
    sentinel writer process blocks opening the FIFO for writing and creates a marker only if a reader
    opens it. The call must reject with `GitConfigRefused` naming the include key, the marker must not
    exist when the call returns, and the call must return before its timeout.
  - Attack 3: `process.env.PATH` set to `bin:/usr/bin` for the test (restored after), and
    `<repo>/bin/git` a script that creates a marker. `git(repo, ["rev-parse", "HEAD"])` and
    `run(repo, ["git", "--version"])` must return the real git's output and leave no marker. The same
    with a relative entry and a non-git tool name proves D3's `PATH` filter.
- Gate and worktree surfacing: `gate.test.ts` and `worktree.test.ts`.
- Outbound: `outbound.test.ts`, with a fake `deliver` and fake sessions, `registerUnknown`, and the
  injected scheduler driving the resolution window.

## Risks / Trade-offs

- [The listing and the invocation are separate reads] → a writer that edits `.git/config` between
  them can re-add a refused key for one call. Forced keys still win; lazy fetch stays off; an include
  of a FIFO or device is bounded by the per-call timeout (`git.ts` L158); the next listing refuses.
- [An extra `git config` process per scope] → bounded by D5's scope cache.
- [Legitimate repositories refused] → the message names the key; the owner removes it or moves it to
  the account configuration, which the runner never reads.
- [Old Command Line Tools without `--no-lazy-fetch`] → typed `GitUnavailable`; update the tools.
- [C12 paths still follow includes in C12's own listing] → open question 1.

## Migration Plan

None. No stored data changes. Rollback is reverting the change; existing tasks are unaffected, and
an attempt whose repository becomes refused mid-flight fails its next git effect with the owner
warning, as a changed alternates file does today.

## Open Questions

1. C12 follow-up: `verify/git-safe.ts` L78 lists configuration with `--includes` and its refusal regex
   (L82–L90) lacks includes, promisor remotes and per-name upload programs. Reusing this change's
   listing would close attack 2 on C12's paths. This does not change this change's specs or tasks.
2. Resolved (lead, 2026-12-14): `core-repo-onboarding` discovery runs its own hardened runner in
   `apps/core/src/repos/git.ts` and does not call this module's `git()`; this change does not touch it.