# Proposal: dispatch-git-runner-hardening (C11 follow-up to `u1-dispatch-lanes`)

- **Stage:** 06 (build), `docs/process/stages.md`. Slice 1 follow-up in the owning module, scheduled
  by the owner (2026-12-14) to land before C16 `slice1-closed-loop-e2e` resumes.
- **Owner:** C11 `u1-dispatch-lanes`, which owns `apps/core/src/dispatch/**`. No other module's path
  is edited.
- **Serves** `docs/product/vision.md`: §5 U1 (dispatch an OpenSpec change to a local coding agent; the
  core that supervises it must not run code the repository planted), §5 U2 ("the answer flows back to
  the right lane" once, so an answer whose delivery is unknown is never sent twice), §4 P3 (explicit
  scope: the core runs only the programs it chose, never commands named by repository configuration),
  P5 (honest durability: "an unknown outcome never authorizes an automatic retry") and P8 (quality by
  mechanism: a typed refusal and an exhaustive outcome switch instead of string checks).
- **Depends on:** `lane-host-forward-failpoints` (C7 follow-up, merged as #41), which introduced
  `DeliveryOutcome = "delivered" | "no_waiter" | "no_lane_host" | "outcome_unknown"` and the
  `{ written: "unknown", code: "outcome_unknown" }` write variant
  (`apps/core/src/lanes/endpoint/endpoint.ts` L50–L58, L262–L316). Aligned with the drafted sibling
  `approval-unknown-write-outcome` (C8/C13), whose proposal lists `dispatch/outbound.ts` and
  `dispatch/matrix-core.ts` as C11 work it does not do ("Open question for the owner").
- **Consumers:** C16 `slice1-closed-loop-e2e` (every journey dispatches on a registered fixture
  repository with a local bare `origin`, `specs/slice1-acceptance/spec.md` L66, L78, and counts pushes
  from a `reference-transaction` hook log on that remote, `design.md` L56); C12 `u1-verify-finalize`,
  which imports `run` and `git` from `dispatch/git.ts` (`verify/git-safe.ts` L6, `verify/push-pr.ts`
  L3, `verify/archive.ts` L7, `verify/lock.ts` L7, `verify/inputs.ts` L5, `verify/verify-dir.ts` L16);
  and `core-repo-onboarding`, whose discovery now runs its own hardened runner in
  `apps/core/src/repos/git.ts` (lead decision, see Risks). This change does not edit or duplicate
  the discovery runner under `apps/core/src/repos/`.

## Why

Part A. `run()` in `apps/core/src/dispatch/git.ts` (L23–L89) spawns `cmd[0]` through the daemon's
inherited `PATH` (L37) and, for git, turns off only system and global configuration (L42–L43). Every
git call against an owner-registered repository therefore honours that repository's own
`.git/config`, runs inside the unsandboxed core daemon, and the daemon holds Keychain access. An
independent reviewer proved on a scratch repository, and this draft reproduced the first item with
`/usr/bin/git` 2.54.0 on 2026-12-15:

1. With `extensions.partialClone=origin`, `remote.origin.promisor=true`, `core.sshCommand=<script>`
   and one missing tree object, a read-only `git ls-tree` ran `<script>` (lazy fetch from the promisor
   remote). With `GIT_NO_LAZY_FETCH=1` the script did not run.
2. `include.path=<file outside the repository>` is read by every git command. The runner's own
   configuration listing, `config --includes --list` (`git.ts` L121), reads it too.
3. With a relative `PATH` entry (`bin:/usr/bin`), `Bun.spawnSync(["git", …], { cwd: repo })` ran
   `<repo>/bin/git`. The same lookup serves `openspec` (`dispatch/gate.ts` L150) and C12's `gh` and
   `openspec` calls through the same `run()`.

The existing defences cover part of the surface: `core.fsmonitor=false`, `core.hooksPath=/dev/null`
and a protocol allowlist (`git.ts` L91–L116), and filter drivers cleared only before six subcommands
(L119–L130, L140). Every other spawn site in the core pins `PATH=/usr/bin:/bin` (for example
`dispatch/lane-start.ts` L98, `dispatch/injection-scan.ts` L62, `lanes/records.ts` L91), and
`verify/sandbox.ts` L146 resolves an absolute git.

Part B. `dispatch/outbound.ts` L131–L133 maps every `deliver` result other than `delivered` to
`{ kind: "failed", error: outcome }`. Since #41, `deliver` returns `outcome_unknown` when the
`lane.ttReply` frame was sent and the connection closed before `lane.ttDelivery`
(`endpoint.ts` L271): the answer may already be with the agent. `failed` reads as "not sent",
contradicting INV-OUTBOX-002 and the C11 requirement "Unknown outcomes of agent-bound sends"
(`openspec/changes/u1-dispatch-lanes/specs/dispatch/spec.md` L488–L508). L140 also maps only the C8
refusal reason `write_outcome_unknown` to `ambiguous`, so C8's `response_write_unknown`
(`adapters/codex/resolution.ts` L166), the unknown outcome of an answer written through the session,
becomes `failed` too. In the test-only crash child, `dispatch/matrix-core.ts` L145 checks
`.written` truthily, and the string `"unknown"` passes that check.

## What Changes

- **Process layer (`run()`), every git invocation through C11's runner, including C12's:** git runs
  as `/usr/bin/git`; the environment is pinned (`PATH=/usr/bin:/bin`, nothing inherited, caller
  additions limited to an allowlist of repository-identity and author keys); `GIT_NO_LAZY_FETCH=1`;
  a fixed set of executable configuration keys is forced to inert values through
  `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n`; a git without the lazy-fetch switch is
  refused with a typed error. Non-git programs started by `run()` keep the inherited `PATH` minus
  every empty or relative entry.
- **Repository layer (`git()`/`tryGit()`):** before invoking git against a repository, the runner
  lists the repository's own configuration file without following includes and refuses, with a typed
  error naming the key, configuration it cannot neutralise (includes, partial clone and promisor
  remotes, per-remote upload/receive programs and remote helpers, URL-scoped credential helpers,
  `core.gitProxy`, `core.alternateRefsCommand`, merge drivers, diff commands and text conversions, a
  configuration file that is not a regular file). Filter drivers are cleared before every subcommand.
  The refusal reaches the owner through the existing paths: the dispatch gate's `change_invalid`, and
  the owner-visible warning used today for a changed alternates file.
- **Outbound mapping:** `agent.answer` and `agent.turn` executors map an unknown outcome to
  `ambiguous` through exhaustive switches: `deliver`'s `outcome_unknown`, and C8's
  `transport_lost` refusals with reason `write_outcome_unknown` or `response_write_unknown`. The `once`
  row then becomes `unknown` and the existing unknown hook routes the task to the owner; the task never
  becomes `failed` from this path, so `task.retry` is refused and only `task.resolveUnknown`
  (`redispatch`) can start new work. `no_lane_host` and `no_waiter` stay `failed`.
- **Test harness:** `matrix-core.ts` L145 checks `.written === true`.
- Red tests first for each proven attack and for the outbound mapping.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `dispatch` (introduced by C11 `u1-dispatch-lanes`, not yet archived, so the delta uses ADDED
  requirements): adds the pinned git program and environment, neutralised and refused repository
  configuration, the transport inputs that stay honoured, unknown outcomes of answer deliveries and
  session writes, and their critical errors.

## Current workflow and evidence

- `git.ts` L36–L44: the environment is built explicitly, so nothing but `PATH` is inherited today;
  `PATH` is `process.env["PATH"]` and `cmd[0]` is the bare name `git`.
- Pushes happen only in C12: `verify/push-pr.ts` `push` → `safeGit(lane).push` → `run()` with
  `-c core.sshCommand=ssh -c credential.helper=` and refusal of `remote.origin.pushurl`,
  `credential.*.helper` and others (`verify/git-safe.ts` L9–L36, L82–L90, L166–L169). The runner's
  environment carries no `HOME` and no `SSH_AUTH_SOCK`, and global configuration is `/dev/null`, so a
  push today authenticates only through `ssh` with what `ssh` itself reads for the account (its user
  configuration and default identities) or through a local-path remote. C11 itself never pushes; its
  only network call is `fetch origin` in `dispatch/candidate.ts` L49–L58.
- `/usr/bin/git` versions: 2.54.0 (Apple Git-157) on the development Mac (2026-12-15); 2.56.1 on the
  CI `ubuntu-24.04` job that runs `scripts/check --group=ts` (run 49430786204, "Getting Git version
  info"). Both accept `--no-lazy-fetch`. The `macos-15` job runs only `apps/core/src/lanes` and
  `packages/testkit/src/sandbox` suites (`.github/workflows/ci.yml` L109–L118), which do not import
  `dispatch/git.ts`.

## Scope and non-goals

In scope: `apps/core/src/dispatch/{git.ts,git-identity.ts,outbound.ts,matrix-core.ts,gate.ts,worktree.ts,quiescence.ts,verification-port.ts}`,
their tests, a new `apps/core/src/dispatch/git-runner.test.ts`, and this change directory.

Non-goals:

- C12's own configuration probe and refusal list (`verify/git-safe.ts` L78–L90 lists configuration
  with `--includes` and does not refuse includes or promisor remotes). C12 inherits the process-layer
  hardening through `run()` without edits; aligning its probe is a C12 follow-up (design, Open
  Questions).
- The discovery runner of `core-repo-onboarding` under `apps/core/src/repos/`.
- Pinning `openspec` and `gh` to absolute tool paths (as `verify/runner.ts` L69 does with
  `toolPath`). This change only removes relative and empty `PATH` entries for them.
- `http.*` settings (proxy, cookie file, TLS files). They do not execute programs; see design D5.
- Sandboxing the core's own git under Seatbelt (design D1, alternative).
- C13 `tt` deliveries (`app/approval/questions/register.ts`, sibling change) and interrupts
  (`agent.interrupt` is `idempotent`; its mapping is unchanged).
- New protocol states, reasons or error codes, and owner-approved external checks (not in Slice 1).

## Guardrails and human review points

- Production behaviour that must stay: worktree creation, candidate creation, gate validation and
  C12 push, fetch, merge-tree and archive keep working on a repository whose configuration holds only
  ordinary keys (including Git LFS filter entries, which are cleared as today). The C11, C12 and
  `crash-matrix` suites run unmodified except where a task names the file.
- Pushes keep the owner's transport: `remote.origin.url` is honoured; `ssh` is `/usr/bin/ssh`; apart
  from `PATH`, no variable that `ssh` reads changes. A local bare remote's own hooks still run (C16
  relies on them).
