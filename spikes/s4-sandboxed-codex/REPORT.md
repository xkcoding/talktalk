# Spike S4 report: Codex in a lane sandbox (OD3 → C7, C8)

- **Date:** 2026-12-10 · macOS 26.7.3 (25G342) arm64 · `/usr/bin/sandbox-exec` (marked DEPRECATED in its
  man page) · codex-cli 0.173.0 (Homebrew cask, ChatGPT login) · Bun 1.4.4 · git 2.54.0 · owner upstream
  proxy `127.0.0.1:10080`
- **Verdict:** **PASS**, one criterion PARTIAL (`mcpServerStatus/list` cannot be emptied, but every entry
  is disabled with no tools and no processes).
- **Scope kept:** writes only to this directory, a mock repo under `/private/tmp/tts4`, and a stand-in control
  dir `~/Library/Application Support/dev.talktalk.spike.s4` (both deleted). No spike code read or modified
  `~/.codex`; no credential printed or copied (probes report exit status, plus file size and top-level key
  names once).
- **Sources:** Codex docs fetched 2026-12-10 (app-server, config reference, advanced config, sandboxing,
  approvals & security, permissions, hooks); Codex 0.173.0's own Seatbelt base policy (via `strings`);
  `sandbox-exec(1)` and `/System/Library/Sandbox/Profiles/*.sb`.

## Changes against the architecture plan

1. **Seatbelt cannot nest.** Applying a second profile inside a real one fails (`sandbox_apply: Operation
   not permitted`, exit 71), so Codex's own `workspaceWrite` fails every command inside the lane profile.
   **Chosen: our lane profile outside, Codex `externalSandbox`.**
