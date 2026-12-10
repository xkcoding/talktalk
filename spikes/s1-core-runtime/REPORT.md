# Spike S1 report: core runtime and agent integration

- **ADR:** 0001, §5 S1
- **Date:** 2026-12-09
- **Verdict:** **PASS.** A TypeScript core compiled with `bun build --compile` drives all four agents from an ad-hoc-signed binary inside an `.app` bundle. The ADR's option A/B core stands; no reason to move to option C (Rust core).

## 1. Environment

| Item | Version / value |
|---|---|
| Machine | macOS 26.7.3 (25G342), arm64 |
| Bun | 1.4.4, compile target `bun-darwin-arm64` |
| Claude Code | 2.1.340 (installed CLI); model seen `claude-opus-5-5` |
| `@anthropic-ai/claude-agent-sdk` | 0.3.340 (pinned; `claudeCodeVersion: 2.1.340`) |
| codex-cli | 0.173.0; types from `codex app-server generate-ts` in `src/codex-protocol/` (pinned in `CODEX_VERSION`); model seen `gpt-6-astra` |
| agy | 1.5.25 ("Antigravity ACP Server 1.5.25"); model seen `gemini-4-neon-high` |
| omp | 18.16.0; model seen `zhipu-coding-plan/glm-5.3` |
| `@agentclientprotocol/sdk` | 2.13.2, stable v1 entrypoint (`PROTOCOL_VERSION = 1`) |
| TypeScript | 7.0.2 (`tsc --noEmit` clean in the spike's tsconfig) |

No agent data directory (`~/.claude`, `~/.codex`, `~/.gemini`, `~/.omp`) was read. omp permission behaviour was read from its installed source.

## 2. Results (signed binary: `build/TalkTalkS1.app/Contents/MacOS/s1-core all`)

| # | Check | Result | Key evidence |
|---|---|---|---|
| 1 | Claude Code via Agent SDK: start, stream, `canUseTool` deny then allow, resume | **PASS** | 40 `stream_event`s; `a.txt` denied and absent, `b.txt` allowed and written; `query({resume})` kept the same `session_id` and recalled both outcomes |
| 2 | Codex app-server with generated types: thread, turn, stream, approval decline then accept, resume | **PASS** | `approvalPolicy: untrusted`, `sandbox: read-only`; 29 message deltas; two `item/commandExecution/requestApproval` (declined, accepted); `thread/resume` in a **new** app-server process recalled both |
| 3a | agy (`agy acp`) via ACP SDK | **PASS** | protocolVersion 1; modes default, accept-edits, auto, plan; 20 models; `reject_once` / `allow_once` honored; `session/cancel` → `cancelled` in 27 ms |
| 3b | omp (`omp acp`) via ACP SDK | **PASS** | protocolVersion 1; modes default, plan; 13 models; reject/allow honored; cancel → `cancelled` in 36 ms |
| 4 | One compiled binary, minimal `.app`, ad-hoc signed with JIT entitlements, `codesign --verify --strict`, checks rerun | **PASS** | 90.8 MB binary; `flags=0x10002(adhoc,runtime)`; "valid on disk", "satisfies its Designated Requirement"; checks 1, 2, 3, 5, 6 pass from the bundle |
| 5 | Keychain write/read/delete | **PASS** | `bun:ffi` → Security.framework `SecItem*`: add 0, read 24 bytes equal, delete 0, then -25300 (not found). `security` CLI also works but puts the secret on argv |
| 6 | Core memory | **RECORDED** | Idle 49.0 MB RSS / 27 MB footprint; with Claude, Codex, agy sessions 56.3 MB / 30 MB. Agent processes ≈1.6 GB total (claude 195 MB, codex 1,112 MB incl. user MCP servers, agy 292 MB) |

### Entitlements (negative control: `scripts/negative-control.sh`)
- Hardened runtime, no entitlements → crash at startup: `ReferenceError: SharedArrayBuffer is not defined`. **Entitlements are required.**
- `com.apple.security.cs.allow-jit` only → startup, SDK init, and Keychain pass; full agent suite not rerun under this minimal set.

### Keychain path
`bun:ffi` is primary: the secret stays in-process, no spawn per access (~96 ms round trip incl. framework load), works under hardened runtime. Data symbols (`kSecClass`, …) are resolved with `dlsym(RTLD_DEFAULT, …)` via FFI (~100 lines in `src/keychain.ts`).

### Memory detail

| Measurement | Core RSS | Footprint |
|---|---|---|
| Idle, compiled, fresh | 49.0 MB | 27 MB |
| 3 sessions open, compiled | 56.3 MB | 30 MB |
| End of full `all` run | 73–77 MB | 32–34 MB |
| From source idle / 3 sessions | 65 / 54 MB | 36 / 39–40 MB |

The ADR's "≈11 MB RSS idle" does not hold once SDKs are loaded.

## 3. Transport per agent

| Agent | Transport | Approval hook | Resume / cancel |
|---|---|---|---|
| Claude Code | SDK spawns the native CLI (stream-json); `pathToClaudeCodeExecutable` → installed CLI | `canUseTool` → `{behavior: allow \| deny}` | `query({resume})` |
| Codex | `codex app-server`, newline-delimited JSON (not JSON-RPC 2.0) | `item/commandExecution/requestApproval`, `item/fileChange/requestApproval` → `{decision}` | `thread/resume`; `turn/interrupt` not exercised |
| agy, omp | `<agent> acp`, ACP v1 via `ndJsonStream` | `session/request_permission` → `{outcome: selected, optionId}` | `session/cancel`; `sessionCapabilities.resume` advertised, not exercised |

## 4. Per-agent quirks

**Claude Code**
- The SDK cannot find its bundled CLI inside `$bunfs`; the spike points `pathToClaudeCodeExecutable` at the installed CLI (version skew risk; both 2.1.340 here).
- `claude` is a shell function adding proxy variables on this machine; the core must pass proxy env itself (a LaunchAgent won't inherit it).
- Set `permissionMode: "default"` and `settingSources: []` explicitly, or `canUseTool` may not fire / user allow rules may auto-approve.
- `canUseTool` provides `toolUseID` and `requestId` for audit correlation.

**Codex app-server**
- Not JSON-RPC 2.0 (no `"jsonrpc"`); server→client ids start at 0 independently — route by presence of `method` and `id`. Small typed client: `src/codex-client.ts` (~120 lines).
- Generated types lack a method→response map; product code needs a thin hand-written map.
- Loads the user's `~/.codex` hooks and all MCP servers (24 startup events; ≈1.1 GB tree). Product decision needed: inherit vs isolate per thread (`config` overrides / `-c`; `CODEX_HOME` also separates login).
- Declined commands finish with `status: "declined"` plus a noisy stderr ERROR line.
- `fileChange` approval path typed but not exercised (model chose shell).

**agy**
- A rejected tool call ends the turn (`end_turn`, no further tools): test reject and allow in separate prompts.
- `models` (unstable, ids like `gemini-4-neon-high`) disagrees with `configOptions[model]` (`gemini-4-neon`).
- Capabilities appear in both camelCase and snake_case.
- Options are only `allow_once` / `reject_once`; in default mode asks for `write_file` and `run_command`.

**omp**
- ACP permission gate covers only `bash`, `edit`, `delete`, `move` (`src/session/acp-permission-gate.ts`); **new-file writes are not gated**. Adapters must declare per-agent approval coverage.
- `session/request_permission` can arrive before the matching `tool_call` update.
- Offers `allow_always` / `reject_always` (never selected here).
- Model list varies between runs (18 vs 13). Auth method `agent` (uses existing `~/.omp` credentials).

**Bun and packaging**
- `codesign` rejects XML comments in the entitlements plist.
- Bun output is linker-signed ad-hoc; `codesign --force` replaces it cleanly and `$bunfs` survives.

## 5. Blockers and open risks

**Blockers: none.**

1. Codex app-server is experimental (706 `v2` type files): CI must regenerate and fail on drift.
2. LaunchAgent environment untested: PATH and proxy must become explicit core settings.
3. Ad-hoc signature identity changes per build → Keychain access prompts likely until a Developer ID (step 09).
4. Minimal entitlement set (`allow-jit` only) not verified with the full agent suite.
5. Claude CLI resolution: user's CLI (skew) vs embedded platform binary (size unmeasured).
6. Not covered: notarization, Codex `fileChange`, ACP `session/resume`/`load`, `turn/interrupt`, long-running stability.

## 6. Verdict for ADR 0001

- **Option A/B core (TypeScript on Bun, compiled): stands.** All pass conditions met from the signed bundle with first-party libraries.
- **Option C not needed on S1 grounds**; the quirks in §4 are dialect work any core language faces.
- **Suggested ADR edits:** update §2 memory/size figures (≈49 MB RSS / 27 MB footprint idle; ≈90 MB binary); §4: sign with hardened runtime plus at least `allow-jit`; each adapter declares approval coverage and config-isolation policy.