- Every refusal names the configuration key and never its value.
- Review point: the refused-key list (design D5) is a security boundary. Adding a key is a C11 change
  with a red test; removing one needs the owner.

## Success criteria

- The three proven attacks are red tests that fail on the unchanged code and pass afterwards: the
  lazy-fetch script never runs, the file named by `include.path` is never opened, and `<repo>/bin/git`
  never runs.
- A repository with a refused key is refused at the dispatch gate with `change_invalid` naming the
  key, before any git command other than the configuration listing runs against it.
- An `agent.answer` whose delivery returns `outcome_unknown` leaves its outbox row `unknown`, calls
  `deliver` exactly once across drains and a core restart, moves the task to `outcome_unknown` when
  the resolution window expires, and `task.retry` is refused for that task.
- `openspec validate --all --strict` and `bun run check:fast` exit 0.

## Security considerations

- Threat: a registered repository's configuration, or a lane agent able to write it, makes the
  unsandboxed core daemon execute a program or read a file of its choosing. After this change the core
  executes only `/usr/bin/git`, `/usr/bin/ssh` and git's own helper programs from git's exec path for
  git work, and reads only the repository's own configuration file.
- Residual: the configuration listing and the git invocation are separate reads. A writer that edits
  the configuration between them can re-add a refused key for one call. Forced keys still apply
  (environment configuration takes precedence over the repository file), lazy fetch stays off, and a
  hanging include is bounded by the per-call timeout (design, Risks).
- No credential handling changes. The runner never adds `HOME`, `SSH_AUTH_SOCK` or credential
  variables, and the new refusals and tests never print configuration values.

## Risks and dependencies

- Risk: a repository that relies on repository-local executable configuration (a local
  `core.sshCommand`, a merge driver, a text conversion) is refused or behaves differently. The refusal
  names the key; `ssh` host settings belong in the account's ssh configuration.
- Risk: development machines whose `/usr/bin/git` lacks `--no-lazy-fetch` get a typed refusal for
  every git call until the Command Line Tools are updated (design D6).
- Risk: dispatch tests on a development Mac now use Apple's git instead of a Homebrew git earlier on
  `PATH`.
- Decided (lead, 2026-12-14): `core-repo-onboarding` discovery does not use this module's `git()`.
  After its review it runs its own hardened runner in `apps/core/src/repos/git.ts` (absolute
  `/usr/bin/git`, `GIT_NO_LAZY_FETCH=1`, hooks and network protocols disabled), so this change does
  not affect its tests and does not edit `apps/core/src/repos/`.
- Dependency: the sibling `approval-unknown-write-outcome` names C8's unknown refusal
  `transport_lost` / `response_write_unknown`; if C8 changes that literal, task 5.2 adapts the set.
