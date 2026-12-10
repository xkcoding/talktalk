# ADR 0003 — Dev conventions, quality gates, and CI

- **Status:** Accepted — signed off by the owner 2026-12-09
- **Date:** 2026-12-09
- **Deciders:** the owner (sign-off), Claude (lead)
- **Serves:** vision P8 (quality by mechanism), P9; AGENTS.md R5, R6, §5; ADR 0001 (stack), ADR 0002 (G1–G5)
- **Evidence:** `docs/research/dev-tooling-and-testing.md` (20+ repos, official docs, releases as of 2026-12-09)

## 1. Context

Agents write the code; the owner does not review it (P8). Quality must come from gates an agent
cannot talk its way past, that run fast enough to be run constantly, and that turn project rules
into checks with actionable messages. The owner's rule: prefer the newest tools where reasonable,
with explicit fallbacks. The repo has no remote yet; CI below assumes GitHub Actions.

## 2. Decision

### 2.1 Repository layout and toolchain

- Bun workspaces: `apps/core` (TS core, `bun build --compile`), `apps/shell` (React 19 + Vite 8 +
  `src-tauri/`), `packages/protocol` (shared message schemas, state enums — the single source of
  truth for `status.json`, ADR 0002 G5), `design/` (existing). Shared versions via Bun catalogs.
- `bunfig.toml`: `exact = true`, `minimumReleaseAge = 259200` (3-day quarantine), test-root guard.
- `mise.toml` pins bun, node (needed by Vite/Playwright/Tauri CLI) and tool binaries;
  `rust-toolchain.toml` pins Rust 1.100.1 with rustfmt + clippy; edition 2024.
- Boundary rule: `apps/shell` reaches the core only through `packages/protocol`; `apps/core` never
  imports the shell; enforced mechanically (§2.3).

### 2.2 TypeScript

TypeScript 7 `tsc --noEmit` is the type authority (7.1 when stable). `tsconfig.base.json`: `strict`,
`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`,
`erasableSyntaxOnly`, `noImplicitOverride`, explicit `types` (TS 7 defaults to `[]`). `bun check`
may be used as a faster local pre-gate only.

### 2.3 Lint, format, hygiene

| Concern | Tool (pinned exactly) | Fallback |
|---|---|---|
| Lint | oxlint 1.97 + oxlint-tsgolint (type-aware: no-floating-promises, no-misused-promises…), `denyWarnings`, `reportUnusedDisableDirectives: error` | tsrs backend when stable; last resort ESLint 10 + typescript-eslint |
| Format | oxfmt 0.82 (`sortTailwindcss`, `sortImports`, `sortPackageJson`) | Prettier 3.10 |
| Project rules | oxlint jsPlugins (custom rules with fix-it messages) | ast-grep rules |
| Boundaries | dependency-cruiser (layer rules from §2.1) | oxlint restricted imports |
| Dead code | knip 6 | — |
| Spelling / commits / secrets | typos, committed (Conventional Commits), gitleaks | — |

Custom rules (each message says what to do instead):
- motion: no JS animation libraries or layout-property animation (ADR 0001 M1–M5, M1-E1 allowlist);
- tokens and states: no raw colours/durations (G2); `status-tone`, `status-primitive`,
  `status-literal` (G5);
- safety: no literal paths into other apps' or agents' data (`~/.claude`, `~/.codex`,
  `Application Support/<other>`) outside an allowlisted adapter (AGENTS.md N1);
- tests: no wall clock, sleeps, polling or retries in tests; `mock.module` banned;
- suppressions require a reason; their count is a ratchet.

Ratchets (baselines may only shrink): suppressions, max file lines, knip findings, size of
agent-facing prompts.

### 2.4 Tests

- Runners: `bun test` (core, protocol), Playwright 1.65 WebKit (UI, e2e, design baselines). Vitest 5
  browser mode only if component tests need it.
- Layers: sans-IO units → property/model tests (fast-check) → integration on a real SQLite file with
  fake agents → opt-in real-agent contract suite (`TT_REAL_AGENTS=1`) → component → a few golden e2e
  journeys (Vite build + the real compiled core, temp HOME, fake agents; unmocked calls fail).
- Isolation preload (fail closed): temp HOME/TMPDIR and patched `os.homedir`; real home found via
  `os.userInfo()` for a write guard on agent homes and `~/Library/Application Support/*`; failing
  stand-ins first on PATH for `claude`, `codex`, `agy`, `omp`, `security` (call log fails the run);
  credential env scrubbed; loopback-only network.
- Determinism: core takes injected Clock / Scheduler / Random / IdGen; `retry: 0`; `--randomize`;
  new or changed tests pass `--rerun-each 10`; a skip needs `// quarantine: #issue reason`.
- Fake agents: scripted in-process fakes, fake stdio binaries, and versioned NDJSON replay
  transcripts (`<agent>-<scenario>-<cliVersion>.ndjson`); replay-only by default, explicit record
  mode, CI fails on a missing fixture, credentials redacted and refused.
- Protocol drift: types generated from pinned schemas (codex app-server, ACP) with a CI diff;
  bumping a pinned CLI re-records its transcripts in the same change.
