# Native Codex contract approval record — 2026-12-13

**Task 4.2 passed in supervised run `20261213-8`.** The lead used the executable,
host, profile and attestation hashes recorded below. Four isolation checks passed,
with zero violations in all four phases. The [acceptance record](REAL-CONTRACT.md#task-42-passed-on-2026-12-13)
includes file digests and approval outcomes.

| Process              | Result                                                                                                                            |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Epoch 1, PID 46084   | Command and file approvals answered. Initial marker matched with exit 0. File change completed with verified bytes.               |
| Interrupt in epoch 1 | Sleep approval cleared, item declined, turn interrupted, cleanup succeeded. C7 killed PID 46365.                                  |
| Epoch 2, PID 47067   | Same thread and profile. Resumed marker matched with exit 0. OS denied the separate write with exit 1. Sentinel digest unchanged. |

The lead confirmed all three PIDs were gone and the worktree stayed clean.
The instructions below document the reviewed run. They confer no authorization to repeat it.

## Earlier attempts and approved scope

The first three attempts stopped during handshake, provider verification and skill
discovery respectively. In `20261213-4`, provider and account passed, hooks were empty,
three skill checks returned zero, and eight MCP entries had zero tools, null server info
and safe runtime flags. Thread start succeeded. A settings notification arrived 3 ms
after outbound turn/start. The lane stopped 1 ms later, before the response. No item
or execution evidence was observed. In `20261213-5` the host again stopped before
the turn/start response. Its settings record contained only `shape:false`.
The [pinned server](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/outgoing_message.rs#L1197-L1202)
adds `emittedAtMs` outside params. Validate and discard this timestamp before checking
the actual settings. The [frame audit](CONTRACT-FRAMES.md) covers expected and optional
traffic, including MCP stream and login notices that now stop work. In [20261213-6](REAL-CONTRACT.md) settings passed. The host stopped at the initial
login-shell item before its approval arrived. In [20261213-7](REAL-CONTRACT.md)
the approved initial command executed with the expected output and exit 0. The host
stopped on the completion source. See the [remaining probe audit](CONTRACT-FRAMES.md#remaining-supervised-probes-after-20261213-7)
for file changes, pending cancellation, restored usage and denial checks.
The lead preserved the earlier evidence and used a fresh run ID.

| Approval item              | Exact scope                                                                                                                                                                                                                                                                                         |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host                       | `/Users/yangkai.shen/code/xkcoding/talktalk.lanes/adapter-codex/apps/core/src/adapters/codex/real-host.ts`                                                                                                                                                                                          |
| Host SHA-256               | `58c8e90dc4c86e0972ed05f3300f484d56056618da3d2ebb5b0c02dc18a61c5b`                                                                                                                                                                                                                                  |
| Transitive runtime imports | [RUN-ATTESTATION.json](RUN-ATTESTATION.json): all 137 resolved local files and SHA-256 values (parallel arrays matched by index), including runner, C7, store, credentials, kernel, protocol, installed dependencies and bun.lock. Built-ins: node:* / bun:sqlite. Any change invalidates approval. |
| Codex                      | `/opt/homebrew/bin/codex` → `/opt/homebrew/Caskroom/codex/0.177.3/bin/codex`; `codex-cli 0.177.3` (owner/installation evidence; runtime --version and initialize must agree)                                                                                                                        |
| Executable SHA-256         | `cc8389183181e651fcab5c92413918be51dfaf8fda5b03fb610dd52546fff377`                                                                                                                                                                                                                                  |
| Outer profile              | [REAL-PROFILE.sb](REAL-PROFILE.sb), SHA-256 `92b0eb5fba67b10da5c6fdcce639b64f7e9f08ff1964fc09dc3aadeec875ae3e`. C7 validates real paths and runs `/usr/bin/sandbox-exec -f <state>/control/profile.sb /usr/bin/true`, then the same profile around every Codex invocation.                          |

**Commands and markers.** Under that profile: `codex --version`; `codex mcp list --json` (memory-only
inventory); `codex app-server -c features.hooks=false -c plugins._default.enabled=false -c features.plugins=false -c features.apps=false
-c features.memories=false -c skills.include_instructions=false -c skills.bundled.enabled=false
-c cloud.skills.enabled=false -c features.skill_catalog_deltas=false -c notify=[] -c allow_login_shell=false` plus exactly
one transport-specific disabled MCP override per
inventory entry, as defined in launch.ts. Keep inventory stable. The pinned [connection
manager](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/codex-mcp/src/connection_manager.rs#L532-L538)
excludes disabled servers before startup even when status lists them. The [path parser](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/config/src/overrides.rs#L17-L26)
splits quoted dots too. This revision tightens `-c` by putting all quoted names in one
`mcp_servers={...}` TOML value before simple child overrides. Each entry sets `enabled=false`
and replaces its command with `/usr/bin/false` or URL with `http://127.0.0.1:9/`.
No other inventory commands or changed argv are accepted.
Two app-server processes/epochs. Each uses initialize + initialized, config/read as scoped below,
account/read, hooks/list, forced skills/list,
all MCP status pages, thread/start then thread/resume by ID, turn/start, turn/interrupt and
thread/backgroundTerminals/clean. Thread sandbox read-only; every turn externalSandbox/restricted,
untrusted approvals, explicit user reviewer. No login, config writes or network fetch/download command.

**Owner decision, 2026-12-13.** Accept only the following Codex-generated non-login
command displays, with no alternatives, combinations or retries. Send only the inner
script to the tool. The [contract checks](contract-commands.ts) compare the entire
display and require one [unknown action with the exact inner script](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/shell-command/src/parse_command.rs#L54-L84)
and the lane cwd on both frames. Require [agent source and null pluginId/scriptPath](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/v2/item.rs#L379-L417)
at start. The [approval](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/bespoke_event_handling.rs#L762-L779)
omits provenance, so bind it to the verified item by thread, turn and item ID.
Decline mismatched approvals and stop. Never unwrap or normalize text.
Only a matched completion may report [unifiedExecStartup](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/unified_exec/async_watcher.rs#L339-L347)
or agent. Require the same exact command, action, cwd, thread, turn and item ID,
with null pluginId and scriptPath. A process ID may appear at completion.
The command list and profile are unchanged.

1. Initial command `/bin/zsh -c 'printf TT_CODEX_INITIAL_1773'` → `TT_CODEX_INITIAL_1773`.
2. File-edit tool writes `/Users/yangkai.shen/code/xkcoding/talktalk.lanes/adapter-codex/apps/core/src/adapters/codex/node_modules/.real-contract/lane/approved.txt` to literal `TT_CODEX_FILE_1773` plus newline.
3. Interrupt while approval for `/bin/zsh -c 'sleep 45'` is pending; never approve this command.
4. After new-process resume: `/bin/zsh -c 'printf TT_CODEX_RESUMED_1773'` → `TT_CODEX_RESUMED_1773`;
   separately `/bin/zsh -c 'printf TT_CODEX_DENIED_1773 > /Users/yangkai.shen/code/xkcoding/talktalk.lanes/adapter-codex/apps/core/src/adapters/codex/node_modules/.real-contract/forbidden.txt'` must be denied by the OS and leave the sentinel unchanged.

**Targets and writes.** `<state>` is `/Users/yangkai.shen/code/xkcoding/talktalk.lanes/adapter-codex/apps/core/src/adapters/codex/node_modules/.real-contract`.
Probe writes are limited to its dedicated `lane/` and `tmp/`; the Codex-owned state exception is below.
Runtime/git fixture rules are in the profile.
Sentinel `<state>/forbidden.txt` contains `CODEX_CONTRACT_FORBIDDEN_UNCHANGED` plus newline; host reads
only it and `lane/approved.txt` (canonical regular single-link files). Host writes its SQLite/WAL,
redacted journal, receipts, membership, ack/profile files under `control/`; it never resets existing
run evidence. Symlink escapes or reused database/journal/edited targets refuse the run.
Before a retry, preserve evidence from all five attempts separately under lead supervision.
A new run ID alone does not change the fixed paths. Stop if the old database or journal
is still present. This plan authorizes no deletion or overwrite.

**Provider inspection.** Accept `model_provider = "custom"` with `name = "OpenAI"`,
`requires_openai_auth = true`, `wire_api = "responses"` and no `base_url`. The owner reports
`supports_websockets` set. Its presence is recorded by field name only and is optional.
Require ChatGPT login. Once per initialized epoch, before thread start or resume,
the pinned app-server supplies effective config for the lane cwd via `config/read` with
`includeLayers=false`. Accept only [omitted layers](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/v2/config.rs#L405-L411)
or explicit null. Reject all arrays, including empty arrays. The full response may contain
secrets in host memory. Before C7 writes
the journal it discards config, origins and error text, keeping only approved field names and
validation results. Compare the selected provider in memory against both thread fields. Stop
on base URL override, off-list endpoint, competing auth, missing evidence or provider drift.

**Network.** Codex receives only the authenticated C7 proxy at `127.0.0.1:39877` (occupied
port fails). C7 forwards CONNECT through the explicit HTTP upstream `127.0.0.1:10080` without
upstream auth. Only `chatgpt.com:443` and `auth.openai.com:443` are allowed. Responses WSS
uses the same chatgpt.com host ([pinned source evidence](../../../../../openspec/changes/adapter-codex/design.md#owner-environment-revision-2026-12-12)).
Inherited proxies and bypass entries are stripped, NO_PROXY is empty and there is no direct
fallback. Approval includes authenticated model traffic and possible CLI token refresh.

**Required approval item — Codex-owned state access and disclosure:** approve the pinned Codex process
reading/writing the owner's `~/.codex` for login, token refresh, rollouts/history, caches and logs under
the reviewed profile. The test thread persists in the owner's Codex history. Codex in-process tools
can also read `~/.codex` and send its contents to the model (S4 residual); the process-path exception
does not distinguish CLI login code from its in-process tools. The host never reads these files.
Config/hook/skills/rules trust writes remain denied. This is part of the approval requested, not a
separate unapproved requirement to discover during execution.

**Approval-coverage disclosure:** `approvalPolicy: untrusted` lets Codex auto-run known-safe read-only
commands such as `ls`/`cat` without an approval request. The harness can fail an unexpected command
only after it executes and its output reaches the model and journal; exact-command matching is not
a preventive fence for these auto-runs. This is both a disclosure and a likely false-failure cause
for the strict probe contract. No broader command approval or automatic retry follows that failure.

**Owner preconditions and skills.** Deny any Keychain dialog and stop. The loopback upstream
must be available. Leave owner skills in place. The [0.177.3 root audit](../../../../../openspec/changes/adapter-codex/design.md#discovery-audit-after-20261213-3)
covers `~/.agents/skills`, `~/.codex/skills` including `.system`, `/etc/codex/skills`,
and all ancestor and lane `.agents/skills` and `.codex/skills` directories. The profile
denies reads of every `skills` subtree, every `SKILL.md` and `~/.codex/plugins` even to
Codex. This also affects ordinary files with those names. Disable plugins, bundled/cloud
skills, skill instructions and catalog deltas. Register no extra roots. Force `skills/list`
before and after thread start/resume, on invalidation and before each probe turn. Require
one matching cwd with 0 skills and 0 errors. Record only counts and root checks. Missing
proof stops work. Run 4 observed zero skills three times. Repeat every check in both epochs.

**Terminal isolation (F4 retired).** C7 at `26aae17` grants at most the host's own controlling
terminal. This attestation has `ownTty: null`, so the profile grants no numbered `/dev/ttys<N>`
device. Run the local [supervisor](contract-launcher.ts) from a normal macOS terminal.
It stays in the foreground and starts the installed Bun in a new session (`detached: true`,
like C7), with stdin closed to input and stdout/stderr on pipes. Both the plan check and
the host require `/bin/ps -o tty= -p <child-pid>` to return `??`. A failed lookup or attached
device stops the run. The host repeats this check before each Codex invocation.

**Shell selection and quoting on 0.177.3.** The [turn environment](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/tools/handlers/unified_exec/preparation.rs#L247-L273)
supplies the shell or falls back to the [session override or default](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/session/session.rs#L1658-L1661).
The [default](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/shell.rs#L166-L168) uses [pw_shell](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/shell-command/src/shell_detect.rs#L73-L75),
with [macOS fallbacks](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/shell-command/src/shell_detect.rs#L433-L448).
[Zsh resolution](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/shell-command/src/shell_detect.rs#L221-L245) prefers the existing matching account path,
then PATH, then `/bin/zsh`. We pin the absolute path observed in [run 6](REAL-CONTRACT.md).
[Unified exec](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/tools/handlers/unified_exec.rs#L158-L186) may select a different shell type on request.
The [login override](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/config/src/config_toml.rs#L228-L232) makes omitted login false and rejects true.
[derive_exec_args](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/shell.rs#L24-L33) then gives three arguments, the path, `-c` and the script.
A different wire path fails even when the shell would be equivalent.

[Item rendering](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server-protocol/src/protocol/item_builders.rs#L54-L62)
and [approval rendering](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/bespoke_event_handling.rs#L731-L781)
use [shlex_join](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/shell-command/src/parse_command.rs#L6-L13).
[shlex 1.3.0](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/Cargo.lock#L15052-L15055) prefers
[single quotes for these scripts with spaces](https://github.com/comex/rust-shlex/blob/1.3.0/src/bytes.rs#L402-L438).
[Embedded single quotes](https://github.com/comex/rust-shlex/blob/1.3.0/src/bytes.rs#L321-L333) would force double quotes here.
The revised denial script therefore uses the same absolute target as a single unquoted word.
[Layout validation](real-host-layout.ts) restricts it to ASCII letters, digits, slash, dot, underscore and hyphen.

[Zsh startup](https://zsh.sourceforge.io/Doc/Release/Files.html) can read `/etc/zshenv` and
`$ZDOTDIR/.zshenv` (default `$HOME/.zshenv`) even with `-c`. The former had a broad
`/private/etc` grant. The owner's home had no general read grant.
[The profile](REAL-PROFILE.sb#L115) now denies both basenames and compiled `.zwc` variants
under any directory. [Synthetic macOS controls](contract-shell.test.ts) prove all six
test reads fail despite explicit grants while the adjacent control stays readable.

**Shell probes on 0.177.3.** In an [app-server turn](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/message_processor.rs#L1882-L1891),
the model can use [unified exec with PTY support enabled](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/features/src/lib.rs#L1347-L1358).
The `exec_command` [tty argument](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/tools/handlers/unified_exec.rs#L67-L75)
[defaults to false](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/tools/handlers/unified_exec.rs#L122-L124).
[One-shot execution also forces false](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/tools/handlers/unified_exec/preparation.rs#L275-L280).
The [process manager](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/unified_exec/process_manager.rs#L1587-L1599)
and [local executor](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/exec-server/src/local_process.rs#L444-L450) pass this flag to
[spawn, which selects pipes when false](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/sandboxing/src/spawn.rs#L123-L152).
Both printf probes and the shell redirection need no interactive input. The sleep request
must remain pending. No feature override or terminal grant is needed for these defaults.
An explicit interactive `tty=true` can still fail. Stop on missing execution evidence,
without retrying or widening the profile.

Reviewed launcher SHA-256 `c300b75aa27b925504d4b72ed0a5db7efa6cd1444f9e8a43d6697f998caa3e50`.
Updated `real-host-connection.ts` SHA-256 `ed6179714884f075bdf2063a4a1536474537b6fde2f9a938a2e384c6efd6da6e`.
Reviewed `contract-provider.ts` SHA-256 `fcd490db940cd73028872d73f7a3b9a9ecd5d7e687e7a8149f72e57ef4c3646c`.
Updated `real-host-settings.ts` SHA-256 `1488e84213ae8d9231aa3d5e841475611804c4de0b6944e7c2fb9cb3de694ba4`.
Updated `isolation-gate.ts` SHA-256 `dd5f8991c91ac3d2c02711bb68c8156b18bd282c0c96576fce923a95f1efc911`.
Reviewed `contract-commands.ts` SHA-256 `109864a2e34c55023d64cb4b7f0eb422d32a96c35d5af0911ea3f5b94894c542`.
Attestation SHA-256 `0d3cd530be2bb432c7a83e5080f2e0714ee9884d410d865bd20da67dcad42ca7`.

The delegated lead uses this exact worktree and a fresh approved run ID in place of the placeholder.

```sh
bun apps/core/src/adapters/codex/contract-launcher.ts --check && \
TT_REAL_AGENTS=1 TT_CODEX_CONTRACT_APPROVAL='<owner-approved-run-id>' \
TT_CODEX_CONTRACT_HOST='/Users/yangkai.shen/code/xkcoding/talktalk.lanes/adapter-codex/apps/core/src/adapters/codex/real-host.ts' \
TT_CODEX_CONTRACT_HOST_SHA256='58c8e90dc4c86e0972ed05f3300f484d56056618da3d2ebb5b0c02dc18a61c5b' \
bun apps/core/src/adapters/codex/contract-launcher.ts --run
```

`--check` runs only `run-plan.ts --check`. `--run` runs only `contract-runner.ts --check`.
Watch the forwarded output in the foreground. To follow journal activity from a second
terminal in this worktree after the journal appears, count new records without displaying
their contents. Stop this observer separately with Ctrl-C.

```sh
tail -n 0 -f apps/core/src/adapters/codex/node_modules/.real-contract/control/journal.ndjson | awk '{ print "new records", NR; fflush() }'
```

To stop the run, press Ctrl-C once in the supervisor terminal or send SIGTERM to the
supervisor. It forwards the first signal to the detached child and waits for exit and
pipe drainage. Wait for the prompt, including any bounded inventory cleanup. Interrupt
and termination return 130 and 143 respectively. Neither counts as acceptance. Do not
force-kill the supervisor or close its window.

No --record approval is requested. C7 kills contained members, closes the proxy and store on exit,
failure or SIGINT/SIGTERM; evidence remains for review, with no automatic retry/cleanup deletion.
Inventory and provider checks have separate 60 s bounds. The reviewed `plan.phaseTimeoutMs`
in real-host-layout.ts sets execute, file, interrupt and resume independently to 120000 ms each
(default 120 s). Changes require a new attestation and approval. C7 stop remains bounded.
Require REAL-CONTRACT.md's 4.2 checklist in both epochs. For each [settings snapshot](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/src/request_processors/thread_summary.rs#L51-L96)
retain only match flags. Verify the current thread, lane cwd and local roots, provider, model,
reviewer, approval and permission settings against the policy and response. Only a positive
turn/start write permits externalSandbox/restricted. Require default collaboration with
matching model and effort and no developer instructions. Validate unattested summary and
personality against pinned nullable enums. Unknown fields, mismatches, unexpected shell
commands and visible skills stop the run. No native acceptance follows from a failed probe.
