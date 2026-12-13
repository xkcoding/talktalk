# Developer guide

How to set up, verify, and extend the talktalk repository. The decisions behind it are in
`docs/architecture/adr/0003-dev-conventions-and-ci.md` (ADR 0003); this page is the how-to.

## Install

```sh
mise install            # bun, node, typos, committed, gitleaks, actionlint, zizmor,
                        # cargo-nextest, cargo-deny, cargo-shear, openspec (mise.toml)
rustup show             # installs the Rust toolchain pinned in rust-toolchain.toml
bun install             # exact pins from bun.lock; versions younger than 3 days are refused
bun run hooks:install   # lefthook git hooks (opt-in; see "Git hooks")
bun install --cwd=design   # optional: enables the design gates in `bun run check`
```

Notes:

- `bun install` never runs dependency lifecycle scripts unless the package is trusted
  (`bun pm untrusted` lists the blocked ones). Keep it that way.
- If another `cargo` (e.g. Homebrew's) comes before `~/.cargo/bin` on your `PATH`, plain `cargo`
  ignores `rust-toolchain.toml`. The gate scripts put rustup's proxies first; in your own shell use
  `~/.cargo/bin/cargo` or fix your `PATH`.

## The two gate commands

| Command | What it runs | When |
|---|---|---|
| `bun run check:fast` (`scripts/gate`) | Changed files vs. the merge base with `main` (committed, staged, unstaged, untracked) and the packages they affect: `oxfmt --check`, `oxlint` (type-aware + project rules), CSS motion check, `tsc --noEmit`, the affected packages' tests, new/changed test files with `--rerun-each 10`, Rust gates if Rust files changed, `design status:check` if `design/` changed | Before you claim done (paste the output). Git pre-push. Agent stop hooks run a `--quick` subset. |
| `bun run check` (`scripts/check`) | Everything, repo-wide: the above plus knip, ratchets, typos, gitleaks (history + working tree), dependency-cruiser boundaries, `openspec validate --all --strict`, Vite build, `bun build --compile` of the core, `cargo fmt --check`, `cargo clippy --all-targets --locked -- -D warnings`, `cargo nextest run --profile ci`, `cargo deny check`, `cargo shear`, actionlint + zizmor, design `verify` | CI; before a merge |

Both print a summary table and exit non-zero on any failure. A missing tool is a failure, not a
skip; the only skips are explained in the table (e.g. design gates when `design/node_modules` is
absent). Options:

- `scripts/check --group=ts,rust,shell,workflows,design` — run a subset (CI splits Linux/macOS work).
- `scripts/check --visual` — also run the Playwright design gates (`contrast`, `screens:baseline`).
  Pixel baselines are pinned to one runner (macOS CI), so they are off by default locally.
  To (re)make shell baselines on that runner, run the CI workflow manually with
  `shell-baselines: true` and commit the `shell-baselines` artifact into `apps/shell/test/baseline/`;
  a failing visual run uploads its actual, expected and diff images as `shell-playwright-results`.
- `scripts/gate --quick` — skips `--rerun-each 10`, Rust and design gates (agent stop hooks).
- `scripts/gate --files-from=<file>` — check the listed files instead of the changes vs. `main`.

Individual tools: `bun run fmt`, `fmt:check`, `lint`, `typecheck`, `test`, `knip`, `typos`,
`deps:check`, `ratchet`.

## Optional: sccache for Rust builds

Every worktree (each agent lane) has its own `target/` and compiles every Rust dependency from
scratch. sccache shares compiled crates between worktrees. It is optional; the decision, scope
and risks are in ADR 0004 (`docs/architecture/adr/0004-optional-sccache.md`).

- **Install:** `brew install sccache` (not pinned in `mise.toml`, because nothing requires it).
- **How it is picked up:** the Rust gates of `bun run check` and `bun run check:fast`
  (`cargo clippy`, `cargo nextest`) set `RUSTC_WRAPPER=sccache` only when `sccache` is on `PATH`,
  you have not set `RUSTC_WRAPPER` yourself, `TT_NO_SCCACHE` is unset or empty, the run is not CI
  or a Codex sandbox, no `SCCACHE_*` variable other than local-cache settings is set (a remote
  backend such as `SCCACHE_BUCKET`, or `SCCACHE_CONF`, turns it off), and `sccache rustc -vV`
  succeeds against the gate's own server. Otherwise cargo runs plain rustc. The `rust` row of the
  gate table says `sccache on (…)` or `sccache off: <reason>`. The gate also sets
  `SCCACHE_CLIENT_SIDE=1`, `SCCACHE_CACHE_SIZE=10G` and `SCCACHE_BASEDIRS=<worktree>` unless you
  set them, and always `SCCACHE_CONF=/dev/null` (your sccache config file is ignored),
  `SCCACHE_SERVER_UDS=~/Library/Caches/talktalk/sccache.sock` (its own server, never one you
  started) and `SCCACHE_IGNORE_SERVER_IO_ERROR=1` (if that server dies, compiles fall back to
  plain rustc). Your own `cargo` or `bun --cwd=apps/shell run tauri dev` calls are not wrapped;
  export `RUSTC_WRAPPER=sccache` in your shell if you want them to be.
- **Disable:** `TT_NO_SCCACHE=1 bun run check` (any non-empty value, including `0` or `false`,
  disables), or set `RUSTC_WRAPPER` to something else (an empty value means no wrapper).
- **Stats and cleanup:** the gate's server answers on its own socket, so prefix the commands:
  `SCCACHE_SERVER_UDS=~/Library/Caches/talktalk/sccache.sock sccache --show-stats` (hit rate,
  cache location and size), likewise `--zero-stats` and `--stop-server`. The cache lives in
  `~/Library/Caches/Mozilla.sccache` and is safe to delete when the server is stopped. If a build
  looks wrong, rule the cache out with `cargo clean` and `TT_NO_SCCACHE=1 bun run check`.
- **Sandboxed lanes** (Codex workspace-write, the talktalk lane profile) cannot reach the sccache
  server, so the gate falls back to plain rustc there; the build never fails because of sccache.

## Tests

Runners: `bun test` for `apps/core`, `packages/*` and `scripts/`; Playwright WebKit for UI/e2e
(later). Run from the repo root or from a package directory: every directory that holds tests has
a `bunfig.toml` that preloads `packages/testkit/src/preload.ts`; a test (`test-roots.test.ts`)
fails if one is missing.

### Isolation (fail closed)

The preload runs before every test file:

- `HOME`, `TMPDIR`, `XDG_*` point into a fresh temp directory; `os.homedir()`/`os.tmpdir()` return it.
  The root `talktalk-test-XXXXXX` is created under the caller's `TMPDIR` (a nested run lives inside
  its parent's root) with an `owner.json` marker (pid, `ps` start time).
- A run never removes its own root: Bun 1.4's test runner emits no `process` `exit`, runs a global
  `afterAll` per file under `--parallel`, and SIGKILL skips every handler. Instead each run first
  reaps stale sibling roots (`packages/testkit/src/isolation/roots.ts`): only marked roots, owned by
  this uid, real directories, without a non-empty `violations.log`, unchanged for 60 s, whose owner
  pid is gone or was reused (different start time), and hands up to 16 of them to one detached
  worker (`reap-tree.ts`, own session, stdio ignored). A root is kept whole while anything below it
  has a non-empty `violations.log` or a nested root has a live owner or no marker; the worker walks
  the whole tree for this, with no entry limit, before it moves anything. Roots with violations stay
  for inspection; tests that provoke violations on purpose run their child in a scratch `TMPDIR`
  and delete it themselves.
- Claim and delete (worker): the root is renamed into a fresh private `talktalk-reap-XXXXXX`
  directory (nothing can be replaced; a reaper that loses the race removes its own empty one),
  checked again (dev/ino, owner pid and start, the whole tree), then deleted depth first without
  following symlinks. In each directory the `violations.log` is checked right before it goes (a
  non-empty one stops the delete and stays) and `owner.json` goes last, so an interrupted delete
  leaves every remaining root marked and resumable. The worker outlives the test run, so a multi-GB
  root is not cut off by the startup budget, and touches its reap directory at least every 1000
  entries, so an active delete never looks abandoned. A root that fails the re-check goes back to
  its name, or into a `talktalk-kept-XXXXXX` directory that is never removed automatically.
- Leftover reap directories (named exactly as `mkdtemp` names them, owned by this uid, real
  directories, unchanged for 1 h) are `rmdir`'ed when empty or holding only an empty directory (the
  last step of an interrupted delete). One that holds exactly one `talktalk-test-*` root passing
  every check above is resumed like a fresh root. Anything else in a leftover keeps it for manual
  cleanup.