- Invariant registry (`INV-<AREA>-NNN`, e.g. INV-DISPATCH-001 "an unknown outcome never authorizes
  a resend"); a meta-test fails when an invariant has no test. No coverage threshold.
- Regression rule: a fix ships with a test that fails on the pre-fix code with a real assertion;
  the PR quotes the failure; CI runs the new test at the merge base and requires it to fail.
- Test-writing rules: each rule tested once at the cheapest layer; assert what the user sees, not
  class names; assert correct, not current, behaviour; builders with overrides; table-driven
  variations; test lines ≤ source lines added.

### 2.5 Rust (thin shell)

`[workspace.lints]` clippy `all = deny` (+ `unwrap_used`, `panic`, `dbg_macro`); `cargo clippy
--all-targets --locked -- -D warnings`; `cargo fmt --check`; cargo-nextest with a `ci` profile
(`retries = 0`, slow-timeout + terminate-after); cargo-deny; cargo-shear.

### 2.6 Gate commands

| Command | Scope | Who |
|---|---|---|
| `bun run check:fast` | changed files and affected packages: format check, lint, typecheck, affected tests, `status:check` | agents before claiming done (paste the output); pre-push |
| `bun run check` | everything: the above repo-wide + knip, typos, boundaries, gitleaks, all tests, design gates (contrast, baselines), `openspec validate --all --strict`, Rust gates | CI; before a merge |

### 2.7 Hooks

- Git (lefthook): pre-commit on staged files (oxfmt --check, oxlint, typos, gitleaks); commit-msg
  (committed); pre-push (`check:fast`).
- Agents: one `scripts/gate` behind thin adapters — Claude Code (`.claude/settings.json`: Stop hook
  blocks until `check:fast` passes, honouring `stop_hook_active`; PostToolUse formats edited files;
  PreToolUse blocks `git commit --no-verify`), Codex (`.codex/hooks.json`, requires one-time
  `/hooks` trust), Antigravity (`.agents/hooks.json`), omp (`.omp/hooks/`).
- Hooks are conveniences; **CI is the gate** (hooks can be bypassed or untrusted).

### 2.8 CI (GitHub Actions)

- ubuntu: lint, format, typecheck, knip, typos, gitleaks, boundaries, core/protocol tests,
  non-visual design checks.
- macos-15 (arm64): Rust clippy/tests, Tauri build, `bun build --compile` + signing in a throwaway
  keychain + bundle verifier (signatures, entitlements per binary, LaunchAgent plist and
  `BundleProgram`), Playwright WebKit e2e and baselines.
- Path filters; one aggregate required `Check` job; actions pinned by SHA; `permissions: contents:
  read`; `persist-credentials: false`; concurrency cancel on PRs; zizmor on workflows.
- Dependencies: exact pins + 3-day release-age quarantine; Renovate (bun.lock + catalogs) with the
  same minimum age, Tauri npm packages and crates grouped — added when the repo has a remote.

### 2.9 Process

- PR template: OpenSpec change id, stage, verification commands with actual output, regression
  red-on-revert evidence, a visual before/after report for UI changes (neutree pattern, not a gate),
  model and harness used.
- LESSONS promotion: a lesson seen three times becomes a lint rule or guard test.
- AGENTS.md §5 (proposed text, owner edits): "Before reporting done: `bun run check:fast` and paste
  its output. CI runs `bun run check`. A fix ships with a test that fails without it."

### 2.10 Spike S3 before step 05: core packaging

Sign the compiled core with its own JIT entitlements and hardened runtime, place it via
`bundle.macOS.files` with `Library/LaunchAgents/<label>.plist` (`BundleProgram`), register via
`SMAppService.agent`, verify with a bundle-verifier script; also test whether a self-signed
code-signing identity keeps Keychain and Login Items approvals across rebuilds.

## 3. Consequences

- Positive: one fast gate for agents, one full gate for CI; project rules are executable; agent
  output is checked against fakes that cannot touch the owner's machine or credentials.
- Negative: custom rules and ratchets are code to maintain; macOS CI minutes cost ~10x Linux; Node
  remains a dependency next to Bun.
- Risks: oxlint type-aware rules are outside semver and oxfmt is 0.x (pin, upgrade in dedicated
  commits); TS 7.1 lands within weeks with stricter checks; Bun 1.4 is a recent rewrite (`tsc` stays
  the type authority); hooks have continuation caps and trust prompts (CI stays authoritative).

## 4. Alternatives considered

- Biome 2 (single binary): the type-aware rules we would gate on are nursery; oxlint is the
  convergent choice in the studied repos.
- ESLint + typescript-eslint: slowest; needs a TS 6 API alias under TS 7.
- Vite+ all-in-one: manages Node rather than Bun, pins a tsrs RC; revisit when tsrs is stable.
- Turborepo / Nx / moon: unnecessary for three packages.
- Coverage thresholds: replaced by the invariant registry and regression proof.
- Pixel baselines as the only UI evidence: kept for design artifacts (G3/G5) on one pinned runner;
  PRs also carry a before/after report.
