# Dev tooling, quality gates, and testing — research (2026-12-09)

Input for ADR 0003 (dev conventions + CI). First-hand sources: shallow read-only clones (deleted
after reading; no third-party scripts run), official docs, GitHub releases, npm registry. Owner rule:
prefer the newest tools where reasonable, with explicit fallbacks.

## 1. Repos studied

| Group | Repos |
|---|---|
| TS/Bun agent apps | pingdotgg/t3code, anomalyco/opencode (ex sst), stablyai/orca, multica-ai/multica, botiverse/raft-source (release mirror), yetone/magpie, anthropics/claude-code-action |
| Tauri 2 apps | gitbutlerapp/gitbutler, mountain-loop/yaak, clash-verge-rev, screenpipe, spacedriveapp/spacedrive, CapSoftware/Cap (now GPUI), tauri-apps/tauri, plugins-workspace, create-tauri-app |
| Testing deep-dive | openai/codex, opencode, t3code, orca, magpie, multica, zed (ACP, gpui), agentclientprotocol (spec, SDKs, acp-tck), gitbutler, temporalio/sdk-typescript |
| UI conventions | neutree-ai/ui |

## 2. Convergent patterns (3+ repos)

1. One AGENTS.md is the source; `CLAUDE.md` = `@AGENTS.md`; an explicit "Verification" command list.
2. **Changed-scope gate for agents** (`check:changed` / `lint:changed`), full suite in CI.
3. **oxlint** (4 of 5 TS repos), increasingly **oxfmt**; type-aware rules via oxlint-tsgolint.
4. **TypeScript 7 native** (`tsc` 7.0.2) in CI in all TS repos; strict + `noUncheckedIndexedAccess`.
5. **Project invariants as custom lint rules** whose message says what to do instead (t3code ~40
   rules, opencode anti-slop + ast-grep, orca ast-grep, Cap jsPlugins, neutree `tools/check-*`).
6. **Ratchets** whose baselines only shrink (orca 30+ scripts, raft, neutree `ddu-baseline.json`,
   t3code agent-context budget).
7. **knip** for dead code (t3code, multica, orca, clash-verge).
8. **Generated artifacts with a `--check` drift job** (t3code, orca, multica, clash-verge contract
   parity, tauri `check-generated-files`, ACP `generate && git diff --exit-code`).
9. **No broad auto-update bots**; exact pins + catalogs + **release-age quarantine** (opencode
   `minimumReleaseAge` 3 days, orca/gitbutler dependabot cooldown 3–7 days).
10. **No coverage gates; no pixel assertions in CI.** Visual evidence via before/after reports
    (neutree visual report, raft visual-testing) or screenshots in the PR.
11. **Tests isolated from the real machine**: temp HOME, real home found via `os.userInfo()`,
    fail-closed stand-ins for agent CLIs and `security` on PATH, write guards on agent homes,
    loopback-only network (magpie, multica, orca, opencode, gitbutler).
12. PR template with a Verification section; "tests pass" alone is rejected.
13. Path-filtered CI jobs behind **one aggregate required check** (`alls-green` / `Check`), actions
    pinned by SHA, `permissions: contents: read`, `persist-credentials: false`, zizmor.
14. Learning loop: magpie `LESSONS.md` — a lesson seen 3 times becomes a lint rule / guard test.

## 3. Newest tools — status on 2026-12-09

