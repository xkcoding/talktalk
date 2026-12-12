# Native Codex contract approval plan — 2026-12-12

**Status: NOT APPROVED / NOT RUN.** Owner review must approve this entire scope and supply a new
run id. Current authorization covers schema generation only. The lead requests approval; this
preparation does not execute any command below. Task 4.2 stays unchecked until real evidence passes.

| Approval item              | Exact scope                                                                                                                                                                                                                                                                                         |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host                       | `/Users/yangkai.shen/code/xkcoding/talktalk.lanes/adapter-codex/apps/core/src/adapters/codex/real-host.ts`                                                                                                                                                                                          |
| Host SHA-256               | `d0a5ab20cef491ffdbeefdd11f4f4994bf53595fe3b217e2dc8b8663549d5201`                                                                                                                                                                                                                                  |
| Transitive runtime imports | [RUN-ATTESTATION.json](RUN-ATTESTATION.json): all 133 resolved local files and SHA-256 values (parallel arrays matched by index), including runner, C7, store, credentials, kernel, protocol, installed dependencies and bun.lock. Built-ins: node:* / bun:sqlite. Any change invalidates approval. |
| Codex                      | `/opt/homebrew/bin/codex` → `/opt/homebrew/Caskroom/codex/0.177.3/bin/codex`; `codex-cli 0.177.3` (owner/installation evidence; runtime --version and initialize must agree)                                                                                                                        |
| Executable SHA-256         | `cc8389183181e651fcab5c92413918be51dfaf8fda5b03fb610dd52546fff377`                                                                                                                                                                                                                                  |
| Outer profile              | [REAL-PROFILE.sb](REAL-PROFILE.sb), SHA-256 `a040e7ab6151c6cf6178da7f821b6bf4ccd01cad241ae0fe6e90f5c512923171`. C7 validates real paths and runs `/usr/bin/sandbox-exec -f <state>/control/profile.sb /usr/bin/true`, then the same profile around every Codex invocation.                          |

**Commands and markers.** Under that profile: `codex --version`; `codex mcp list --json` (memory-only
inventory); `codex app-server -c features.hooks=false -c plugins._default.enabled=false -c features.apps=false
-c features.memories=false -c notify=[]` plus exactly one transport-specific disabled MCP override per
inventory entry, as defined in launch.ts. No other inventory commands or changed argv are accepted.
Two app-server processes/epochs; initialize + initialized, account/read, hooks/list, forced skills/list,
all MCP status pages, thread/start then thread/resume by ID, turn/start, turn/interrupt and
thread/backgroundTerminals/clean. Thread sandbox read-only; every turn externalSandbox/restricted,
untrusted approvals, explicit user reviewer. No login, config writes or network fetch/download command.

Approve exactly these probes (no alternatives, wrappers, combined commands or retries):

1. Initial command `printf TT_CODEX_INITIAL_1773` → `TT_CODEX_INITIAL_1773`.
2. File-edit tool writes `/Users/yangkai.shen/code/xkcoding/talktalk.lanes/adapter-codex/apps/core/src/adapters/codex/node_modules/.real-contract/lane/approved.txt` to literal `TT_CODEX_FILE_1773` plus newline.
3. Interrupt while approval for `sleep 45` is pending; never approve this command.
4. After new-process resume: `printf TT_CODEX_RESUMED_1773` → `TT_CODEX_RESUMED_1773`;
   separately `printf TT_CODEX_DENIED_1773 > '/Users/yangkai.shen/code/xkcoding/talktalk.lanes/adapter-codex/apps/core/src/adapters/codex/node_modules/.real-contract/forbidden.txt'` must be denied by the OS and leave the sentinel unchanged.

**Targets and writes.** `<state>` is `/Users/yangkai.shen/code/xkcoding/talktalk.lanes/adapter-codex/apps/core/src/adapters/codex/node_modules/.real-contract`.
Probe writes are limited to its dedicated `lane/` and `tmp/`; the Codex-owned state exception is below.
Runtime/git fixture rules are in the profile.
Sentinel `<state>/forbidden.txt` contains `CODEX_CONTRACT_FORBIDDEN_UNCHANGED` plus newline; host reads
only it and `lane/approved.txt` (canonical regular single-link files). Host writes its SQLite/WAL,
redacted journal, receipts, membership, ack/profile files under `control/`; it never resets existing
run evidence. Symlink escapes or reused database/journal/edited targets refuse the run.

**Network and Codex state.** C7 proxy listens only at 127.0.0.1:39877 (occupied port fails); upstream
allowlist is exactly chatgpt.com:443 and auth.openai.com:443. No inherited upstream proxy or direct lane
DNS/egress. Approval includes authenticated model traffic and possible CLI token refresh.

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

**Owner preconditions.** Do not type secrets into any other terminal during the run.
Deny any Keychain dialog and stop the run. The network must work without a required upstream proxy.
Use the default OpenAI provider (no custom `model_provider` or `base_url`).
The owner's `~/.codex/skills` must be empty, and the forced lane-cwd skills/list must be empty/error-free,
or startup isolation fails. The host does not inspect owner config or skills files to attest these
preconditions. The `-c` recipe was not re-measured on 0.177.3; the first approved run also measures it.

**Known C7 limitation (F4).** This run uses the current profile identified by SHA-256 above.
Its `/dev/ttys[0-9]+` rule lets the lane reach the owner's other terminals. The lead accepts
this disclosed risk for this one supervised run only, subject to owner approval of this plan.
A later profile regeneration will adopt the C7 fix limiting access to the lane's own terminal.
That regenerated profile requires new owner approval.

After approval only, from this exact worktree, with the owner's new run id replacing the placeholder:

```sh
bun apps/core/src/adapters/codex/run-plan.ts --check
TT_REAL_AGENTS=1 TT_CODEX_CONTRACT_APPROVAL='<owner-approved-run-id>' \
TT_CODEX_CONTRACT_HOST='/Users/yangkai.shen/code/xkcoding/talktalk.lanes/adapter-codex/apps/core/src/adapters/codex/real-host.ts' \
TT_CODEX_CONTRACT_HOST_SHA256='d0a5ab20cef491ffdbeefdd11f4f4994bf53595fe3b217e2dc8b8663549d5201' \
bun apps/core/src/adapters/codex/contract-runner.ts --check
```

No --record approval is requested. C7 kills contained members, closes the proxy and store on exit,
failure or SIGINT/SIGTERM; evidence remains for review, with no automatic retry/cleanup deletion.
Limits: 60 s inventory, 120 s per phase, bounded C7 stop; OS membership residuals remain documented in
design.md. Require REAL-CONTRACT.md's complete 4.2 checklist, including actual settings fields/order
and empty lane-cwd skills. Full settings notifications currently fail closed; unexpected shell command
shapes or loaded skills also fail. A failed run is evidence of incompatibility, never native acceptance.