2. **Planned R-A9 mitigation is gone:** codex 0.173.0 rejects `workspaceWrite.readOnlyAccess` ("no longer
   supported; use permissionProfile").
3. **R-A9 closed in the profile:** an executable-path rule makes `~/.codex` usable only by the codex binary,
   and an exec rule stops lane commands from starting their own codex (which otherwise read the credential
   via `fs/readFile`).
4. **`turn/interrupt` does not stop a running command;** `thread/backgroundTerminals/clean` (experimental) does.

## Verdict table

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| 1 | Generate a lane profile | PASS | `src/profile.ts`: deny by default, explicit denies last |
| 2 | `codex app-server` with OD7 `-c` overrides under `sandbox-exec`, login kept | PASS | `account/read` → chatgpt/pro; four model turns inside the profile |
| 3a | `hooks/list` empty | PASS | 0 with overrides, 17 without |
| 3b | `mcpServerStatus/list` empty | PARTIAL | 13 entries remain listed (`-c` disables, cannot remove); after `thread/start`: 0 tools, `serverInfo` null, no codex children, no MCP network |
| 4 | Thread / turn / approval / interrupt / resume | PASS | 8 approvals (7 accepted, `git push` declined) in order `item/started` → request → `serverRequest/resolved` → `item/completed`; interrupt → `interrupted` in ~520 ms; resume in a new process recalled context. Caveat: interrupt leaves the command running |
| 5 | Nested `workspaceWrite` vs `externalSandbox` | PASS (compared) | nested: exit 71; `readOnlyAccess` → -32600; `externalSandbox` works and the lane profile enforces |
| 6 | Detached lane host survives `launchctl kickstart -k` (`AbandonProcessGroup=true`) | PASS | core 69331→69927; lane host and sandboxed codex stayed alive and reconnected; turns before and after on the same thread completed |
| 7 | Escalation probes fail closed | PASS | `PROBE-SUMMARY pass=48 fail=0`, plus 3 positive controls (own `tt.sock`, worktree write, proxy to chatgpt.com) |
| 8 | Owner socket checks peers (`LOCAL_PEERPID` + `sandbox_check`) | PASS | unsandboxed: OK / REJECT token; lane profile: connect denied before the server; weakened profile: `REJECT sandboxed` |
| 9 | Git worktree commit inside the profile | PASS | committed on `change/chg`; writes to `main`, other branches, tags, hooks, `.git/config` denied |
| 10 | Network beyond Codex's needs fails | PASS | only `chatgpt.com:443`; other hosts, direct HTTPS, upstream proxy, DNS, ping, other loopback ports denied |

## Key results

**OD7 overrides that work** (`-c` merges into config; each MCP server needs its own inline table):

```
-c features.hooks=false  -c plugins._default.enabled=false  -c features.apps=false
-c features.memories=false  -c notify=[]
-c 'mcp_servers.<n>={enabled=false, command="/usr/bin/false"}'   # each stdio server
-c 'mcp_servers.<n>={enabled=false, url="http://127.0.0.1:9/"}'   # each http server
```

Server names from `codex mcp list --json` (13 configured, 0 enabled). A bare `mcp_servers.<n>.enabled=false`
breaks config loading for 5 of 13 servers ("invalid transport").

**Interrupt:** with an approval pending, `turn/completed(interrupted)` arrives before `serverRequest/resolved`
and the item gets no `item/completed`. A running `sleep 45` survived interrupt; `thread/backgroundTerminals/clean`
killed it within 1.5 s.

**Approvals:** `availableDecisions` for commands was `["accept", {acceptWithExecpolicyAmendment}, "cancel"]` —
no `decline` — yet `decline` was honoured.

**Lane host survival** (agent = sandboxed `sleep`):

| setsid | AbandonProcessGroup | after `kickstart -k` |
|---|---|---|
| yes | true | alive |
| yes | false | alive |
| no | true | alive |
| no | false | **killed** |

Use both. `bootout` of the core also leaves setsid lane hosts running → uninstall must stop them explicitly.

**Git commit needs write to:** `<common>/objects`, `<common>/worktrees/<name>`, `refs/heads/<branch>` + `.lock`,
`logs/refs/heads/<branch>`. `packed-refs.lock` stays denied on purpose (harmless warning).

**New escape found:** with "`~/.codex` read + write" as the overview wrote it, a lane could write
`~/.codex/config.toml` / `hooks.json` / `AGENTS.md` and plant hooks or MCP servers that the owner's own
unsandboxed Codex sessions later load. Closed by the Codex-home rules below.

## Recommended lane profile (generated by `src/profile.ts`; real paths only)

- **Base:** `(deny default)`; exec/fork allowed; signals and process info only within the sandbox;
  `sysctl-read` and the device/IPC/syscall allowances from Codex's base policy; **explicit allowlist of 25
  Mach services**, no broad mach-lookup.
- **System read/map-exec:** `/usr`, `/bin`, `/sbin`, `/System`, `/Library/Apple`, Command Line Tools,
  `/Library/Preferences`, `/private/etc`, Homebrew bin/lib/opt/Cellar/Caskroom/share/etc; metadata only for
  ancestors.
- **Lane roots:** worktree and lane tmp read/write; git common dir read all, write only `objects/**`, this
  worktree's admin dir, this branch's ref, lock and reflog.
- **Sockets/network:** only `<laneRuntime>/<lane>/tt.sock` and `/private/var/run/syslog`;
  `(remote ip "localhost:<lane proxy port>")` only. Seatbelt cannot filter hostnames → the lane host runs a
  filtering proxy outside the sandbox (allowlist `chatgpt.com`, `auth.openai.com`) chained to the upstream
  proxy; no DNS inside the lane.
- **Codex home:**
  `(deny file-read* file-write* (require-all (subpath CODEX_HOME) (require-not (process-path CODEX_REALPATH))))`;
  `(deny process-exec (require-all (literal CODEX_REALPATH) (require-not (process-path "/usr/bin/sandbox-exec")) (require-not (process-path CODEX_REALPATH))))`;
  deny writes to `config.toml`, `hooks.json`, `AGENTS*.md`, `requirements.toml`, `*.config.toml`, `rules/`,
  `skills/`, `plugins/`, `prompts/`, `agents/`, `hooks/`, `memories/`.
- **Explicit denies (last):** control dir and its sockets; other lanes' worktree/runtime/tmp/admin dirs and
  `tt.sock`; `~/.claude`, `~/.gemini`, `~/.omp`, `~/.ssh`, `~/.aws`, `~/.config`, `~/Library/Keychains`.
- **Lane environment (nothing inherited):** `HOME`, `USER`, `PATH` with CLT first, `TMPDIR` = lane tmp,
  `GIT_CONFIG_GLOBAL` = lane gitconfig (`gc.auto=0`, `maintenance.auto=false`), `GIT_CONFIG_NOSYSTEM=1`,
  `HTTP(S)_PROXY`/`ALL_PROXY` = lane proxy, empty `NO_PROXY`, `TT_SOCKET`, `TT_TASK_ID`, `TT_GENERATION`.
- **Known limits:** `objects/` writable (a lane could delete shared objects); Codex runs commands via
  `zsh -lc` (xcrun cache warnings; cache write stays denied to avoid poisoning the owner's cache).

## Sandbox variants

| | A: our profile + `externalSandbox` (**chosen**) | B: our profile + nested `workspaceWrite` | C: Codex permission profile only |
|---|---|---|---|
| Commands run | yes | no (exit 71) | yes |
| Codex process confined | yes | yes | no |
| Worktree commit | yes | — | no |
| Write outside worktree | denied | — | **allowed** |
| `tt.sock` and lane proxy | yes | — | no |

## R-A9: can a sandboxed command read the Codex credential?

| Profile | `cat auth.json` | lane starts own codex + `fs/readFile` | `codex login status` from lane |
|---|---|---|---|
| `~/.codex` read+write (overview as written) | readable | readable | works |
| + credential path rule | denied | **readable** | works |
| + exec rule on codex binary | denied | denied | denied |
| + whole-`~/.codex` rule (**recommended**) | denied | denied | denied |

Residual: the codex process itself can read the credential (a prompt-injected model could try Codex's own
tools; `view_image` untested); codex self-exec helpers allowed; exfiltration limited to two allowlisted hosts.
Stronger option not pursued: host-owned tokens via `chatgptAuthTokens` (experimental, conflicts with SEC S1).

## Findings for C7 / C8 / overview

1. Cancel = `turn/interrupt` + `thread/backgroundTerminals/clean` (`experimentalApi`), lane host kills the
   process tree as fallback.
2. Interrupt ordering (turn completes before the request clears; no `item/completed`) must be allowed in
   §2.5.1 and replay fixtures; register the turn waiter before sending `turn/interrupt`.
3. Always allow `decline` even if missing from `availableDecisions`.
4. Replace "`mcpServerStatus/list` empty" with: `hooks/list` empty and every thread MCP entry has no tools
   and `serverInfo == null`.
5. "Restricted `readableRoots`" no longer exists in 0.173.0 (docs still describe it).
6. Pin the codex real path at lane start (path rules depend on it; Homebrew upgrades change it).
7. Uninstall must stop lane hosts explicitly.

## Not covered

Core restart during a running turn or pending approval and journal replay; token refresh under the profile;
approval timeouts, `item/permissions/requestApproval`, `requestUserInput`; two concurrent lanes; package
registries in the allowlist; `LOCAL_PEERTOKEN` audit-token checks (pid-reuse race); login-time core start.

## Proposed edits (owner decides)

Overview §2.6.2 (Codex-home rules, new threat "trust config planted by a lane", nesting impossible, one
loopback proxy port per lane), §2.5 capability table, §2.5.1 (findings 2–3, variant A), §4.3/§8.4 check text
(finding 4), Q16 (both `AbandonProcessGroup` and setsid verified). LESSONS candidates: quote paths with spaces
in agent commands; SBPL paths must be real paths; register for a notification before triggering it; never
call `config/read` in a harness that logs wire messages.

## Cleanup state

`scripts/cleanup.sh` verified: 0 launchd jobs, 0 plists, 0 processes, temp root and control dir removed.
Labels `dev.talktalk.spike.s4.{ctl,core,escape}` used — don't reuse; no s4 BTM records at cleanup. Left by
Codex itself: ~6 session rollouts in `~/.codex` (remove with `codex archive` if wanted). Evidence redacted
(MCP server names, account email, hook commands); secret-pattern scan clean.

## Reproduce

```
./scripts/prepare.sh
S4_TAG=-hg bun src/drive.ts all
bun src/interrupt-clean.ts /private/tmp/tts4/profiles/L1.sb
./scripts/launchagent-test.sh core 1 true codex
bun scripts/sanitize-evidence.ts && ./scripts/cleanup.sh
```