| Area | Primary | Version | Fallback / note |
|---|---|---|---|
| Lint | oxlint + oxlint-tsgolint (type-aware) | 1.97.0 / 7.0.2009 | type-aware is outside semver → pin exactly; tsrs backend (7.1.0-rc) when stable |
| Format | oxfmt (Tailwind + import sort built in) | 0.82.0 | 0.x → pin, separate reformat commits; Prettier 3.10 fallback |
| Types | TypeScript 7 `tsc` (Go port) | 7.0.2 (7.1 RC 2026-12-04) | `types` defaults to `[]` (list `bun`, `vite/client`); `bun check` only as a fast pre-gate |
| Bundle | Vite 8 + Rolldown 1.x; `bun build --compile` for the core | 8.4.2 / 1.4.0; Bun 1.4.5 | Vite+ 1.10 deferred (manages Node, pins tsrs RC, 10 weeks old) |
| Test | `bun test` (core), Playwright 1.65 WebKit (UI), Vitest 5 browser mode only if needed | — | Vitest/Playwright need Node |
| Repo | Bun workspaces + catalogs; mise pins bun/node/tools | mise 2026.12.6 | Turborepo/Nx/moon unnecessary for 3 packages |
| Hooks | lefthook | 2.3.2 | prek 0.6 |
| Hygiene | knip 6.55, typos 1.53, committed 1.1.12, sherif 1.13 | — | Bun support of sherif unverified |
| Rust | toolchain pinned (1.100.1), edition 2024, clippy `-D warnings`, nextest, cargo-deny 0.22, cargo-shear | — | Tauri 2.13 (3.0 alpha: don't adopt) |
| CI | GitHub Actions: TS on ubuntu (~10x cheaper), macOS arm64 (`macos-15`/`macos-26`) only for Tauri, signing, WebKit | setup-bun v2.2, checkout v7, cache v6 | Renovate supports bun.lock + catalogs; Dependabot has no Bun security updates |
| Agent hooks | Claude Code `.claude/settings.json` (Stop/PostToolUse), Codex `.codex/hooks.json` (needs `/hooks` trust), Antigravity `.agents/hooks.json`, omp `.omp/hooks/` | — | hooks are bypassable → CI is the real gate; continuation caps of 8 |

## 4. Tauri-specific findings

- Tauri re-signs every `externalBin` with the app's single entitlements file; files placed via
  `bundle.macOS.files` are copied, not re-signed. → Sign the Bun core ourselves with its own JIT
  entitlements and place it via `bundle.macOS.files` + `Library/LaunchAgents/<label>.plist`
  (`BundleProgram`), keeping JIT out of the shell. Yaak Proxy registers an SMAppService helper this
  way and verifies the bundle with a script. **Needs a spike before step 05.**
- `tauri-driver` still lists macOS as "Todo". Main e2e: Playwright WebKit against the Vite build
  talking to the **real compiled core** (GitButler pattern); a few native smokes via an embedded
  WebDriver plugin behind a cargo feature (screenpipe pattern).
- Separate dev/test bundle ids; Keychain swapped for a file credential store in debug/e2e builds
  (GitButler) to avoid ad-hoc-signing prompts.

## 5. Testing patterns

- **Layers**: sans-IO units → property/model tests → integration with fake agents → opt-in real-agent
  contract suite → component → few golden e2e journeys.
- **Fake agents, three kinds**: scripted in-process fakes with gates (opencode `TestLLM`, zed
  `StubAgentConnection`); fake binaries on PATH speaking the wire protocol (multica, magpie);
  versioned NDJSON replay transcripts (t3code: `expect_outbound` / `emit_inbound` / `runtime_exit`,
  typed mismatch errors, one recorder per CLI). Replay-only by default; recording is explicit; CI
  fails on a missing fixture; credentials redacted and refused (opencode http-recorder).
- **Protocol drift**: generate types from a pinned schema and diff in CI (codex app-server, ACP).
  acp-tck: requirement ids + ~200 one-defect agents.
- **Determinism**: injected Clock/Scheduler/Random/IdGen; lint bans wall clock, sleeps and polling in
  tests (t3code); `retry: 0`; seeded runs (`--randomize`, `--rerun-each 10` for new tests).
- **Invariants talktalk must test**: "sent, no reply" claim carries held ids next time (multica);
  forced SQLITE_BUSY commits exactly once (codex); cut transcript + restart (t3code); migrate to N,
  seed old rows, upgrade (codex), up/down/up (multica).
- **Regression proof**: a fix's test must fail on the pre-fix code with a real assertion (magpie,
  opencode, orca); automated as red-on-base/green-on-head (t3code `scenarios:prove`).
- **Invariant registry instead of coverage**: ids like `INV-DISPATCH-001`; a meta-test fails when an
  invariant has no test (acp-tck, orca gate registry).
- **Unit-test writing rules** (neutree `contributing/unit-test.md`): test each rule once at the
  cheapest layer; assert what the user sees, never class names; assert correct, not current,
  behaviour; builders with overrides; table-driven variations; test lines ≤ source lines added;
  enforced by `check-test-patterns`.

## 6. UI-convention findings (neutree-ai/ui)

Layer model enforced by dependency-cruiser; per-domain `contract.md` with a contract-touch check;
"rule in the wrong layer" detector with a shrinking baseline and reasoned override marks; visual
before/after report driven by a per-PR change spec (not a CI gate, not committed), with a reverse
check for unlisted changes; every check script states its reason and prints the fix.