- Work per run at startup is bounded: one 3 s deadline and one count of 16 removals shared by
  leftovers and roots, uniform random samples of 64 roots and 64 leftovers processed in random
  order, and `ps` limited to the time left (at most 2 s). Listing reads the whole tmp directory once
  (names only); its cost grows with the number of entries there. Validation and deletion run in
  the worker, outside this budget.
- Threat model: accidental deletion, not a same-uid adversary. A same-uid unsandboxed process can
  already delete anything the reaper could, and agent lanes run sandboxed without write access to the
  user tmp directory outside their lane tmp. The reaper guards against the wrong directory, live and
  evidence roots, symlinks inside a tree and concurrent reapers; names are compared
  case-insensitively (APFS). A directory named `owner.json` is not a marker and is deleted like any
  other; if a directory cannot be removed at the end because an entry appeared meanwhile, its marker
  is written back so it stays resumable. The worker exits 1 when a delete stopped part-way, and
  `Isolation.reaped` resolves with that status or with a failed launch. Residual risks, accepted
  under this model: a same-uid swap of a directory inside a claimed tree for a symlink mid-walk (the
  window is now the whole detached delete, minutes for a large root); an append to a
  `violations.log` between its check and its unlink (only a writer that outlived its dead owner can
  do that); a worker suspended for more than 1 h, after which a later run may resume the same tree
  (both delete only what passed validation).
- Roots without `owner.json` (created before markers existed), `talktalk-kept-*` directories and
  non-empty `talktalk-reap-*` directories that cannot be resumed (for example a delete interrupted
  under the old `rm -rf`, which removes markers early) are never removed automatically. To clean
  them up, make sure no test run is active, list them, review, then delete them by hand:
  `find "${TMPDIR:-/tmp}" /private/tmp -maxdepth 1 -name 'talktalk-test-*' -type d -user "$(id -u)" ! -exec test -e '{}/owner.json' ';' -print`
  and `find "${TMPDIR:-/tmp}" /private/tmp -maxdepth 1 \( -name 'talktalk-kept-*' -o -name 'talktalk-reap-*' \) -type d -user "$(id -u)" -print`.
- Writes under the real `~/.claude`, `~/.claude.json`, `~/.codex`, `~/.gemini`, `~/.omp`, `~/.agents`
  and `~/Library/Application Support` throw (the real home comes from `os.userInfo()`, not `$HOME`).
- `claude`, `codex`, `agy`, `omp`, `security` are blocked: spawning them throws, and failing
  stand-ins are first on `PATH` for indirect calls (shell scripts).
- Only allowlisted environment variables survive (no tokens, keys, `SSH_AUTH_SOCK`, …), and child
  processes get the scrubbed environment (Bun.spawn otherwise inherits the startup environment).
- Network is loopback/Unix-socket only; `Bun.serve` binds `127.0.0.1` by default.

Every guard both throws and appends to a violation log; a global `afterAll` fails the run if the log
is non-empty, so code that swallows the error still fails. `packages/testkit/test/guards.test.ts`
proves each guard by running a fixture that does the forbidden thing and swallows the error.

Known limits: guards patch JS APIs, so native code or a child process that changes its own
environment is not contained (child processes do get the temp `HOME` and the stand-ins on `PATH`).
Hooks and guards are a safety net; CI is the gate.

### Test-writing rules (ADR 0003 §2.4)

- Test each rule once, at the cheapest layer: sans-IO unit → property/model → integration with
  fake agents → opt-in real-agent contract suite (`TT_REAL_AGENTS=1`) → component → a few e2e journeys.
- Assert what the user sees, not class names or internals. Assert correct behaviour, not current
  behaviour.
- Builders with overrides for fixtures; table-driven (`test.each`) for variations.
- Test lines added ≤ source lines added.
- Determinism: inject Clock / Scheduler / Random / IdGen. The `talktalk/test-determinism` rule
  bans `Date.now()`, `new Date()`, `performance.now()`, timers, `Bun.sleep`, polling loops,
  `mock.module`, retries and `.only` in `*.test.ts`. Tests run with `--randomize`; new or changed
  test files must pass `--rerun-each 10` (the fast gate does this).
- A skip needs `// quarantine: #<issue> <reason>` on the line above.
- A fix ships with a test that fails on the pre-fix code with a real assertion; quote that failure
  in the PR.
- Invariants: register `INV-<AREA>-NNN` in `packages/protocol/invariants.json` and name the id in
  the test title. `packages/protocol/test/invariant-registry.test.ts` fails when a registered
  invariant has no test or a test names an unregistered one. There is no coverage threshold.

## Project rules (lint)

Custom rules live in `scripts/lint-rules/` and run inside oxlint as a JS plugin (`.oxlintrc.json`
→ `jsPlugins`). Every message says what to do instead.

| Rule | Enforces |
|---|---|
| `talktalk/no-js-animation` | ADR 0001 M1/M1-E1/M2: no JS animation libraries, no `requestAnimationFrame` motion, no layout-property keyframes/transitions, `morphicons` only under `apps/shell/src/icons/`, spring parameters from tokens |
| `talktalk/no-foreign-data-paths` | AGENTS.md N1: no literal paths into other agents' homes or other apps' `Application Support`; allowlisted directories are listed with reasons in `.oxlintrc.json` overrides |
| `talktalk/test-determinism` | ADR 0003 §2.4 determinism rules, `*.test.ts` only |
| `talktalk/suppression-reason` | `oxlint-disable…`/`eslint-disable…` must end with `-- <reason>`; `@ts-ignore`/`@ts-nocheck` are banned and `@ts-expect-error` needs a description (`typescript/ban-ts-comment`) |
| CSS motion (`scripts/lint-rules/check-css.ts`) | ADR 0001 M2 for `.css` files (oxlint does not parse CSS) |

### Adding a rule

1. Write `scripts/lint-rules/rules/<name>.ts` exporting a `Rule` (ESLint-compatible `create(context)`,
   see `scripts/lint-rules/types.ts`). The message must name the rule's source (ADR/AGENTS.md) and
   the fix.
2. Register it in `scripts/lint-rules/plugin.ts` and enable it in `.oxlintrc.json` (use `overrides`
   to scope it, e.g. tests only).
3. Add `scripts/lint-rules/fixtures/<name>/bad.ts` (mark every line that must be reported with
   `/* bad */`) and `good.ts` (must produce nothing), and add the rule to the table in
   `scripts/lint-rules/test/rules.test.ts`.
4. `bun test scripts/lint-rules` must pass; `bun run lint` must be clean on the repo.

A lesson seen three times in `docs/agents/LESSONS.md` becomes a rule or a guard test.

## Ratchets

`bun run ratchet` compares against `scripts/ratchet/baseline.json`:

- `suppressions`: lint/TS suppressions, `#[allow]`/`#[expect]`, quarantined tests in `apps/`, `packages/`, `scripts/`;
- `maxFileLines`: source files over `limit` (400) lines; existing oversized files may not grow;
- `knipFindings`: unused files, exports and dependencies (`bun run check` runs knip through this ratchet).

Baselines may only shrink. When a number improves the check fails as *stale* until you run
`bun run ratchet:update`, which lowers baselines and refuses to raise them. Raising a baseline is a
hand edit that must be justified in the PR.

## Git hooks

Git hooks are opt-in: `bun run hooks:install` installs lefthook (`lefthook.yml`). Nothing installs
them implicitly — `package.json` sets `"trustedDependencies": []` so lefthook's npm postinstall
(which would run `lefthook install`) is blocked, and `lefthook.yml` sets `no_auto_install: true` so
`lefthook run` does not install them either. Once installed: pre-commit runs `oxfmt --check`,
`oxlint`, `typos` and `gitleaks` on staged files; commit-msg runs `committed` (Conventional
Commits, `committed.toml`); pre-push runs `scripts/gate`. Never use `--no-verify`.

## Agent hooks

One implementation (`scripts/hooks/*.ts`), thin adapters per agent:

| Agent | File | Session start | Stop / turn end | After edit | Before shell |
|---|---|---|---|---|---|
| Claude Code | `.claude/settings.json` | `session-start.ts` | `stop.ts` (honours `stop_hook_active`) | `format.ts` (oxfmt) | `guard-shell.ts` |
| Codex | `.codex/hooks.json` | same | same | same (paths parsed from `apply_patch`) | same |
| Antigravity | `.agents/hooks.json` | same | same (`continuationActive`) | same | same |
| omp | `.omp/hooks/pre/talktalk.ts` | — (one baseline per worktree) | same | same | same (in-process) |

`guard-shell.ts` denies `git commit --no-verify`/`-n`, `--no-verify` on any git command,
`LEFTHOOK=0` and `core.hooksPath` changes.

### What the stop hook gates

- **Only this session's changes.** `session-start.ts` records a fingerprint (content hash) of every
  dirty code/config file when the session starts, under `.git/talktalk-hooks/`. At stop, only files
  whose content changed since then are checked, so other agents' uncommitted work in the same tree
  does not block you. If a session has no baseline (hooks added mid-session, omp), the first stop
  records one and does not block.
- **Only code and configuration**: `apps/`, `packages/`, `scripts/`, `.github/`, `.config/`, the
  agent config directories and root files. Markdown, `docs/`, `design/`, `openspec/` and `spikes/`
  never block.
- **Only the fast subset**: `scripts/gate --quick --files-from=<session files>` runs format, lint,
  CSS motion, typecheck of the affected projects and their tests once (a few seconds).
  `--rerun-each 10`, Rust and design gates run on pre-push (`bun run check:fast`) and in CI.
  Typecheck is per project, so it also reports errors in other files of an affected package.
- **Opt-out for orchestrators**: set `TALKTALK_GATE_SKIP_STOP=1` in the environment of a session
  whose working tree holds other agents' in-progress work (e.g. a coordinator dispatching lanes).
  Content hashes cannot tell who edited a file in a shared tree; the opt-out is explicit instead.

One-time steps: Codex skips project hooks until you review them in `/hooks`; Claude Code asks you to
review hook changes in `/hooks`; omp must be started at the repo root. Hooks can be bypassed —
CI (`bun run check`) is the gate.

## Follow-ups

- `design/` is not a Bun workspace member yet (it has its own `package.json` and lockfile); the
  full gate calls `bun run …` inside `design/`. Folding it into the workspace is a separate change.
- dependency-cruiser parses TypeScript with swc because TypeScript 7.0 has no compiler API it can
  use; switch back to the TypeScript parser with TypeScript 7.1.
- Core signing, the bundle verifier and LaunchAgent placement in CI wait for spike S3 (ADR 0003 §2.10).
- Renovate is added when the repo has a remote (ADR 0003 §2.8).
