# Architecture overview (step 03)

- **Status:** Draft for review, revision 2. Exit gate of step 03: "reviewed before step 05" (`docs/process/stages.md`).
- **Written:** 2026-12-10. **Revised:** 2026-12-10 after the owner decisions OD1–OD9 (§12.2) and the codex (correctness) and agy (scope) reviews (§13).
- **Serves:** `docs/product/vision.md` §2, §4 (P1–P9), §5 (U1–U5), §6 (non-goals), §7 (D-001, D-002, D-004, D-006, D-013), §8 (candidate directions, reviewed here).
- **Builds on:** ADR 0001 (stack, core as a LaunchAgent, transport), ADR 0002 (design gates G1–G5), ADR 0003 (dev conventions, invariant registry, test isolation), spikes S1 / S3 / S3b, `design/system/states.md` + `status.json`, the Codex app-server protocol (CX).
- **Feeds:** step 05 (OpenSpec changes delivered in slices; §11), `packages/protocol/invariants.json` (§10), `packages/protocol` state enums (§2.16, §12.3).
- **Not a decision record.** Choices that are expensive to reverse are listed in §12 for the owner. Nothing here authorizes product code before step 05 sign-off (AGENTS.md R1).

## 0. How to read this

**Sources.** Every design choice cites at least one first-hand input:

| Tag | Source |
|---|---|
| V | `docs/product/vision.md` (section or ID) |
| ADR1 / ADR2 / ADR3 | `docs/architecture/adr/0001-tech-stack.md`, `0002-design-workflow.md`, `0003-dev-conventions-and-ci.md` |
| S1 / S3 / S3b | `spikes/s1-core-runtime/REPORT.md`, `spikes/s3-core-packaging/REPORT.md` (§1–9 = S3, §10 = S3b) |
| S4 / S5 | `spikes/s4-sandboxed-codex/REPORT.md`, `spikes/s5-closed-shell-notify/REPORT.md` (both run 2026-12-10; §11.1) |
| ST / SJ | `design/system/states.md`, `design/system/status.json` |
| AC | `design/screens/approval-card/spec.md` |
| CX | Codex app-server documentation, https://developers.openai.com/codex/app-server (308 redirect to `https://learn.chatgpt.com/docs/app-server`; Markdown version read 2026-12-10), sections "Approvals", "Start a turn", "Sandbox read access", "Command execution", "Events", "API overview" |
| R:<project> | `docs/research/README.md`, row for that project (t3code, orca, multica, raft, dsh, systemone, pi-jev, neutree, herdr, magpie, zvec, Mowen) |
| RT | `docs/research/dev-tooling-and-testing.md` |
| SEC | `docs/security.md` (S1–S5) |
| AG | `AGENTS.md` (N1–N5, R1–R8) |
| L | `docs/agents/LESSONS.md` |
| CS | `docs/product/current-state.md` (step 02 draft, not yet confirmed; used only for workflow context) |
| OD1–OD9 | Owner decisions of 2026-12-10 on revision 1 (§12.2) |
| RC1–RC8 / RA1–RA6 | Review findings from codex (correctness) and agy (scope) on revision 1 (§13) |

**Excluded by rule (V D-006).** Outputs of the Mowen Bot group feature test and the `dispatch:*` skills are not design inputs. Mowen *mechanism* facts (delegation limits, observed routing failure) are used as reference only.

**Slices.** v1 is U1–U5, delivered in slices (OD1): Slice 1 = U1 + U2 closed loop with the Codex adapter; Slice 2 = U5; Slice 3 = U4; Slice 4 = U3. Section headings that only apply from a later slice say so.

**Glossary.**

| Term | Meaning |
|---|---|
| Owner | The single user (V §3). |
| Shell | The Tauri 2 desktop app: thin Rust host + React WebView (`apps/shell`). |
| Core | The headless daemon (`apps/core`), a compiled Bun binary run as a per-user LaunchAgent. Owns all state. |
| Control directory | `~/Library/Application Support/<bundle-id>/`: DB, owner socket, owner token, lane journals. No lane can read it (§2.6.2). |
| Owner channel | The only path that carries owner commands: shell Rust host -> owner Unix socket in the control directory (§2.14). |
| Bot | A persona with identity, role prompt, brain (API model or agent session), tool allowlist, memory (V §2). From Slice 2. |
| Agent | A local coding-agent CLI: Codex (Slice 1), Claude Code, agy, omp (Slice 3) (V D-004, OD2). |
| Task | A unit of work the core tracks to a verified outcome. Kinds: `change` (OpenSpec, automated acceptance), `free` (diff + logs for human review, V D-002), `review` (U4), `propose` (U3). |
| Attempt | One execution of a task. Carries a monotonically increasing **generation**. |
| Lane | The execution context of an engineering attempt: git worktree + branch + one agent session, run by a **lane host** inside a **lane sandbox**. |
| Lane host | A small trusted process (same binary, `lane-host` subcommand), one per lane, outside the sandbox. Owns the agent's stdio, journals its messages, serves the lane's `tt` socket, and survives core restarts (§2.6.1). |
| Lane sandbox | A per-lane macOS Seatbelt profile applied with `sandbox-exec` to the agent process tree (OD3, §2.6.2). |
| Candidate | The exact tree verified for an attempt: a commit object built from the quiescent worktree, bound with `headSha`, `dirtyDigest` and `targetSha` (§2.6.4). |
| Run | One execution of a scheduled job (U5). Task and Run are both "tickets" in the DSH sense (R:dsh). |
| Mandate | The explicit authorization scope attached to a ticket at creation (V P3, R:dsh). |
| Grant | An owner-approved widening of one mandate ("Allow for task"). |
| Attention item | One owner-facing question or decision, routed back to its origin (R:dsh "Attention"). |
| Effect | A side effect the core performs from the outbox (start an agent turn, answer an approval, push, notify, deliver). |
| Claim epoch | Counter incremented each time an outbox row is claimed; results carrying an older epoch are rejected (§2.2). |
| Receipt | The durable record that a command was processed (idempotency). |
| Audit log | Append-only record of every transition and decision, with the decider (§2.2). |

## 1. Context

```
                              +------------------+
                              |      Owner       |
                              +------------------+
                                 |          ^
                    keyboard,    |          | macOS notifications
                    clicks       v          | (shell; closed-shell path: S5)
+---------------------------------------------+
| Shell (Tauri 2: Rust host + React WebView)  |
|  - renders projections, approval cards      |
|  - owns core.* connection state only        |
|  - installs/repairs the LaunchAgent plist   |
|  WebView <-Tauri IPC-> Rust host            |
+---------------------------------------------+
        | owner channel: Unix socket in the control dir
        | (0600, peer UID, owner token, sandboxed peers rejected)
        v
+--------------------------------------------------------------------+
| Core daemon (TypeScript on Bun, compiled; LaunchAgent,             |
|   ProcessType=Standard, AbandonProcessGroup=true)                  |
|   control dir: ~/Library/Application Support/<bundle-id>/          |
|   state tables + audit log + receipts + outbox (SQLite)            |
+--------------------------------------------------------------------+
   | lane-host socket   | HTTPS          | Security.fw   | git, gh, fs
   | (control dir)      | (from Slice 2) | (bun:ffi)     | (outside any lane)
   v                    v                v               v
+-------------------+ +-------------+ +-----------+ +------------------+
| Lane host (1/lane)| | Model       | | macOS     | | Repos, worktrees,|
|  outside sandbox  | | providers   | | Keychain  | | GitHub (push+PR) |
|  journal, tt.sock | | (API keys)  | | (secrets) | | configured roots |
+-------------------+ +-------------+ +-----------+ +------------------+
   | stdio (JSON-RPC)
   v
+--------------------------------------------+
| Lane sandbox (sandbox-exec, per lane)      |
|  agent: codex app-server (Slice 1)         |
|  + every process the agent starts          |
|  reach: worktree, own tt.sock, allowlisted |
|  network; NOT the control dir              |
+--------------------------------------------+
```

| Actor | Talks to core via | Trust | Source |
|---|---|---|---|
| Owner | Shell | Sole authority for scope, S5 actions, acceptance, merge | V §3, P3, SEC S5, OD4 |
| Shell WebView | Tauri IPC to its own Rust host only; no network listener | Same user; untrusted for scope decisions it did not get from the owner | ADR1 §4 (amendment proposed, §12.1 Q17) |
| Shell Rust host | Owner Unix socket; launchctl | Holds the owner token (read from the control dir) | S3b §10.7 |
| Lane host | Lane-host Unix socket in the control dir | Trusted code (our binary), unsandboxed; carries no owner capability | §2.6.1 |
| `tt` CLI (inside a lane) | The lane's own `tt.sock`, served by its lane host | Untrusted: may only report, ask, attach artifacts for its own lane | R:multica, R:raft, R:orca |
| Coding agents | stdio children of their lane host, inside the lane sandbox | Untrusted executors; their permission gates are partial | S1 §3–4, L, OD3 |
| Model providers (Slice 2+) | HTTPS from the core; keys from Keychain | External; content returned is data, never instructions | V P7, SEC S1 |
| Keychain | `bun:ffi` -> Security.framework `SecItem*` | Only place secrets live | S1 §2, SEC S1, AG N2 |
| Repos / worktrees / GitHub | git + `gh` run by the core outside lanes; worktrees inside lanes | Owner data; push + PR only, the owner merges | SEC S2, OD4 |

IM channels are a v1 non-goal (V §6). The design does not block them: owner commands are transport-independent protocol messages (§2.14) and attention items carry no shell-specific data (§2.11). No IM code or extension point is built in v1 (RA1).

**Process facts that shape the design.**
- The core outlives the shell. Tauri kills sidecar children on quit, so the core is a LaunchAgent, not a sidecar (R "Tech stack"; ADR1 §4).
- Without a Team ID the core runs as a classic LaunchAgent (absolute `Program`, `launchctl bootstrap` / `kickstart -k`), plist rewritten only when its bytes change (ADR1 §4, S3b §10.7, L candidate).
- A LaunchAgent inherits neither PATH nor proxy; both are explicit core settings passed to every child (ADR1 §4, S1 §4, ADR1 R3).
- Per `launchd.plist(5)`, launchd kills the job's process group when the job exits unless `AbandonProcessGroup` is true. The core plist sets it to true and every lane host starts in its own session, so **restarting the core does not end running lanes** (RA6). Verified in S4 (untested today).

## 2. Core components

### 2.1 Workspace mapping

| Package | Contains | Boundary rule (ADR3 §2.1, enforced by dependency-cruiser) |
|---|---|---|
| `packages/protocol` | State enums + transition tables (mirror of SJ), wire message schemas, ids, error codes, transport client library | Imports nothing from apps. The only package both apps share. |
| `apps/core` | Everything in §2.2–2.14 | Never imports the shell. Foreign data paths only under `src/adapters/` (`talktalk/no-foreign-data-paths`, AG N1). |
| `apps/shell` | UI, `core.*` connection state, notification posting, plist install/repair (Rust), owner-channel bridge (Rust) | Reaches the core only through `packages/protocol`. |
| `packages/testkit` | Isolation preload, invariant registry check, fake agents and replay harness, sandbox probe binary (§10) | Test-only. |

Proposed `apps/core/src` layout (layering: `kernel` <- `domain` <- `app` <- `effects`/`adapters`/`transport`; `domain` is sans-IO). The slice that first needs a directory is in brackets.

```
apps/core/src/
  main.ts        argv dispatch: serve | lane-host | tt <cmd> | --version  (one binary) [1]
  kernel/        Clock, Scheduler, Random, IdGen ports (injected; ADR3 s2.4)        [1]
  domain/        pure state machines: task, attempt, approval, attention,
                 credential, agent [1]; job, run, source, bot, conversation [2+]
  store/         bun:sqlite, migrations, commit(), audit log, receipts, outbox     [1]
  app/           command handlers (decide), projections, queries                   [1]
  effects/       outbox executors (one per effect type)                            [1]
  transport/     owner socket, lane-host socket, snapshot + change stream          [1]
  adapters/      contract.ts, codex/ [1]; claude/, acp/ [3]
  lanes/         lane host, sandbox profile generator, journal, tt server          [1]
  dispatch/      tasks, attempts, worktrees, fencing, quiescence, fix rounds       [1]
  authz/         mandate, action normalizer, risk classifier, rules, grants        [1]
  attention/     queue, dedupe, routing back, notification candidates              [1]
  verify/        tasks.md parser, default-check detection, verify sandbox,
                 evidence, finalize (lock, archive check, push, PR, cleanup)       [1]
  secrets/       Keychain FFI, credential refs, redaction, forward injection       [1]
  tt/            CLI client side of `tt`                                           [1]
  models/        model provider clients                                            [2]
  bots/          runtime, brains, tool registry, delegation                        [2]
  schedule/      scheduler, intake (trigger -> gate -> run+mandate), delivery      [2]
  review/        fan-out, findings, pairing, disagreement matrix                   [3]
  router/        conversation + group routing, moderated discussion                [4]
  memory/        file memory store                                                 [4]
```

Removed from revision 1 (RA1): `authz/` decision-model port, `dispatch/` circuit breaker, core-owned PTY, IOKit power assertion, IM channel adapters.

### 2.2 State tables + audit log + receipts + outbox (one SQLite transaction)

Source: R:t3code ("one transaction for event + projection + receipt + outbox", adapted), ADR1 §4 ("State"), V P5, R:dsh, RA2, RC3.

Storage is **current-state tables** (the rows the UI and handlers read), an **append-only audit log**, **receipts** and an **outbox**, all written in one transaction. The audit log is a record, not the source of truth: nothing is rebuilt from it (RA2; trade-off in §12.4). Receipts and the outbox stay because they carry "a command is processed once" and "an unknown outcome never resends" (V P5).

```
 command (from shell / tt / adapter / scheduler / effect result)
   |  { commandId, name, args, actor }
   v
 +-------------------------------------------------------------------+
 | BEGIN IMMEDIATE                                                   |
 |  1. receipts: INSERT commandId  -- duplicate? return old result   |
 |  2. load the state rows the handler needs (with their version)    |
 |  3. decide(state, command) -> changes[], effects[]   (pure)       |
 |  4. state tables: UPDATE ... WHERE id = ? AND version = ?  (CAS)  |
 |  5. audit: INSERT one row per transition (seq = last + 1)         |
 |  6. outbox: INSERT effects (pending, dedupeKey, class, serialKey, |
 |     preconditions)                                                |
 | COMMIT                                                            |
 +-------------------------------------------------------------------+
   |  after commit only
   +--> publish changed rows to subscribers (shell)
   +--> wake outbox workers
```

- **Single writer.** One connection writes; WAL mode; `BEGIN IMMEDIATE`; `SQLITE_BUSY` handled by the store, not by callers (RT §5: "forced SQLITE_BUSY commits exactly once").
- **Each state row carries `{state, since, reason?, asOf, version}`** (ST §6.3); `version` increments on every change and is the CAS key.
- **Audit row:** `{seq, at, commandId, actor, entity, id, from, to, reason, decider (rule id | owner | code path), refs}`. Trace lines and receipts in the UI read from it. Secrets never appear (INV-CRED-001).
- **Outbox row:** `{id, effectType, payload (refs only, never secrets), dedupeKey, class, serialKey, preconditions, status, claimEpoch, leaseUntil, subject (taskId/attemptGen/...), createdSeq}`.
- **Claim with CAS and epoch (RC3).** A worker claims with `UPDATE outbox SET status='claimed', claimEpoch=claimEpoch+1, leaseUntil=? WHERE id=? AND status='pending'`; only one claim can win. Every result command carries `(outboxId, claimEpoch)`; a result with an older epoch is rejected and audited (INV-OUTBOX-003).
- **Send gate (RC3).** `preconditions` records the versions the effect was decided against: `{controlVersion, attemptGeneration, mandateVersion, approvalState?, questionState?, requestKey?}` (`controlVersion` is the attempt's control version defined by C0, which changes only on cancel, retry, verification, finalize, unknown, done and failed, so resolving one approval does not invalidate a queued answer to another; the task row `version` is not a precondition). The transaction that moves a row to `in_flight` re-reads them; any mismatch marks the row `superseded` and nothing is sent (INV-OUTBOX-004).
- **Serial keys (RC3).** Effects with the same `serialKey` (one per attempt for everything sent to its agent: turn start, approval answer, interrupt) run strictly one at a time in `createdSeq` order. A committed cancel supersedes, in the same transaction, every not-yet-`in_flight` effect on that key (INV-DISPATCH-003).
- **Effect classes** decide crash recovery (§8):

| Class | Meaning | Examples | After a crash with `in_flight` committed and no result |
|---|---|---|---|
| `idempotent` | Repeating has no extra external effect | read agent status, list worktrees, `turn/interrupt`, post a notification with a dedupe id, query a PR's state | Re-run |
| `probeable` | Not idempotent, but a read-only probe can prove it happened | `git push` (remote ref = expected SHA), worktree create (path + HEAD), PR create (`gh pr list --head <branch>` finds exactly one), archive commit (content check, §2.8.4) | Run the probe: confirmed -> done; anything else -> `unknown` |
| `once` | Neither | start or continue an agent turn, answer an agent approval, an owner-approved check with external side effects (§2.8.2) | `unknown`; never re-run automatically (V P5, R:orca) |

- **Outbox lifecycle:** `pending -> claimed(epoch, lease) -> in_flight -> done | failed | unknown`, plus `pending | claimed -> superseded`. `in_flight` is committed **before** a `once` effect touches the outside world; the worker then performs it and reports the result as a new command (`effect.completed` / `effect.failed`). That ordering is what makes "unknown" detectable.

### 2.3 Bot runtime (from Slice 2)

Source: V §2, §8 ("Bot brain is either an API model or an external agent session"), R:Mowen (Bot = name + role prompt + model + allowlist; delegation one level, ≤4, budget), R:orca (SOUL.md + MEMORY.md).

- **Bot definition (owner-edited, versioned):** `{id, name, avatar, rolePrompt, brain, toolAllowlist, memoryScope, defaultMandateTemplate}`.
- **Brain kinds:**
  - `api-model` (Slice 2): provider + model id + **context length (required; L)** + key ref. Calls go through `models/`.
  - `agent-session` (Slice 4): a persistent agent session (Codex app-server first; Claude / ACP after Slice 3) run by a lane host under a read-only lane sandbox profile. Lets coding agents sit in group chats (R:Mowen #10). Uses the CLI's own login (SEC S1).
- **Turn executor:** build context (role prompt; memory as quoted notes; the conversation window the Bot may see; tool specs) -> call brain -> stream parts (text, trace steps, tool calls) to the conversation -> every tool call passes `authz` -> reply ends with a receipt.
- **Delegation:** depth 1, ≤ 4 per task, budget per delegation (R:Mowen; configurable). Approvals inside a delegated turn bubble to the delegator's conversation (R:Mowen).
- **Model availability:** provider errors classified into `bot.model_unavailable` reasons `quota` / `provider` (SJ).
- **Bot state is a projection** of its sessions and tasks; parent shows the highest-priority child kind (ST §6.1 "Aggregation").

### 2.4 Conversation and group router (from Slice 4)

Source: V §8 ("deterministic group routing; an uncertain routing decision falls back to the default owner, never drops the message"), R:multica (explicit-@ priority; Bot messages do not route), R:orca (replyMode; one handoff per round), R:raft (wake-everyone = avoid), R:Mowen (observed silent swallow by an LLM routing call; host could not see history).

Rules, all deterministic code:

1. Direct conversation -> its Bot.
2. Group, owner message with explicit `@Bot` mentions -> exactly those Bots, in mention order.
3. Group, no mention -> the group's **default Bot** (host).
4. Unknown `@name` -> default Bot, plus an inline notice naming the unknown mention. Never dropped (INV-ROUTER-001, owned by C24).
5. Bot output never wakes other Bots, except an explicit `@Bot` handoff parsed from the output: at most one handoff per round, rounds per owner message ≤ group limit (default 3, R:Mowen moderated mode).
6. **Moderated mode** (U3): opening (host) -> rounds (each participant once per round, sequential, each sees the full prior transcript) -> host follow-up -> closing (host summary with code-enumerated next actions). Round limit is code; the host's judgment only chooses whether to close early.

A model never decides who receives a message. A host Bot's text may *say* who should speak; only explicit `@` in that text is acted on.

### 2.5 Agent adapters (driver / instance / session)

Source: R:t3code (driver/instance/adapter split with capability flags; "never emulate missing permission modes"), ADR1 §4 (one adapter per agent; declare approval coverage and config-isolation policy), S1 §3–4, ADR3 §2.4 (generated types, replay transcripts, drift CI), CX, OD2, OD7.

```
Driver (one per agent kind)          Instance (owner-configured profile)
  codex [Slice 1]                      binary path, model, env/proxy,
  claude | acp:agy | acp:omp [Slice 3] config isolation, pinned version,
  - discover binary (explicit path,    sandbox profile template
    explicit PATH setting)                     |
  - read --version                             v
  - capabilities()                     Session (bound to one lane attempt
  - start(instance, lane)                or, from Slice 4, one Bot)
                                         start / send / respond / interrupt /
                                         resume? -> event stream
```

**Normalized event stream** (from every adapter): `session.started`, `message.delta`, `message.completed`, `item.started{itemId, kind, detail}`, `item.completed{itemId, status}`, `request.opened{requestKey, itemId?, kind, action, availableDecisions?}`, `request.resolved{requestKey}`, `question.asked{requestKey}`, `plan.updated`, `usage`, `turn.completed{turnId, status}`, `session.error`, `process.exited{code}`. `requestKey` is the adapter's durable identity of an agent request (for Codex: §2.5.1). Unknown agent notifications are logged and ignored; unknown agent *requests* get an error/deny reply within a bounded time (INV-ADAPTER-001, owned by C8).

**Capability flags** (declared by the driver, checked against the instance's pinned version):

| Flag | Codex (app-server) [Slice 1] | Claude (Agent SDK) [Slice 3] | agy (ACP) [Slice 3] | omp (ACP) [Slice 3] | Source |
|---|---|---|---|---|---|
| resume | yes (`thread/resume`, survives new process) | yes (`query({resume})`) | advertised, not exercised | advertised, not exercised | S1 §2–3 |
| cancel | `turn/interrupt` (turn ends `interrupted`) + `thread/backgroundTerminals/clean` (`experimentalApi`; `turn/interrupt` alone leaves a running command alive), lane host kills the process tree as fallback (S4) | not exercised in S1 | yes (`session/cancel`, 27 ms) | yes (36 ms) | S1 §2–3, CX |
| approval coverage | `commandExecution` (8 approvals exercised in S4), `fileChange` (fileChange not exercised), network via `networkApprovalContext`, `item/permissions/requestApproval` | per tool via `canUseTool` (needs `permissionMode: "default"`, `settingSources: []`) | `write_file`, `run_command` in default mode | **bash, edit, delete, move only; new-file writes not gated** | S1 §4, L, CX |
| own sandbox | Seatbelt (`readOnly` / `workspaceWrite`; `externalSandbox` to skip it). `readableRoots` / `readOnlyAccess` rejected by codex 0.173.0 (S4) | no | unknown | unknown | S1 §2, CX, S4 |
| runs inside the lane sandbox | yes, with `sandboxPolicy: externalSandbox` (variant A); Seatbelt cannot nest, so `workspaceWrite` inside the lane profile fails every command (S4) | to verify (C20) | to verify (C21) | to verify (C21) | OD3 |
| rejected tool ends turn | no | no | **yes** | no | S1 §4 |
| config isolation | `-c` overrides disable the owner's hooks, plugins, apps, memories, notify and every MCP server (one inline table per server, names from `codex mcp list --json`), login kept (OD7, S4); checked at session start: `hooks/list` empty and every thread MCP entry has no tools and `serverInfo == null` | `settingSources: []` | n/a known | uses existing `~/.omp` auth | S1 §4, CX |
| structured questions | `item/tool/requestUserInput` | via a tool routed through `canUseTool` (to verify) | no | no | CX |

Rules:
- **Never emulate a missing mode.** If an agent cannot gate an action class, the mandate shows the gap to the owner at dispatch, the lane sandbox limits it, and verification checks the result (diff confined to the worktree) (R:t3code; INV-AUTHZ-008, owned by C9).
- **Version pinning and drift.** Each driver records the tested CLI versions. Any other version -> instance `untested`; dispatch to it requires owner opt-in. Codex types are generated from the pinned schema and CI diffs them; bumping a CLI re-records its replay transcripts in the same change (ADR3 §2.4, S1 §5).
- **Forbidden agent methods.** The Codex adapter never calls `config/value/write`, `config/batchWrite`, `thread/shellCommand` (runs outside the sandbox, CX) or `externalAgentConfig/import`; a lint rule lists them.
- **Claude CLI resolution (Slice 3):** the SDK cannot find its bundled CLI inside the compiled binary; the driver points at the installed `claude` and records its version (ADR1 R2, S1 §4).
- **Environment:** every agent child gets an explicit env built from core settings (PATH, proxy, `TT_SOCKET`, `TT_TASK_ID`, `TT_GENERATION`, and only the credential values the mandate injects, §2.12); nothing inherited (L: pass `env` explicitly to `Bun.spawn`).

#### 2.5.1 Codex approval protocol mapping (Slice 1)

Source: CX "Approvals" (message order, fields, decisions), "`tool/requestUserInput`", "Permission requests", "MCP server elicitation requests"; RC5.

Message order documented by CX for command execution and file change approvals:

```
codex app-server                                   core (adapter)
  |--item/started {item: commandExecution|fileChange,     record item (itemId,
  |                id = itemId, status inProgress}  -->   command/changes, cwd)
  |--item/commandExecution/requestApproval                 request.opened
  |    JSON-RPC id = requestId (server request)            requestKey =
  |    params {itemId, threadId, turnId, reason?,  -->      (laneId, connEpoch,
  |            command?, cwd?, networkApprovalContext?,      requestId)
  |            availableDecisions?, ...}                   (itemId is NOT the key)
  |<-- JSON-RPC response {id: requestId, result: {decision}}   (once effect)
  |--serverRequest/resolved {threadId, requestId}   -->   request.resolved
  |     "answered or cleared"                              (ack if we answered;
  |                                                         cleared otherwise)
  |--item/completed {item, status: completed|failed|declined} --> item.completed
```

Interrupt ordering measured by S4: with an approval pending, `turn/interrupt` gives `turn/completed{status: interrupted}` **before** `serverRequest/resolved` for the pending request, and that item gets **no** `item/completed`. The adapter registers its turn waiter before sending `turn/interrupt`; replay fixtures cover this order.

- **Persisted mapping** (RC5): `agent_requests(laneId, connEpoch, threadId, turnId, itemId, requestId, method, state, answeredDecision?, answeredAt?, resolvedAt?, itemStatus?)`. The JSON-RPC `requestId` is unique per connection only, so the key includes the lane host's connection epoch. Item details come from the earlier `item/started` with the same `itemId`; if a request arrives without a recorded item, the card shows only the request fields.
- **Acknowledgement:** `serverRequest/resolved` for a `requestId` we answered is the delivery acknowledgement (`approval: sending -> allowed_once | allowed_for_task | denied`). The later `item/completed` records what actually happened to the item.
- **Cleared requests:** `serverRequest/resolved` for a request we did **not** answer means Codex cleared it (CX: turn start, turn completion, or interruption clear pending requests) -> `approval.superseded(cleared)` (gap G-10); any queued answer for it is superseded by the send gate.
- **Decision mapping:** Allow once -> `accept`. Allow for task -> the core records a grant and answers each later matching request with `accept`; `acceptForSession` is **not** used, because it would move the grant into Codex's memory, outside the mandate and the audit log. `acceptWithExecpolicyAmendment` is never used (it changes Codex's exec policy, which is trust configuration, SEC S5). Deny -> `decline`. Task cancel -> `turn/interrupt` + `thread/backgroundTerminals/clean`, not `cancel`. The adapter answers only with a decision listed in `availableDecisions` when present, **except `decline`, which is always allowed**: S4 saw `availableDecisions = ["accept", {acceptWithExecpolicyAmendment}, "cancel"]` for commands, and `decline` was honoured.
- **Network approvals:** when `networkApprovalContext` is present the action is `network{host, protocol, port}`, not `exec`; CX says one answer may unblock several queued requests to the same destination, so a grant is per destination.
- **Permission requests** (`item/permissions/requestApproval`): a request to widen the sandbox. Classified as scope widening -> owner; the answer grants only the approved subset, never `scope: "session"`.
- **Questions** (`item/tool/requestUserInput`): attention item of kind question; `autoResolutionMs` is ignored (the owner answers or the request is cleared).
- **MCP elicitation** (`mcpServer/elicitation/request`): MCP servers are disabled by the `-c` overrides (OD7); if one arrives anyway, answer `decline` and raise `session.error` (isolation broken).
- **Sandbox policy:** `approvalPolicy` and `sandboxPolicy` are set on `thread/start` / `turn/start` (CX). **Variant A (S4):** our lane profile outside, Codex `sandboxPolicy: externalSandbox`. Nesting is impossible (`sandbox_apply: Operation not permitted`, exit 71), and a Codex-only permission profile (variant C) lets commands write outside the worktree. The outer lane profile is the only enforcement boundary.

### 2.6 Task / lane dispatch

Source: R:orca (Task/Dispatch, double-ID completion, generation fencing, "unknown never resends"), R:multica (Issue/Run; CAS + claim recovery), V D-002, U1, SJ `task`, OD3, OD5, RC1, RC3, RC4, RA6.

- **Task** -> many **Attempts** (generation 1, 2, ...), at most one active (INV-DISPATCH-008).
- **Lane** for an engineering attempt: `git worktree add <worktreeRoot>/<repo>/<change-id>-g<N> -b change/<change-id>[-g<N>]` from the base commit recorded at dispatch (root and naming: §12 Q3). The core runs this outside the lane.
- **Fix rounds** (OD5): a verification failure classified as a code failure (tests, lint, typecheck) sends one fix turn to the **same** session with the failure evidence. **At most 2** automatic fix rounds per attempt; a mandate may lower it, never raise it (INV-DISPATCH-006). The task stays `running`; the trace shows `step.failed -> step.fixed`. Targets the ~53% rework rate (V §1) without owner relays.
- **Agent start failure:** `task.failed(agent_start)` (gap G-11), visible with the CLI's message; no automatic retry and no circuit breaker (RA1). Instance readiness (`not_installed`, `not_logged_in`, `untested`) is checked by the dispatch gate (gap G-5).
- **No automatic task retry.** `failed -> queued` only by owner 重试, which creates generation + 1 (SJ `task.failed.to`).
- **Human takeover:** "open lane" opens the owner's terminal app at the worktree (`open -a <terminal> <worktree>`); talktalk embeds no terminal and owns no PTY (RA1). The terminal runs as the owner, outside the lane sandbox. Terminal output is never treated as a result (V P4); changes the owner makes are picked up by the next quiescence check (§2.6.4).
- **No power assertion in v1** (RA1): neither U1 nor U5 needs one to be correct. Idle sleep pauses a lane; on wake the agent continues or the turn fails visibly. Risk R-A8 (§12.5).

#### 2.6.1 Lane host: lanes survive core restarts (RA6)

```
 core (LaunchAgent, AbandonProcessGroup=true)
   |  spawn detached (new session):  talktalk-core lane-host --lane L
   v
 lane host L (outside any sandbox; same UID)
   |-- connects to the core's lane-host socket (control dir), lane-host token
   |-- spawns:  sandbox-exec -f <profile L> codex app-server -c ... (stdio)
   |-- appends every agent message to control-dir/lanes/L/journal.ndjson
   |   (offset, connEpoch, raw JSON-RPC line) BEFORE forwarding it
   |-- forwards core -> agent writes only when they carry the current
   |   (outboxId, claimEpoch) and the core's lane lease
   +-- serves <laneRuntime>/L/tt.sock for `tt` inside the lane
```

- The lane host only relays and journals; it makes no decisions. It never holds the owner token.
- **Detach rules (S4):** the lane host is started with `setsid` (own session) **and** the core plist sets `AbandonProcessGroup = true`; S4 killed a lane host only when both were absent, and kept it alive across `launchctl kickstart -k` with either. Because setsid lane hosts also survive `launchctl bootout` of the core, **uninstall stops every lane host explicitly** (C6).
- **Codex binary pinned per lane:** at lane start the lane host resolves the real path of the configured `codex` binary (Homebrew upgrades change it) and the lane profile is generated from that path (S4 finding 6).
- **Core restart:** lanes keep running. On start, the core reconnects to every live lane host, reads each journal from its last acknowledged offset and processes the missed agent messages exactly once (journal offset is the idempotency key, T6; INV-DISPATCH-007). A pending approval simply waits while the core is down: the agent is blocked on our answer.
- **Lane host crash or agent exit:** the agent's stdio is gone, so the session is gone; rules of §8.2 apply (`outcome_unknown(lane_host_lost)` if a `once` effect was in flight, gap G-9).
- **Why not one launchd job per lane:** a per-lane plist would be written and loaded per dispatch, and each new plist triggers a macOS background-item notification (L candidate, S3b §10).

#### 2.6.2 Lane sandbox and the owner channel (OD3, RC1)

Threat (RC1): agents run as the owner's UID. Without an OS boundary, any process in a lane can read `run/ws.json` or the DB, take the owner token and send owner commands (accept, allow, merge). A peer-UID check cannot tell them apart.

Threat (S4): **trust config planted by a lane.** With `~/.codex` writable, a lane could write `~/.codex/config.toml`, `hooks.json` or `AGENTS.md` and plant hooks or MCP servers that the owner's own unsandboxed Codex sessions load later. Closed by the Codex-home rules below.

Each lane's agent process tree runs under a Seatbelt profile generated per lane (deny by default, explicit denies last, **real paths only**) and applied with `sandbox-exec -f` by the lane host. Seatbelt restrictions are inherited by every child process, so commands the agent runs are covered too. Rules below are the ones S4 measured (`spikes/s4-sandboxed-codex/src/profile.ts`).

| Resource | Lane profile (Slice 1 default) |
|---|---|
| Control directory (DB, owner socket, owner token, lane-host socket, journals) | **deny** read, write, and `network-outbound` to its Unix sockets |
| The lane's worktree | read + write |
| The repo's git common dir | read all; write only `objects/**`, `worktrees/<this lane>/**`, `refs/heads/<this branch>` + `.lock`, `logs/refs/heads/<this branch>`; `packed-refs.lock`, other refs, tags, hooks and `config` denied (S4) |
| Lane tmp (`TMPDIR`) | read + write |
| `<laneRuntime>/<laneId>/` (only `tt.sock`) | connect |
| Other lanes' worktrees and runtime dirs | deny |
| Agent's own home (`~/.codex`) | usable **only by the pinned codex binary** (`require-not (process-path CODEX_REALPATH)` deny); lane commands may not exec codex themselves; writes to `config.toml`, `hooks.json`, `AGENTS*.md`, `requirements.toml`, `*.config.toml`, `rules/`, `skills/`, `plugins/`, `prompts/`, `agents/`, `hooks/`, `memories/` denied (S4) |
| Other agents' homes and secrets (`~/.claude`, `~/.gemini`, `~/.omp`, `~/.ssh`, `~/.aws`, `~/.config`, `~/Library/Keychains`) | deny (explicit, last) |
| Rest of `$HOME` | deny, except paths in `mandate.scope.readPaths` |
| Network | only `localhost:<lane proxy port>`; Seatbelt cannot filter host names, so the lane host runs a per-lane filtering proxy outside the sandbox (allowlist from the mandate: `chatgpt.com`, `auth.openai.com` for Codex, plus package registries for the repo) chained to the owner's upstream proxy; no DNS inside the lane (S4) |
| Mach services | explicit allowlist (25 services in S4), no broad `mach-lookup` |
| System paths (`/usr`, `/bin`, `/sbin`, `/System`, `/Library/Apple`, Command Line Tools, Homebrew prefixes) | read + map-exec |

Lane environment (nothing inherited, S4): `HOME`, `USER`, `PATH` (CLT first), `TMPDIR` = lane tmp, `GIT_CONFIG_GLOBAL` = lane gitconfig (`gc.auto=0`, `maintenance.auto=false`), `GIT_CONFIG_NOSYSTEM=1`, `HTTP(S)_PROXY`/`ALL_PROXY` = lane proxy, empty `NO_PROXY`, `TT_SOCKET`, `TT_TASK_ID`, `TT_ATTEMPT_ID`, `TT_GENERATION`, plus mandate-injected credentials (§2.12).

- **Owner channel the sandbox cannot reach:** owner commands are accepted only on the owner socket in the control directory. The WebView has no network listener to talk to: it calls its Rust host over Tauri IPC, and the Rust host speaks to the owner socket (§2.14; ADR 0001 amendment proposed, §12.1 Q17). A sandboxed process can neither read the token nor connect to the socket path.
- **Defence in depth:** the owner socket checks the peer's pid (`LOCAL_PEERPID`) and rejects peers that are sandboxed (`sandbox_check`). Verified by S4 (a real lane profile is denied before connect; a weakened profile reaches the server and gets `REJECT sandboxed`). Not covered: `LOCAL_PEERTOKEN` audit-token checks against pid reuse.
- **Escalation test** (INV-SEC-001): a probe binary from `packages/testkit` runs inside a real lane profile and must fail to read the control directory, the token and the DB, fail to connect to the owner socket and the lane-host socket, fail to reach another lane's `tt.sock`, and get "not permitted" for an owner command sent over its own `tt.sock`. The suite is S4's 48 probes (all failed closed) plus its 3 positive controls (own `tt.sock`, worktree write, proxy to an allowlisted host), extended with the trust-config writes above.
- **Known limit:** the codex process itself must read `~/.codex` for its login (OD7). Commands the agent runs can no longer read it (S4: `cat auth.json`, a lane-started codex with `fs/readFile`, and `codex login status` all denied under the Codex-home rules), but a prompt-injected model could still try Codex's own tools; exfiltration is limited to the proxy allowlist. `objects/` stays writable (a lane could delete shared objects). Risk R-A9.
- `sandbox-exec(1)` is marked deprecated by Apple but still ships, and Codex's own macOS sandbox is a Seatbelt policy (CX "Sandbox read access"). Risk R-A10.

#### 2.6.3 Fencing, inbound and outbound (RC3)

- **Inbound:** every adapter event and every `tt` call carries `(taskId, attemptId, generation)`; the lane identity comes from which lane-host connection or `tt.sock` it arrived on. A stale or mismatched tuple is rejected and audited (INV-DISPATCH-002). Completion needs both ids to match (R:orca double-ID).
- **Outbound:** claim epoch + CAS on every outbox claim; the send gate re-checks the attempt control version, attempt generation, mandate version and (for approval and question answers) the request's state in the transaction that marks the effect `in_flight` (§2.2). The lane host additionally refuses a write whose claim epoch is older than the last one it saw for that outbox row.
- **Cancel vs. send:** one serial key per attempt. A committed cancel supersedes every queued send for that attempt; an already `in_flight` send finishes or goes `unknown`; then `turn/interrupt` runs. Model-based tests with the deterministic scheduler explore interleavings of {owner answer, owner cancel, agent request cleared, agent exit, core restart, lane host restart} (INV-DISPATCH-003).
- **No bearer token in the lane.** The `tt.sock` path is the lane's capability; a token in the agent's environment would be readable by everything in the lane anyway. The lane host closes the socket when the attempt is terminal.

#### 2.6.4 Completion, quiescence and the candidate (RC4)

`turn.completed` and `tt report ready` only **trigger** a completion check; neither marks anything done (V P2, R:dsh).

```
 trigger (turn.completed | tt report ready)    dedupe key: (attemptId, generation, turnId)
   |
   v
 quiescent?  - agent turn completed (Codex: turn/completed received;
               a `tt ready` while the turn is still in progress only waits)
             - no item without item/completed
             - worktree digest unchanged across two samples a settle
               interval apart (injected Clock)
   |  no -> wait (bounded); still not quiescent at the bound -> stay running,
   |        trace line "agent still writing"
   v  yes
 candidate:  headSha     = HEAD of change/<id>
             dirtyDigest = hash of `git status --porcelain=v2` + content hashes
                           of every dirty or untracked, non-ignored file
             candidateSha = commit object of the full worktree built with a
                           temporary index (git add -A; write-tree; commit-tree);
                           does not move the branch or touch the agent's index
             targetSha   = origin/<base branch> at this moment
   |
   v
 verification on candidateSha (s2.8)
```

- A second trigger with the same candidate (`candidateSha` equal) is a no-op. A trigger with a different candidate while verification runs marks the running verification stale; it is cancelled and verification restarts after the next quiescence.
- Evidence is bound to `(candidateSha, headSha, dirtyDigest, targetSha)`. Before every final action (§2.8.4) the core recomputes `headSha` and `dirtyDigest`; any change -> re-verify (INV-DISPATCH-005).

#### 2.6.5 Task lifecycle

Display states are SJ `task.*` plus approved gaps G-1, G-2 and proposed G-8 (§12.3); internal phases in brackets.

```
            owner dispatch / accepted proposal
                       |
                       v
   +--------+  gate ok  +---------+  request.opened (to owner) +------------------+
   | queued |---------->| running |--------------------------->| waiting_approval |
   +--------+           +---------+<---------------------------+------------------+
     |  ^                 |  |  |    resolved (answer acked)      |
     |  | owner retry      |  |  | dependency / owner_input       | lane host lost
     |  | (new gen)        |  |  v                                v while sending
     |  |                  |  | +---------+                 +-----------------+
     |  |                  |  | | blocked |                 | outcome_unknown |
     |  |                  |  | +---------+                 +-----------------+
     |  |                  |  | quiescent candidate           ^   | owner: mark result,
     |  |                  |  v                               |   | re-dispatch (new gen)
     |  |                  | +-----------+ code fail, <2 fixes |   v
     |  |                  | | verifying |--> fix turn -------+  done / failed / queued
     |  |                  | +-----------+   (back to running)
     |  |                  |   | pass            | fail, no rounds left
     |  |                  |   v                 v
     |  |                  | +-----------------+ +--------+
     |  +------------------|-| awaiting_review | | failed |
     |                     | +-----------------+ +--------+
     | owner cancel        |   | owner accept        ^ PR closed unmerged
     v                     |   v                     |
 +-----------+             | +------------+  +----------------+
 | cancelled |<------------+ | finalizing |->| awaiting_merge |
 +-----------+   cancel      | [archive,  |  | (owner merges  |
                             |  push, PR] |  |  on GitHub)    |
                             +------------+  +----------------+
                               |    ^ merge detected   |
                  conflict /   |    +------------------+
                  target moved v    [cleanup: worktree, local branch -d]
                       +---------+         |
                       | blocked |         v
                       +---------+     +------+
                                       | done |
                                       +------+
```

### 2.7 Approvals and authorization scopes

Source: V P3, §8 ("auto mode in layers"; "code enumerates options"), R:dsh (Ticket + Mandate in one transaction), R:pi-jev (deterministic layer first; unavailable => not allowed; intent only from human messages), SEC S5, AC (tiers), SJ `approval.*`, `risks`, OD6, RC8.

**Mandate** (created in the same transaction as its task or run; INV-AUTHZ-003):

```
Mandate {
  id, version, subject: taskId | runId | botTurnId
  grantedBy: { kind: owner_message | owner_action | job_definition, ref }
  intent: explicit | inferred           // inferred => owner confirmation first
  template: policyTemplateId@version    // owner-defined defaults per repo x kind
  scope: {
    worktree, readPaths[], writePaths[]  (default: worktree/**)
    exec: { allow[], deny[] }            (exact argv, or prefix for allowlisted
                                          non-executing commands only)
    network: { hosts[], methods[] }      (default: package registries, GET)
    tools[]                              (Bot tools, Slice 2+)
    secrets[]                            (credential refs injected, s2.12)
    externalEffects: []                  (push/merge/send: always empty; S5)
  }
  budget: { maxTurns, maxFixRounds (<= 2), wallClock }
  expiresAt
  grants[]                               // appended only by owner decisions
  coverageGaps[]                         // from the adapter, shown at dispatch
}
```

A model never writes to a mandate (INV-AUTHZ-003). A Bot may *request* a dispatch (Slice 2+); code instantiates the mandate from the owner's template, and the request cannot exceed it.

**Decision pipeline** for every agent request and every Bot tool call. There is no decision model in v1 (OD6): everything code cannot decide goes to the owner.

```
 request.opened / tool call
   |
   v
 [1] normalize -> Action { kind: exec|write|create|delete|network|git_push|
                           merge|send|secret_use|trust_config|sandbox_widen|...,
                           argv, cwd, paths, contentDigest? }
   |
   v
 [2] classify (code) -> reasons[] in { scope, external, irreversible, credential,
                                        trust_config (G-3), interpreter }
   |
   +-- irreversible | credential | external-visible | trust_config | sandbox_widen
   |        -> OWNER (always; SEC S5; no grant or rule can allow)
   +-- matches mandate.exec.deny or a hard rule  -> DENY (reason sent to agent)
   +-- inside scope + grants (exact match rules below), no reasons -> ALLOW
   |        (audit row with rule id; trace line)
   +-- anything else                             -> OWNER
   |
   v
 [3] OWNER: attention item + approval card
       Allow once | Allow for task (tiers 1-2 only; exact grant shown) | Deny (+note)
```

- **Tiers** (AC, SJ `risks`): scope (1), external (2), irreversible (3), credential (3), trust_config (3, G-3). Tier 3 never offers "Allow for task".
- **Interpreters and scripts (RC8).** An action that executes code chosen by its arguments (shells with `-c`, `python`, `node`, `bun`, `deno`, `ruby`, `perl`, `npx`/`bunx`, `npm|pnpm|yarn|bun run|exec|x`, `make`, `just`, `cargo run`, `go run`, `env`, `xargs`, `find -exec`, any path inside the worktree run as a program; list maintained in code) is **never** auto-approved by prefix. Its normalized action carries `contentDigest`: the hash of every worktree file the argv names or the runner resolves (script file, `package.json` script body, `Makefile` target recipe). A grant for it matches only the identical argv, cwd and digest; a changed script asks again. The lane sandbox (file and network limits) is the backstop when classification misses.
- **Exact by default.** Every other command grant matches the exact argv + cwd; prefix grants exist only for a short allowlist of commands that do not execute other code (e.g. `git status`, `git diff`, `ls`) (§12 Q12).
- **Unavailable means not allowed.** Any classification error routes to the owner (INV-AUTHZ-004, owned by C9).
- Owner answers are kept in the audit log with the normalized action; that is enough to evaluate an automatic layer after v1, without building one now (OD6).

**Approval lifecycle** (SJ `approval`): `pending -> sending -> allowed_once | allowed_for_task | denied | delivery_failed`; `pending -> expired | superseded(newer | task_ended | cleared)`. `sending -> <outcome>` happens on the agent's acknowledgement (Codex: `serverRequest/resolved`, §2.5.1). Auto-decisions are audit rows and appear as trace lines, not cards.

### 2.8 Verification and acceptance

Source: V P2, U1, D-002, §9 Q1–Q2; AG R5–R6; R "OSS" (none of orca/multica/dsh verify acceptance automatically — the differentiator); OD4; RC2, RC4, RC6, RC7; RA5.

#### 2.8.1 Inputs and where it runs (RC2)

- **Inputs:** change id, candidate `(candidateSha, headSha, dirtyDigest, targetSha)` (§2.6.4), base commit, the change's `tasks.md` **as dispatched** (base version), the repo's check configuration.
- **Verify directory:** a fresh checkout of `candidateSha` in a verify worktree owned by the core, never the agent's live worktree. The repo's `prepare` command (e.g. `bun install --frozen-lockfile`) runs first. Option per repo: an APFS clone (`cp -c`) of the lane worktree to reuse ignored files such as dependencies; evidence then says "ignored files reused".
- **Verify sandbox:** its own Seatbelt profile: read + write only the verify directory and a temp dir; no control directory; no other worktrees; network only the package registries during `prepare`, none afterwards (per-repo override, shown in evidence); no credentials injected; per-command timeout; scrubbed env. Verification therefore has no external side effects.

#### 2.8.2 Steps

1. Parse `tasks.md`. Each task: verification command, or `manual: <what to check>`, or neither (AG R5).
2. Run every task command from the **base** version; record exit code, duration, output digest, redacted tail -> evidence.
3. **Tasks without an executable command (RA5).** Historically 88% of tasks have none (V §1: 12% do). The verifier does not reject them: it runs the repo's **default checks** and marks each such task **"needs owner review"** on the acceptance checklist. Default checks are detected per repo from its files (`package.json` scripts `check` / `test` / `lint` / `typecheck`; `Makefile` `test` / `check`; `Cargo.toml` -> `cargo test`; `go.mod` -> `go test ./...`; `openspec/` -> `openspec validate <id> --strict`), shown to the owner at the first dispatch to that repo and confirmed once (§12 Q19). For talktalk: `openspec validate <id> --strict`, `bun run check:fast`.
4. **Checks with external effects.** A check the repo config marks `sideEffects: external` (deploys to SIT, posts somewhere) never runs automatically in v1; it becomes an owner checklist item (V §9 Q2). If the owner asks to run one, it is a `once` effect outside the verify sandbox; a timeout, crash or ambiguous result -> verification `unclear` -> `task.outcome_unknown(verify_unclear)` (gap G-9), never re-run automatically.
5. Tamper checks (code): verification commands changed vs. base; tests deleted or skipped; `tasks.md` checkboxes ticked without passing evidence; files outside the worktree changed (covers coverage gaps); secrets in the diff (pattern rules + exact values of any injected credential, §2.12). Any hit -> flagged in the evidence bundle; the task cannot pass without owner review.
6. `manual:` tasks and "needs owner review" tasks form the owner's acceptance checklist; they never auto-pass (INV-VERIFY-001).

- **Outcomes:** all pass -> `awaiting_review`; code failure + fix rounds left -> fix turn; otherwise `failed(tests)`. Infrastructure errors (timeout of a side-effect-free check, missing tool) are neither a pass nor a fix round; side-effect-free checks may be re-run after one.
- **Free-form tasks (D-002):** verification = diff + logs + the repo's default checks; always `awaiting_review`.
- **Dispatch gate for `change` tasks:** refuses only a change that fails `openspec validate --strict`, has no ready instance, or already has an active lane. A change whose tasks lack commands is dispatched; its tasks go through step 3.

#### 2.8.3 Acceptance and merge path (OD4)

After owner 验收 the core pushes the lane branch and opens a pull request. **The owner merges** (on GitHub); **CI is the gate** (ADR3 §2.7). talktalk never merges. Merge detection is an `idempotent` PR-state query on a timer (T13) and on owner request.

#### 2.8.4 Finalize (RC6, RC7)

```
 owner accept
   |
   v
 acquire final-operation lock for realpath(git rev-parse --git-common-dir)
   |   (DB lease; one finalize sequence per repo at a time, across all lanes)
   v
 re-check candidate: headSha + dirtyDigest unchanged?   no -> re-verify, release
   v yes
 openspec archive <id> in the lane, commit on change/<id>        (probeable)
   probe: archive dir openspec/changes/archive/<date>-<id>/ holds every file of
          the change; openspec/changes/<id>/ is gone; the spec deltas applied;
          a commit on change/<id> contains exactly these paths; tree clean
   incomplete -> outcome_unknown(archive_unconfirmed); stop; NO cleanup
   v
 fetch target; target == evidence.targetSha ?
   no -> merge candidate onto the new target in a verify dir:
           conflict -> blocked(merge_conflict) -> fix turn (rebase) or owner
           clean    -> re-run verification on the merge result; fail -> failed(tests)
   v yes / re-verified
 git push change/<id>   (probeable: remote ref == expected SHA)
 gh pr create           (probeable: exactly one PR for the head branch)
 release lock  ==> task: finalizing -> awaiting_merge
   ...
 PR merged (detected) -> lock -> remove worktree; `git branch -d` (refuses
   unmerged) -> release  ==> task: -> done
 PR closed unmerged    -> task: failed(pr_closed); worktree kept
```

- Source and target SHAs are part of the evidence; the PR body carries change id, candidate SHA, target SHA and the evidence summary (ADR3 §2.9).
- A worktree is removed only after the merge is confirmed or the owner discards the task (INV-FINAL-001).

### 2.9 Scheduler and intake (U5, Slice 2)

Source: R:dsh (Source -> immutable Trigger -> code Gate -> Ticket + Mandate in one transaction -> outbox; completion by external fact), V U5, SJ `job.*`, `source.*`, CS §6.

```
 Scheduler tick (injected Clock) / wake / core start
   |
   v
 Trigger { jobId, scheduledFor }      immutable; receipt key = (jobId, scheduledFor)
   |
   v
 Gate (code): job enabled? already triggered? sources ready? credentials valid?
   |  no -> job.needs_owner / job.failed with reason (attention + notify)
   v  yes
 one txn: Run + Mandate (read-only network to source hosts; no posting)
          + outbox(run.start)
   |
   v
 Bot turn(s): collect -> curate -> write
   |  code enumerates candidate items; the Bot LLM selects and writes the text
   v
 verify (code): non-empty, every item cites a source, items inside the
                freshness window, length limits
   |
   v
 deliver: in-app message to the job's conversation + notification candidate
   |
   v
 job.delivered (audit row with delivery time)
```

- **Deadline timer:** each run has `dueAt`. Not delivered by `dueAt` -> `job.late` (reason); not delivered by `dueAt + hardDeadline` -> `job.failed` (reason). Never silent.
- **Sleep and downtime:** a LaunchAgent does not run while the Mac sleeps. On wake/start, the scheduler compares wall clock with the last tick, creates the missed triggers once, runs them, and marks them late with reason `asleep` (SJ) or `core_down` (G-4).
- **Human steps:** a source that needs login or a verification code -> `source.auth_expired` / `job.needs_owner(captcha)` -> one attention item naming the step (CS §6 "blocked on phone verification, unnoticed").
- Invariants INV-SCHED-001..003 are owned by C18 (§10.2).

### 2.10 Memory (Slice 4)

Source: R:orca (SOUL.md + MEMORY.md), R:neutree (memory types + MEMORY.md index; propose -> approve -> apply by id with CAS), R "OSS" summary ("inject as notes, not instructions"), V §2.

```
~/Library/Application Support/<bundle-id>/memory/
  bots/<bot-id>/SOUL.md        identity and role (owner-edited)
  bots/<bot-id>/MEMORY.md      index: one line per note
  bots/<bot-id>/notes/*.md     notes with front matter {type, source, createdAt}
  projects/<repo-slug>/MEMORY.md + notes/
```

- Injected as quoted notes in the context, never as system instructions.
- A Bot writes only its own directory via the `memory.add` tool (receipt per write); project memory writes need owner approval (tier 1).
- Retrieval v1: full index + text search. zvec hybrid retrieval only after a benchmark (R:zvec "not yet benchmarked").

### 2.11 Attention and notifications

Source: R:dsh (Attention: one question, routed back), ST §3 (feedback channels), §6.3 (core owns needs-you count), SJ `notify` / `notifyWhen`, OD8.

- **Attention item:** `{id, kind: approval | question | review | merge | unknown_outcome | blocked | credential | source, origin: {taskId, attemptId, generation, requestKey?} | {jobId, runId} | {credentialId}, question, options (code-enumerated), dedupeKey, state: open | answered | superseded}`.
- **Dedupe:** one open item per `dedupeKey` (e.g. `approval:<requestKey>`, `question:<attemptId>:<hash(normalized text)>`) (INV-APPROVAL-001).
- **Route back:** an answer is applied only if the origin is still current (same attempt, same generation, agent request still open on the same connection); otherwise the item becomes `superseded` and nothing is sent (INV-APPROVAL-002).
- **Needs-you count** = open items; one query feeds rail, dock badge and notifications.
- **Notifications:** the core emits a `notification.candidate` effect for every transition whose SJ entry has `notify: true` (and `notifyWhen` holds), dedupe key `(entity, id, state, since)`. **The core** applies the ST §3 suppression rule using the focus and visible subjects the shell reports in `presence` frames (no connected shell = not focused), otherwise posts it. Bodies are redacted.
- **One poster (S5 option d, OD8):** every notification, also while the shell is open, is posted by the notifier helper `apps/notifier` (an `LSUIElement` app inside the bundle, id `<bundle id>.notifier`, named and iconed like the product), exec'd directly by the core: `notifier post --id <dedupeKey> --title … --body …`; a repeated id replaces the delivered notification. One permission row in System Settings. `add()` succeeds silently when permission is denied, so the helper reads the authorization status first and exits with a distinct code when it is denied or not determined; the core records it as `settings.notificationPermission` and the shell shows an in-app banner. The permission prompt is requested from the shell during onboarding (`notifier request`), never from the background (the first prompt blocks until answered). Fallback if nested placement in the bundle fails: (b) the core launches the hidden shell (`open -n -g -j`) to post. C15 builds the helper; C10 owns candidates, suppression and the banner.

### 2.12 Credentials

Source: SEC S1, AG N2, ADR1 §4, S1 §2 (Keychain via `bun:ffi`), S3 §3.4 (self-signed identity keeps item access; ad hoc does not), RT §4, SJ `credential.*`, V §1 (48 pasted credential blocks), RA4.

- Secrets live only in the Keychain. The DB stores `{credentialId, service, account, kind, state}`; state rows, audit rows, outbox payloads, logs, wire messages and notifications carry refs only (INV-CRED-001).
- Development: dedicated keychain file + persistent self-signed identity (ADR1 §4). Tests: `security` is blocked by the isolation preload; the credential port has an in-memory fake (ADR3 §2.4).
- Agents keep their own logins; the core never reads their credential or config directories (AG N1). Agent login state comes only from what the CLI reports.
- **Forward injection (RA4).** A mandate may list credential refs in `scope.secrets[]` (from the owner's repo template, confirmed at dispatch; credential tier 3). At lane start the core reads each value from the Keychain and passes it only in the agent's spawn environment under the name the template gives (e.g. `NPM_TOKEN`). The value is never written to the DB, the journal, logs, the outbox or the worktree; the lane host receives it in memory only. Honest limit: any process in the lane can read an injected value; injection limits **which** secrets a lane gets, and the sandbox network allowlist limits where they can go. The verify sandbox never gets injected values.
- **Redaction:** a secret-pattern filter (gitleaks-style rules) plus **exact-value matching for every injected secret** runs on every inbound owner message, agent message and tool result before it is stored or sent. For agent messages the lane host applies it to the string values of each parsed message **before** writing the journal (it holds the injected values in memory), so the journal is redacted too. An owner message containing a secret is stored redacted and the owner is offered "save to Keychain" (paste detection). This addresses the 48 pasted blocks (V §1).
- `credential.invalid` raises an attention item (SJ); `keychain_denied` shows a banner (ST §3).

### 2.13 Model providers (Slice 2)

Source: V P7, §6 non-goals (no own gateway, no subscription bridging), R:magpie.

- Provider clients for API keys the owner holds (Anthropic, OpenAI-compatible endpoints such as GLM and MiniMax, Gemini). Every model entry has an explicit context length (L).
- Subscriptions (ChatGPT, Google AI Pro, GLM coding plan) are reached only through their official agent CLIs as `agent-session` brains (S1 §1 shows codex, agy and omp running on those logins); the core does not bridge them (V §6).
- magpie: optional provider when `GET http://127.0.0.1:3425/api/hello` answers and the owner enables it (R:magpie).

### 2.14 Transport

Source: ADR1 §4, ST §6.2 (`core.*` owned by the shell), R:herdr (snapshot + invalidation recovery; avoid unauthenticated sockets), OD3, RC1.

| Endpoint | Who | Auth |
|---|---|---|
| Owner socket `<control dir>/run/core.sock` (dir 0700, socket 0600) | Shell Rust host; dev tools run by the owner | Peer UID + peer not sandboxed (verified by S4) + owner token from `<control dir>/run/owner.token` (0600) |
| Lane-host socket `<control dir>/run/lanes.sock` | Lane hosts | Peer UID + per-lane host token passed at spawn |
| `<laneRuntime>/<laneId>/tt.sock` (served by the lane host) | `tt` inside that lane | Socket path = lane capability (§2.6.3) |
| Shell WebView <-> Rust host | Tauri IPC (commands + channel for the change stream) | Tauri's own IPC; no TCP listener |

- **No loopback WebSocket** (change from ADR1 §4, proposed amendment §12.1 Q17): a TCP port is reachable from every lane unless each profile denies it, and the port changes on core restart while lanes keep running. A Unix socket path is denied once, in the profile.
- Socket path length must stay under macOS's 104-byte `sun_path`; checked at startup (~78 bytes for the owner socket on this machine). `<laneRuntime>` is chosen short for the same reason.
- **Wire protocol** (schemas in `packages/protocol`, transport-independent so an IM gateway could use it later): `hello{client, protocolVersion, token}` -> `welcome{coreVersion, protocolVersion}`; `subscribe{topics}` -> `snapshot{asOf, seq, rows}` then `changed{seq, entity, row}`; `command{commandId, name, args}` -> `result{commandId, ok, receipt | error}`.
- **Reconnect = fresh snapshot** of the subscribed topics, then live changes (RA2: no replay from a log). `seq` (the audit sequence) only orders live changes and lets the client drop duplicates.
- **Version handshake:** different protocol major -> typed error and a banner; no partial service.
- The shell owns only `core.connected | reconnecting | disconnected`; on disconnect the UI goes stale (ST §1, §6.2).

### 2.15 IM channels (non-goal)

V §6 lists IM channels as a v1 non-goal and asks that the design not block them. Nothing IM-specific is built (RA1). What keeps the door open: owner commands are protocol messages independent of the shell (§2.14); attention items carry origin and code-enumerated options, not UI state (§2.11); external sends would go through the outbox like every other effect (§2.2). Which tiers an IM channel may answer is decided when IM is scoped.

### 2.16 Protocol package as the single source of state enums

Source: ADR2 G5, ST §6.3, §8, ADR3 §2.1, `packages/protocol/README.md`.

- `packages/protocol/src/states.ts` defines every entity, its states, allowed transitions and reasons `as const`; types are derived from it.
- Core domain reducers import the transition table; a property test asserts reducers emit only listed transitions.
- `status:check` asserts SJ and the protocol table have equal entity/state/transition key sets. SJ keeps visual data (glyph, label, kind, placement); the protocol owns semantics.
- New entities and states needed by this design (§12.3) are added to both in C0.

## 3. Triggers

Everything that starts work enters as a command through §2.2, so every trigger is idempotent by `commandId` or by a natural key.

| # | Trigger | Source | Command | Idempotency key | Gate (code) | Starts | Slice |
|---|---|---|---|---|---|---|---|
| T1 | Owner message | Shell | `conversation.post` | client `commandId` | conversation exists; redaction | Router -> Bot turn(s) | 2 |
| T2 | `@mention` in a group | Owner or Bot message | part of `conversation.post` / Bot output | message id + mention index | mention resolves; handoff and round limits | Turn of the mentioned Bot | 4 |
| T3 | Owner UI action (dispatch, retry, cancel, accept, mark result, open lane) | Shell | `task.dispatch`, `task.retry`, `task.cancel`, `task.accept`, `task.resolveUnknown` | `commandId` | state machine allows it; dispatch gate (§2.8.2) | Attempt, finalize, etc. | 1 |
| T4 | Bot tool call requesting work | Bot turn | `task.request` / `job.request` | turn id + call index | mandate template; `explicit` vs `inferred` intent (DP-02) | Task/Run, or an owner confirmation card | 2 |
| T5 | Schedule time | Scheduler (injected Clock) | `job.trigger` | `(jobId, scheduledFor)` | job gate (§2.9) | Run | 2 |
| T6 | Agent message | Lane host journal | `agent.event` | `(laneId, journalOffset)` | generation fence | State transition, approval, completion check | 1 |
| T7 | `tt` CLI call | Agent process via `tt.sock` | `tt.report` / `tt.ask` / `tt.artifact` / `tt.review.submit` / `tt.memory.add` | `(laneId, generation, clientCallId)` | lane capability, generation | Attention item, artifact, completion check | 1 |
| T8 | Approval or question answer | Shell | `attention.answer` | `commandId` + attention id | origin still current | `approval.respond` effect | 1 |
| T9 | Effect result | Outbox worker | `effect.completed` / `effect.failed` | `(outboxId, claimEpoch)` | epoch current | Next transition | 1 |
| T10 | Timer (approval expiry, quiescence sample, delivery due) | Scheduler | `timer.fired` | `(timerId)` | timer still armed | `expired`, completion check, `late` | 1 |
| T11 | Restart recovery | Core start | `recovery.run` | boot id | — | Lane host reconnect + journal catch-up, lease expiry, unknown outcomes, missed triggers (§8.2) | 1 |
| T12 | Wake from sleep | Clock gap detector | `clock.resumed` | wake id | — | Missed triggers, late marks | 1 |
| T13 | PR state change | PR-state query (timer, owner refresh) | `pr.observed` | `(taskId, prNumber, state, mergeSha?)` | task in `awaiting_merge` | Cleanup -> `done`, or `failed(pr_closed)` | 1 |

## 4. Tools and permission model

### 4.1 Tools for Bots (Slice 2+)

| Tool | What | Default risk | Notes |
|---|---|---|---|
| `web.search`, `web.fetch` | Read-only HTTP GET | none (in scope) | Content is data; never instructions (SEC S4) |
| `files.read` | Read under allowlisted roots | none in scope; `scope` outside | Never other apps' or agents' dirs (SEC S2) |
| `openspec.read` | List/show changes and specs in a repo | none | |
| `memory.read` / `memory.add` | File memory (§2.10) | own dir: none; project: tier 1 | Slice 4 |
| `conversation.post` | Post into the current conversation | none | |
| `bot.delegate` | Delegate to a Bot (depth 1, ≤4) | none | Budget per delegation |
| `task.request` | Ask for a dispatch / review / proposal task | inferred intent -> owner confirm | Mandate from template |
| `job.request` | Create or change a schedule | owner confirm | |
| `secret.use` | Use a credential ref for a provider call | credential (tier 3) unless pre-bound by the owner in the job/Bot config | Value never returned to the Bot |

No Bot tool sends anything outside the app in v1 (SEC S4, S5). Agent-session brains use their own tools; their requests go through the same pipeline (§2.7).

### 4.2 Tools for coding agents: `tt` write-back CLI

Source: R:multica (CLI + task token), R:raft ("CLI as the agent's only voice"), R:orca, V §8 ("agents report through an injected CLI; terminal output is not delivery").

- Same binary as the core (`tt` subcommand); a shim directory with a `tt` link is prepended to the agent's PATH and is readable inside the lane sandbox.
- Talks only to its lane's `tt.sock` (`TT_SOCKET`); generation-fenced (`TT_GENERATION`).

| Command | Effect | Capability |
|---|---|---|
| `tt report progress\|blocked\|ready --summary <text>` | Progress line; `blocked` -> `task.blocked`; `ready` -> completion check after quiescence (§2.6.4), never `done` | all lanes |
| `tt ask "<question>" [--option <a> ...]` | Attention item (question) routed back to this lane; the answer is returned on stdout (blocking, with timeout) | all lanes |
| `tt artifact add <path> [--kind]` | Attach a file from the worktree to the evidence bundle | all lanes |
| `tt review submit --json <file>` | Structured findings for U4 (schema in protocol) | review lanes only (Slice 3) |
| `tt memory add` | Note for the Bot's memory | Bot sessions only (Slice 4) |

`tt` cannot read other tasks, cannot change the mandate, cannot mark anything done, and cannot reach the owner channel (INV-SEC-001).

### 4.3 Permission model summary

```
 explicit scope (Mandate: template + grants)          <- owner only
   -> deterministic rules (classifier, S5 hard list,  <- code
      exact-match grants, interpreter digest binding)
   -> owner (attention)                               <- everything code cannot decide
 backstop: lane sandbox (files, network via the lane   <- OS
           proxy, control dir, Codex home and trust config)
```

Every allow, deny and escalation leaves an audit row naming the decider (rule id or owner) (INV-APPROVAL-004, owned by C13).

## 5. Decision points

| ID | Decision | Decider | Inputs | Output | Uncertainty goes to |
|---|---|---|---|---|---|
| DP-01 | Who receives a message (Slice 4) | Code (router) | Conversation kind, explicit `@`, default Bot, handoff/round counters | Bot turn(s) | Default Bot + inline notice; never dropped |
| DP-02 | Does an owner message ask for work? (Slice 2) | Bot LLM proposes a tool call; code labels intent `explicit` (owner named the change/action or used a UI control) or `inferred` | Owner message, tool call args | Task/Run or confirmation card | Inferred -> owner confirmation card |
| DP-03 | Scope of the work | Code from owner template | Template (repo x kind), adapter coverage | Mandate | Template missing -> owner sets it once |
| DP-04 | Is a change dispatchable? | Code (dispatch gate) | `openspec validate --strict`, instance ready, no active lane for the change, clean base | queued -> running, or refusal | Owner: fix, or downgrade to `free` |
| DP-05 | Which agent runs the lane | Owner choice or per-repo default | Instance list, states | Instance | No ready instance -> owner |
| DP-06 | Allow an agent action / Bot tool call | Code, then owner (§2.7) | Normalized action (argv, cwd, digest), mandate, grants | allow / deny / ask | Owner |
| DP-07 | Answer an agent's question | Owner (v1) | Question, lane context | Answer to the lane | — (§12 Q7) |
| DP-08 | Is the attempt finished? | Code: trigger + quiescence (§2.6.4) | Turn state, open items, worktree digest | Candidate + verification | Not quiescent at the bound -> stays `running` with a trace line |
| DP-09 | Did it pass? | Code (verifier) | Base task commands, default checks, tamper checks, on the candidate in the verify sandbox | pass / code-fail / infra-fail / unclear | Tamper flags and "needs owner review" tasks -> owner review; unclear -> `outcome_unknown` |
| DP-10 | Fix again or stop? | Code | Failure class, rounds used vs. min(budget, 2) | Fix turn or `failed` | `failed` -> owner |
| DP-11 | Accept | Owner (S5) | Evidence bundle, checklist | Finalize (archive, push, PR) | — |
| DP-12 | What happened to an unknown outcome? | Owner; or a read-only probe with a confirmed fact | Transcript, worktree diff, probe | done / failed / re-dispatch | Owner |
| DP-13 | (removed: circuit breaker, RA1) | | | | |
| DP-14 | Run a scheduled job now? (Slice 2) | Code (job gate) | Trigger key, job state, sources, credentials | Run or needs-owner | Owner |
| DP-15 | Which items go into a digest (Slice 2) | Code enumerates candidates; the Bot LLM selects and writes text | Candidates, job criteria | Digest | Verification failure -> `job.failed` with reason |
| DP-16 | Is a delivery late / failed? (Slice 2) | Code timers | `dueAt`, hard deadline | `job.late` / `job.failed` | Owner notified |
| DP-17 | Is an approval still answerable? | Code | Request open on the same connection? attempt current? `serverRequest/resolved` seen? timeout | `expired` / `superseded` | Owner sees the audit row |
| DP-18 | Notify? | Core rule (SJ `notify`) + shell visibility | Transition, window focus, item visibility | Notification or none | — |
| DP-19 | Does text contain a secret? | Code (pattern rules + exact injected values) | Inbound text, agent messages, diffs | Redact; offer Keychain | False positive -> owner can reveal locally |
| DP-20 | Close a moderated discussion (Slice 4) | Host Bot LLM within code round limit | Transcript | Closing summary + enumerated next actions | Round limit forces closing |
| DP-21 | Where do reviewers disagree? (Slice 3) | Code pairs findings by anchor; LLM judges "same issue?" per pair and writes the summary from the matrix | Findings JSON | Agreement matrix + summary | Unpaired findings shown as unique, never merged silently |
| DP-22 | Use an untested agent CLI version? | Owner | Detected version vs. pinned set | Instance `ready` or `untested` | Owner opt-in |
| DP-23 | Has the target moved since verification? | Code at finalize | `targetSha` in evidence vs. fetched target | Push, or merge + re-verify, or `blocked(merge_conflict)` | Conflict -> fix turn or owner |
| DP-24 | Is the archive complete? | Code probe (§2.8.4) | Archive dir content, source dir removal, commit content, clean tree | Continue, or `outcome_unknown(archive_unconfirmed)` without cleanup | Owner |
| DP-25 | Does a grant cover this interpreter action? | Code | argv, cwd, content digest vs. grant | allow, or owner | Owner |

## 6. Escalation paths

Every escalation is an attention item and/or a state that SJ already defines (or a gap in §12.3). Notification rules follow ST §3: macOS notification only when the window is not focused or the item is not visible, one per event, no secrets.

| Situation | Entity.state (SJ) | Attention kind | Notify | Owner actions | Routed back to |
|---|---|---|---|---|---|
| Agent asks permission outside the auto-allow path | `approval.pending`, `task.waiting_approval` | approval | yes | Allow once / Allow for task (tier ≤2) / Deny + note | The asking `requestKey`; if no longer current -> `approval.superseded` |
| Agent cleared its request before we answered (Codex `serverRequest/resolved`) | `approval.superseded(cleared)` (G-10) | — (item closes) | no | — | — |
| Agent asks a question (`tt ask` or `item/tool/requestUserInput`) | `task.blocked(owner_input)` | question | yes | Answer (free text or enumerated option) | Same lane, same generation |
| Answer sent, no acknowledgement and agent disconnected | `approval.sending` -> `approval.delivery_failed(agent_disconnected)` | — | yes | Open the lane / re-dispatch | Task goes `outcome_unknown` or `failed` |
| Lane host or agent lost while a `once` effect was in flight | `task.outcome_unknown(lane_host_lost)` (G-9) | unknown_outcome | yes | 查看记录 · 标记结果 · 重新派发 | New generation on re-dispatch; never automatic (P5) |
| Agent exited while only blocked on a pending approval | `task.failed(agent_exit)` | — | yes | 重试 (new generation; resume if supported) | — |
| Agent failed to start | `task.failed(agent_start)` (G-11) | — | yes | 重试 / switch instance | — |
| Lane blocked on a dependency | `task.blocked(dependency)` | — | no (owner cannot unblock) | — | Resumes when the dependency task is done |
| Verification failed, no fix rounds left | `task.failed(tests)` | — | yes | 重试 / open lane / discard | — |
| Owner-approved external check with unclear result | `task.outcome_unknown(verify_unclear)` (G-9) | unknown_outcome | yes | Inspect; mark result | — |
| Verification passed | `task.awaiting_review` | review | yes | 验收 / send back with note (-> `running`) / discard | Same lane for send-back |
| Tamper flag or "needs owner review" tasks | `task.awaiting_review` with flags | review | yes | Inspect diff and checklist; accept or send back | Same lane |
| Target moved and merge conflicts | `task.blocked(merge_conflict)` (G-2) | review | yes | Fix turn (rebase) / resolve in the lane | Same lane |
| Archive could not be confirmed | `task.outcome_unknown(archive_unconfirmed)` (G-9) | unknown_outcome | yes | Inspect the lane; mark result | No cleanup until resolved |
| PR open, waiting for the owner's merge | `task.awaiting_merge` (G-8) | merge | yes (once, when CI is green) | Merge on GitHub (link) | Merge detected -> cleanup -> `done` |
| PR closed without merge | `task.failed(pr_closed)` (G-11) | — | yes | 重试 / discard | Worktree kept |
| Untested agent CLI version | `agent.untested` (G-5) | — | no (shown at dispatch) | Opt in / pin | — |
| Model quota or provider down (Slice 2) | `bot.model_unavailable(quota\|provider)` | — | no; banner (SJ `B`) | Switch model / wait | Bot turns resume |
| Scheduled run late (Slice 2) | `job.late(asleep)` / `job.late(core_down)` (G-4) | — | yes | — (informational) | Run continues |
| Scheduled run failed (Slice 2) | `job.failed(source)` | — | yes | Retry run / edit job | — |
| Run blocked on a human step (Slice 2) | `job.needs_owner(captcha)`, `source.auth_expired` | source | yes | Do the step (link opens the right place) | Same run |
| Credential invalid | `credential.invalid` | credential | yes | Re-enter (into Keychain) | Dependent lanes/jobs re-checked |
| Keychain denied | `credential.keychain_denied` | — | banner | Open Keychain Access / allow | — |
| Core disconnected | `core.disconnected` (shell-owned) | — | banner + 启动 | Start core (`launchctl kickstart`) | UI stale; lanes keep running |
| Shell closed while something needs the owner | any `notify: true` state | as above | notifier helper (C15, S5 option d) | — | — |

## 7. Key flows per use case

Notation: `-->` message/command, `==>` committed transition (`entity: from -> to`), `[txn]` one store transaction.

### 7.1 U1 — Dispatch an OpenSpec change; supervise, verify, accept, merge, clean up (Slice 1)

```
Owner   Shell       Core                       LaneHost L     codex (in sandbox L)
  | dispatch change X to codex |                     |              |
  |------>|--task.dispatch---->|                     |              |
  |       |                    | gate: validate, instance ready,    |
  |       |                    | no active lane, clean base         |
  |       |                    |--[txn: task + attempt g1 + mandate |
  |       |                    |   + outbox(worktree.create)]       |
  |       |                    |  ==> task: (new) -> queued         |
  |       |                    | worktree.create (probeable)        |
  |       |                    | write sandbox profile L            |
  |       |                    |--spawn lane-host L (detached)----->|
  |       |                    |--[txn: outbox(agent.start, once,   |
  |       |                    |   serialKey=att1)]                 |
  |       |                    |  ==> task: queued -> running       |
  |       |                    |--start(thread/start cwd=worktree,  |
  |       |                    |   approvalPolicy, sandboxPolicy)-->|--sandbox-exec->|
  |       |<--changes (seq)----|<--journal: item/*, deltas ---------|<--------------|
  | (no polling: lane row shows running + elapsed)                  |              |
  |       |                    |<--request.opened (exec, in scope)--|<--------------|
  |       |                    |  authz: ALLOW (audit row, rule id) |              |
  |       |                    |--[txn: outbox(approval.respond)]   |              |
  |       |                    |--respond(requestId, accept)------->|------------->|
  |       |                    |<--serverRequest/resolved, item/completed ---------|
  |       |                    |<--turn/completed ------------------|<--------------|
  |       |                    | quiescence: no open items, digest  |              |
  |       |                    | stable over 2 samples              |              |
  |       |                    | candidate = (candidateSha, headSha,|              |
  |       |                    |   dirtyDigest, targetSha)          |              |
  |       |                    |  ==> task: running -> verifying    |              |
  |       |                    | verify sandbox: checkout candidate,|              |
  |       |                    | prepare, base task commands,       |              |
  |       |                    | default checks, tamper checks      |              |
  |       |                    |  fail(tests), fix rounds 0/2 used: |              |
  |       |                    |--fix turn (once) with evidence---->|------------->|
  |       |                    |  ==> task: verifying -> running    |              |
  |       |                    |  ==> step: failed -> fixed         |              |
  |       |                    |  ... turn/completed, quiescence, new candidate    |
  |       |                    |  ==> task: running -> verifying -> awaiting_review
  |<-notif|<--attention(review)|                                    |              |
  | accept|                    |                                    |              |
  |------>|--task.accept------>| lock(git common dir)               |              |
  |       |                    | candidate unchanged? archive +     |              |
  |       |                    | commit + content probe; target     |              |
  |       |                    | moved? -> merge + re-verify;       |              |
  |       |                    | push (probe); gh pr create (probe) |              |
  |       |                    |  ==> task: awaiting_review -> finalizing -> awaiting_merge
  |<-notif|<--attention(merge, CI green)                            |              |
  | merges the PR on GitHub (owner; CI is the gate)                 |              |
  |       |                    |<--pr.observed(merged, mergeSha)    |              |
  |       |                    | lock; remove worktree; branch -d;  |              |
  |       |                    | stop lane host L                   |              |
  |       |                    |  ==> task: awaiting_merge -> finalizing -> done   |
```

### 7.2 U2 — Relay a mid-task decision (Slice 1, Codex protocol)

```
codex        LaneHost   Core (adapter/authz/attention)   Store     Shell    Owner
  |--item/started {id: item_9, commandExecution,          |          |        |
  |   command: "git push origin change/X"}-->|---------->| record item_9      |
  |--requestApproval (JSON-RPC id 41,        |           |          |        |
  |   itemId item_9, threadId t1, turnId u3) |---------->| requestKey =       |
  |                                          |           | (L, conn 1, 41)    |
  |           |           | classify: external (git_push) -> OWNER (S5)      |
  |           |           |--[txn: agent_request row, approval pending,      |
  |           |           |   attention(dedupe approval:L/1/41),             |
  |           |           |   outbox(notification)]------------------------->|
  |           |           |  ==> approval: (new) -> pending                  |
  |           |           |  ==> task: running -> waiting_approval           |
  |           |           |------------------------- change ------->|        |
  |           |           |                                   card  |------->|
  |           |           |<--attention.answer(deny, note)----------|<-------|
  |           |           | origin current? (att1, g1, L/1/41 open) yes      |
  |           |           |--[txn: approval sending, outbox(approval.respond,|
  |           |           |   once, serialKey att1, preconditions)]          |
  |           |           |  ==> approval: pending -> sending                |
  |           |           | send gate re-check in the in_flight txn: ok      |
  |<--{id: 41, result: {decision: decline}}--|                               |
  |--serverRequest/resolved {t1, 41}-------->|---------> ack                 |
  |           |           |  ==> approval: sending -> denied                 |
  |--item/completed {item_9, status: declined}------> trace line             |
  |           |           |  ==> task: waiting_approval -> running           |

 Variants:
  - same request seen twice (journal replay)    -> same requestKey, no 2nd item
  - resolved arrives before we answered         -> approval: pending -> superseded(cleared);
                                                   queued answer superseded by the send gate
  - attempt ended before the answer             -> approval: pending -> superseded(task_ended); nothing sent
  - owner cancels while the answer is queued    -> cancel supersedes it (same serialKey); turn/interrupt
  - our timer expires                           -> approval: pending -> expired(timeout)
  - lane host gone while sending                -> approval: sending -> delivery_failed;
                                                   task -> outcome_unknown(lane_host_lost)
  - core restarts while pending                 -> lane keeps waiting; core reconnects, reads the
                                                   journal, the card is still the same item
  - tier 3 (irreversible/credential)            -> card shows no "Allow for task"
  - networkApprovalContext present              -> action network{host, protocol, port}
```

### 7.3 U3 — Multi-Bot discussion converging into an OpenSpec change (Slice 4)

```
Owner   Shell   Router        Host Bot   Bots(A,B)   Core(dispatch/verify)   agent
  | topic, moderated, group G  |            |            |                     |
  |------>|---->| route: no @ -> host       |            |                     |
  |       |     |--opening---->|            |            |                     |
  |       |     |  round 1: A then B, each sees the full transcript          |
  |       |     |----------------------------->|         |                     |
  |       |     |  (<= 3 rounds, code limit; host may close early)           |
  |       |     |<--closing summary + enumerated actions:                    |
  |       |     |   [draft change] [continue] [stop]                        |
  |<------|<----|  ==> conversation: streaming -> idle                       |
  | draft |     |                                                           |
  |------>|-----+--task.dispatch(kind=propose, explicit intent)------------->|
  |       |     |            discussion export -> worktree/.talktalk/source.md
  |       |     |  ==> task: queued -> running                               |
  |       |     |            agent writes openspec/changes/<id>/* ---------->|
  |       |     |  ==> task: running -> verifying                            |
  |       |     |  verify: openspec validate <id> --strict; proposal cites   |
  |       |     |  vision sections (AG R4); source link to conversation +    |
  |       |     |  message range present                                     |
  |       |     |  ==> task: verifying -> awaiting_review                    |
  |<------| review: proposal diff with per-requirement links to turns       |
  | accept|  ==> finalize via the U1 path (push + PR, owner merges)         |
```

Traceability: each requirement in the proposal carries a footnote `talktalk://conversation/<id>#<messageId>`; the core stores the mapping in a state table, so the link survives edits.

### 7.4 U4 — Second opinions from multiple models (Slice 3)

```
Owner   Shell   Core (review task)        Reviewer 1      Reviewer 2      Reviewer 3
  | "get second opinions on doc D from codex, agy, GLM"                      |
  |------>|---->| parent task(kind=review) + 3 child tasks, read-only mandates
  |       |     | each child gets: D + question, nothing from other reviewers  |
  |       |     | agent reviewers run in read-only lane sandboxes             |
  |       |     |--start------------->|--start------->|--start------->|      |
  |       |     |  ==> task(child i): queued -> running                       |
  |       |     |<--tt review submit {findings[], verdict} (schema-checked)    |
  |       |     |  ==> task(child i): running -> verifying -> done            |
  |       |     |  reviewer 3 times out at deadline:                          |
  |       |     |  ==> task(child 3): running -> failed(timeout)              |
  |       |     | code: pair findings by anchor (file/section); "same issue?" |
  |       |     | judged per pair by an LLM; build matrix:                    |
  |       |     | agree / disagree / unique / missing reviewer                |
  |       |     | LLM writes the prose summary from the matrix only           |
  |<------|<----| summary message: disagreements first; "GLM missing" visible  |
  |       |     |  ==> parent task: running -> done (partial flagged)         |
```

Independence is structural: child sessions are separate processes in separate sandboxes with separate inputs; no child can read another child's output (INV-REVIEW-001, owned by C22).

### 7.5 U5 — Scheduled information flow (Slice 2)

```
Clock    Scheduler   Core(intake)            Bot/brain    Source      Shell   Owner
  |--tick Mon 09:00-->|                          |           |           |       |
  |                   |--job.trigger(job J, 09:00)            |           |       |
  |                   |  gate: enabled, not triggered, source ready, cred valid  |
  |                   |--[txn: run R + mandate + outbox(run.start)]           |  |
  |                   |  ==> job: scheduled -> running                         |  |
  |                   |                   |--collect-->|--GET--->|            |  |
  |                   |                   |<--items----|<--------|            |  |
  |                   |   code enumerates candidates; LLM selects and writes   |  |
  |                   |   verify: sources cited, freshness window, non-empty   |  |
  |                   |--deliver (in-app message + notification candidate)---->|  |
  |                   |  ==> job: running -> delivered      (row: delivered 09:04)|->|
  |                   |  ==> job: delivered -> scheduled (next run)            |  |

 Failure variants (never silent):
  - Mac asleep at 09:00, wakes 11:20     -> trigger once at wake; job.late(asleep)
  - source asks for a verification code  -> source.auth_expired / job.needs_owner(captcha)
                                            -> one attention item naming the step
  - not delivered by dueAt               -> job.late; by hard deadline -> job.failed(source)
  - credential invalid                   -> credential.invalid + attention; gate fails next time
```

## 8. Failure model and recovery

### 8.1 Crash at each step of a command and its effect

| Crash point | What is durable | On restart | Owner sees |
|---|---|---|---|
| Before `COMMIT` of the command | Nothing | Client resends the same `commandId`; processed once | Nothing (or brief reconnect) |
| After `COMMIT`, before publish | State rows, audit, outbox | Clients reconnect and get a fresh snapshot (§2.14) | Nothing |
| After `COMMIT`, outbox row `pending` | Row | Worker claims it (new epoch) | Nothing |
| Row `claimed`, lease expired, not `in_flight` | Row | Back to `pending`; a late result from the old claim is rejected by epoch | Nothing |
| Row `in_flight`, class `idempotent` | Row | Re-run with the same dedupe key | Nothing |
| Row `in_flight`, class `probeable` | Row | Run probe: confirmed -> `done`; else -> `unknown` | Only if unknown |
| Row `in_flight`, class `once` | Row | `unknown` -> domain: `task.outcome_unknown(lane_host_lost)` if the lane is gone, `approval.delivery_failed`, or delivery `job.failed`/attention | Unknown item with evidence; owner decides |
| Effect done, result command not committed | External side effect happened | Same as `in_flight` row for its class | As above |
| Core crash while lanes run | Lane hosts and agents keep running; journals keep growing | Reconnect lane hosts; process journals from the last acked offset (§8.2) | Nothing, or cards that appeared meanwhile |
| During verification | Verify dir partially written | Discard the verify dir; re-run from scratch on the same candidate (checks are side-effect-free); an owner-approved external check in flight -> `outcome_unknown(verify_unclear)` | `verifying` continues |
| During finalize (archive / push / PR / cleanup) | Per-step rows, lock lease | Lock lease expires; each step is `probeable`; resume at the first unconfirmed step; inconclusive archive probe -> `unknown`, no cleanup | `finalizing` continues, or an unknown item |

### 8.2 Restart recovery (`recovery.run`, T11)

```
open DB -> integrity_check -> migrate (forward only, tested from every released schema)
  -> expire outbox leases and finalize locks (table in s8.1)
  -> for each lane in the DB:
       lane host alive (its socket answers with the expected lane id)?
         yes -> reconnect; read journal from last acked offset; apply each
                message once (key: laneId + offset); resume normally
         no  -> the agent session is gone:
                running, approval sending, or any item not completed
                                                  -> outcome_unknown(lane_host_lost)
                waiting_approval, everything else completed
                                                  -> approval superseded(task_ended);
                                                     task failed(agent_exit)
  -> attempts in verifying -> re-run verification on the bound candidate
  -> scheduler: create missed triggers once per (jobId, scheduledFor); mark late
  -> re-arm timers from persisted deadlines (approval expiry, quiescence, dueAt)
  -> clients reconnect and receive fresh snapshots
```

Probe rule (§12 Q8): a probe may resolve `unknown -> done` only with a confirmed fact; "not done" never re-arms a `once` effect automatically.

### 8.3 Idempotency summary

| Layer | Key |
|---|---|
| Commands | `commandId` -> receipts table |
| Agent messages | `(laneId, journalOffset)`; agent requests by `requestKey = (laneId, connEpoch, requestId)` |
| `tt` calls | `(laneId, generation, clientCallId)` |
| Completion triggers | `(attemptId, generation, turnId)`; verification by `candidateSha` |
| Effect results | `(outboxId, claimEpoch)` |
| Schedule triggers | `(jobId, scheduledFor)` |
| Attention items | `dedupeKey` |
| Notifications | `(entity, id, state, since)` |
| PR observations | `(taskId, prNumber, state, mergeSha?)` |
| Outbox effects | `dedupeKey`; external idempotency key where the target supports one |

### 8.4 Agent CLI upgrades and protocol drift

| Risk | Mitigation | Source |
|---|---|---|
| CLI auto-updates to an untested version | Driver reads `--version` at instance start; not in pinned set -> `untested`; owner opt-in | S1 §1, ADR3 §2.4 |
| Codex app-server schema changes (experimental) | Generated types from the pinned schema; CI diff; replay transcripts re-recorded on bump; replay fixtures assert the documented approval order (`item/started` -> request -> `serverRequest/resolved` -> `item/completed`) | S1 §5, ADR3 §2.4, CX |
| Codex changes what `serverRequest/resolved` means | Contract test with the real CLI (`TT_REAL_AGENTS=1`): answered request, request cleared by `turn/interrupt` | CX |
| `-c` override keys for hooks / MCP change | Session start asserts `hooks/list` is empty and every thread MCP entry in `mcpServerStatus/list` has no tools and `serverInfo == null` (the list cannot be emptied: `-c` disables servers, it does not remove them); any `hook/started` notification in a lane -> `session.error` | CX, OD7, S4 |
| Unknown request method from an agent | Deny/error reply within bounded time; `session.error`; lane continues or fails visibly | INV-ADAPTER-001 |
| Permission request before its `tool_call` (omp, Slice 3) | Adapter buffers by tool call id; approval card shows what is known | S1 §4 |
| Model list instability (agy, omp, Slice 3) | Model chosen from `configOptions`, not the unstable list; mismatch -> instance warning | S1 §4 |
| ACP SDK breaking change (Slice 3) | Pinned SDK; contract suite (`TT_REAL_AGENTS=1`) per bump | ADR1 §2, ADR3 §2.4 |

### 8.5 Dropped streams and other faults

| Fault | Behaviour |
|---|---|
| Agent stdout EOF / process exit mid-turn | Lane host journals `process.exited`; same rule as §8.2 (unknown if a `once` effect was in flight) |
| Codex app-server process dies | Thread is resumable in a new process (S1); the in-flight turn is still unknown; re-dispatch may resume the thread |
| Lane host dies | Agent stdio closes; agent exits; §8.2 "lane host not alive" rules |
| Shell disconnects from the owner socket | Shell -> `core.reconnecting` (banner after 1 s, SJ) -> fresh snapshot on reconnect |
| Core not running | Shell -> `core.disconnected` banner with 启动 (`launchctl kickstart`); data stale; lanes keep running |
| `SQLITE_BUSY` | Store retries internally with backoff; exactly one commit |
| Disk full | Commit fails; command rejected with a typed error; core enters read-only mode with a banner; lane hosts stop forwarding until the journal can be written |
| Clock jump / sleep | Monotonic clock for timers; wall clock only for schedules; gap -> `clock.resumed` (T12) |
| Worktree deleted or dirtied outside talktalk | Quiescence and finalize re-checks detect it -> re-verify or a review item; never auto-repair |
| Git lock file present | Final operations hold the per-common-dir lock, so talktalk does not race itself; a foreign lock -> infra error; retried only if `idempotent` |
| Sandbox denial inside a lane | Ordinary tool failure seen by the agent; counted in the evidence (denied paths/hosts) so the owner can widen the template |
| Provider timeout during a Bot turn (Slice 2) | `conversation.failed(provider)`; manual 重试 (SJ) |

## 9. Security boundaries

| Rule | Boundary in this design | Enforced by |
|---|---|---|
| SEC S1 / AG N2 — credentials only in the Keychain; never in chat, commits, logs | `secrets/` is the only Keychain caller; refs everywhere else; redaction (patterns + exact injected values) on all inbound/outbound text and the journal; forward injection only via spawn env; secret scan of the diff | INV-CRED-001; gitleaks in CI (ADR3 §2.3) |
| SEC S1 — each agent CLI owns its login; never read their credential files | Drivers ask the CLI for status; no file reads by talktalk code; the lane profile lets only the agent itself use its home | Lint `no-foreign-data-paths`; isolation preload write guards (ADR3 §2.4) |
| SEC S2 / AG N1 — only this app's data, configured repos, worktree root | Core data in the control directory; repos and worktree root are explicit settings; lanes confined by their profile; Codex lanes do not load the owner's hooks or MCP servers (OD7) | Lane profile; INV-SEC-001; fs guard tests |
| SEC S3 — no running downloaded scripts | Core never downloads code; dependency installs by agents run inside the lane sandbox with registry-only network; verification `prepare` runs in the verify sandbox without credentials | Lane and verify profiles; mandate classifier |
| SEC S4 — no posting externally without the owner | Bot web tools are GET only; push and PR creation happen only after owner acceptance; merge is the owner's | INV-AUTHZ-001 |
| SEC S5 — irreversible, externally visible, credentials, trust configuration always need the owner | Hard list in the classifier; tier 3 has no "Allow for task"; writes to `AGENTS.md`, `CLAUDE.md`, `.claude/`, `.codex/`, `.agents/`, `.omp/`, `lefthook.yml`, `.github/workflows/` are `trust_config`; `acceptForSession` / exec-policy amendments never sent to Codex | INV-AUTHZ-001 |
| Owner impersonation by a lane (RC1) | Owner channel = Unix socket in the control dir; lanes cannot read or connect to it; sandboxed peers rejected; no TCP listener | INV-SEC-001 |
| Verification side effects (RC2) | Clean checkout of the candidate in the verify sandbox; external checks never automatic; unclear -> unknown | INV-VERIFY-001 |
| Prompt injection | Intent only from owner-authored messages and UI actions; web/agent content is data; mandates cannot be widened by model output; interpreter actions bind argv + content digest (RC8); OS limits as backstop | INV-AUTHZ-002, INV-AUTHZ-003 |
| Agent environment | Explicit env per child; only mandate-listed secrets; proxy/PATH from settings | INV-ADAPTER-003 (C8) |

## 10. Invariants (seed for `packages/protocol/invariants.json`)

Format follows ADR3 §2.4 (`INV-<AREA>-NNN`). "Layer" is the cheapest test layer expected (unit / property / integration with fake agents / contract / e2e). §10.1 holds the core invariants Slice 1 must prove: dispatch, outbox, approvals, isolation, verification (RA3). Every other invariant is registered by the change that owns it (§10.2); IDs are stable across both lists.

### 10.1 Core invariants (Slice 1)

| ID | Statement | Layer | Owner change |
|---|---|---|---|
| INV-STORE-001 | State rows, audit rows, receipt and outbox rows of one command commit together or not at all (fault injected at every statement); a duplicate `commandId` returns the original result. | integration | C1 |
| INV-OUTBOX-002 | A `once` effect whose `in_flight` mark committed without a result is never re-executed automatically; it resolves to unknown, and unknown is resolved only by an owner command or a probe returning a confirmed fact, never by a resend. | integration | C1 |
| INV-OUTBOX-003 | At most one worker holds a claim on an outbox row (CAS); a result reported with a stale claim epoch is rejected and audited. | property | C1 |
| INV-OUTBOX-004 | An effect is sent only if, in the transaction that marks it `in_flight`, the attempt control version, attempt generation, mandate version and (for approval and question answers) the request state equal its recorded preconditions; otherwise it is `superseded` and nothing is sent. | property | C1 |
| INV-DISPATCH-001 | `task.done` is reachable only through a core-produced passing evidence bundle bound to the current candidate, an owner acceptance and a confirmed merge; no agent message can set it. | property | C11 |
| INV-DISPATCH-002 | Adapter events and `tt` calls with a stale generation, mismatched attempt id or wrong lane are rejected and audited, never applied. | unit | C11 |
| INV-DISPATCH-003 | Effects sent to one attempt's agent run one at a time; after a committed cancel no later-queued send for that attempt reaches the agent (interleavings of answer, cancel, request cleared, agent exit, core restart, lane host restart explored with the deterministic scheduler). | property | C11 |
| INV-DISPATCH-005 | Verification starts only after quiescence; evidence is bound to `(candidateSha, headSha, dirtyDigest, targetSha)`; repeated completion signals for the same candidate are no-ops; any change to `headSha` or `dirtyDigest` before a final action forces re-verification. | integration | C11 |
| INV-DISPATCH-006 | Automatic fix turns per attempt never exceed min(`mandate.budget.maxFixRounds`, 2). | unit | C11 |
| INV-DISPATCH-007 | Restarting the core terminates no lane host or agent process; agent messages produced while the core was down are applied after restart exactly once. | integration | C7 |
| INV-APPROVAL-001 | One agent request (`requestKey`) produces at most one owner-facing item, including after journal replay. | integration | C13 |
| INV-APPROVAL-002 | An answer is delivered only to the current `(lane, connEpoch, requestId)` of the current attempt; if the request was resolved by the agent first, or the attempt is no longer current, the approval becomes `superseded` and nothing is sent. | integration | C13 |
| INV-AUTHZ-001 | Actions classified irreversible, credential, external-visible, trust-config or sandbox-widening always go to the owner; no rule or grant allows them, and tier 3 never offers or accepts "Allow for task". | property | C9 |
| INV-AUTHZ-002 | Interpreter and script actions are never auto-approved by prefix; a grant matches only identical argv, cwd and content digest. | property | C9 |
| INV-AUTHZ-003 | A task or run and its mandate are created in the same transaction; no effect runs for a subject without a mandate; only owner decisions widen a mandate. | integration | C9 |
| INV-SEC-001 | A process inside a lane sandbox cannot read the control directory (DB, owner token, journals), cannot connect to the owner or lane-host socket or another lane's `tt.sock`, and cannot get an owner command executed through its own `tt.sock`; the owner socket rejects sandboxed peers. | integration (real `sandbox-exec`) | C7 |
| INV-VERIFY-001 | Verification runs in the verify sandbox on a checkout of the candidate, from base `tasks.md` commands, without credentials and without network beyond the repo allowlist; tasks without a command get the repo's default checks and appear as "needs owner review"; `manual:` and "needs owner review" tasks never auto-pass; an external-effect check with an unclear result yields `outcome_unknown`, never a re-run. | integration | C12 |
| INV-FINAL-001 | Final operations on one git common dir hold one lock; push happens only when the target equals the evidence `targetSha` or after re-verification against the moved target; archive counts as done only when content, source removal and commit are confirmed, otherwise `outcome_unknown` without cleanup; a worktree is removed only after the merge is confirmed or the owner discards the task. | integration | C12 |
| INV-CRED-001 | Secrets never appear in state rows, audit rows, outbox payloads, journals, logs, wire messages or notifications, only credential refs; the single exception is the owner-channel `credential.set` command, which carries the value once to the core and is never persisted, logged or echoed (C0 D11); injected secret values are redacted by exact match. | property | C3 |

### 10.2 Invariants registered by their owning change

| Change | Invariants it registers (statement in short) |
|---|---|
| C0 | INV-PROTOCOL-001 protocol and `status.json` key sets equal; INV-PROTOCOL-002 every projection has `state/since/asOf`, reasons registered; INV-PROTOCOL-003 reducers emit only listed transitions |
| C1 | INV-OUTBOX-001 an effect runs only after its transaction commits; INV-STORE-006 forced `SQLITE_BUSY` commits exactly once; INV-STORE-007 migration from every released schema preserves rows; INV-STORE-005 clients never see rows from a rolled-back transaction |
| C3 | INV-CRED-002 talktalk code never opens other apps' or agents' data dirs; INV-CRED-003 inbound text matching a secret pattern is stored redacted |
| C5 | INV-TRANSPORT-001 owner socket 0600 in a 0700 dir, other-UID and tokenless peers rejected; INV-TRANSPORT-002 a reconnecting client gets a full snapshot whose `seq` covers every change it missed; INV-PROTOCOL-004 protocol major mismatch -> typed error, no partial service |
| C7 | INV-DISPATCH-009 a `tt.sock` works only for its lane and attempt and closes when the attempt is terminal |
| C8 | INV-ADAPTER-001 unknown agent requests get an error/deny reply within the bound; INV-ADAPTER-002 an unpinned CLI version makes the instance `untested`; INV-ADAPTER-003 explicit env, `-c` isolation asserted via `hooks/list` empty and every thread MCP entry without tools and with `serverInfo == null`; INV-ADAPTER-004 `acceptForSession` and exec-policy amendments are never sent |
| C9 | INV-AUTHZ-004 classification error -> owner; INV-AUTHZ-007 non-interpreter grants are exact match except the allowlisted prefix set; INV-AUTHZ-008 action classes an adapter cannot gate are listed as coverage gaps, never shown as gated |
| C10 | INV-ATTN-001 needs-you count = open items from one query; INV-ATTN-002 same dedupe key -> no second open item; INV-NOTIFY-001 one notification per (entity, id, state, since); INV-NOTIFY-002 notification text passes the redaction filter; INV-NOTIFY-003 only `notify: true` states notify |
| C11 | INV-DISPATCH-004 `failed -> queued` only on owner retry, generation + 1; INV-DISPATCH-008 one active attempt per task and one active lane per (repo, change id) |
| C13 | INV-APPROVAL-003 an undeliverable decision becomes `delivery_failed`, resent only by the owner; INV-APPROVAL-004 every allow, deny and escalation has an audit row naming the decider |
| C17 | INV-AUTHZ-006 `explicit` intent only from owner-authored input, `inferred` needs confirmation; INV-SEC-002 Bot `files.read` never covers other apps' or agents' dirs; INV-BOT-001 delegation depth ≤ 1, ≤ 4 per task |
| C18 | INV-SCHED-001 one trigger per (jobId, scheduledFor); INV-SCHED-002 undelivered by due time -> `late`/`failed` with reason; INV-SCHED-003 missed schedule during sleep/downtime reported late |
| C22 | INV-REVIEW-001 a reviewer's inputs never include another reviewer's output; INV-REVIEW-002 failed reviewers listed as missing |
| C24 | INV-ROUTER-001 every owner message yields a Bot turn or a visible inline error; INV-ROUTER-002 explicit mentions route exactly; INV-ROUTER-003 Bot-to-Bot only by explicit handoff within limits |
| C25 | INV-MEMORY-001 memory injected as quoted notes; a Bot writes only its own memory dir |

Removed with their mechanisms: rebuild-from-log and gapless replay (INV-STORE-003/-004, RA2), circuit breaker (INV-DISPATCH-008 of revision 1, RA1), decision-model invariants (INV-AUTHZ-005/-006 of revision 1, OD6).

## 11. Proposed OpenSpec changes for step 05

Principles: v1 is delivered in slices (OD1); each slice ends with a closed, verified loop. One change per foundation capability and per use case (`docs/process/stages.md` progress note). Each change **owns** a set of paths. Every dependency is listed; a change is in a later batch than everything it depends on, so **no two changes in one batch depend on each other**. Building against a not-yet-merged interface is not allowed: if a change needs another's port, it depends on it. UI changes cite approved screens (ADR2 G1); only `conversation` and `approval-card` have design artifacts today, so design items (D1–D4) are explicit prerequisites (V D-012).

Agent suggestions are for the lead to dispatch (owner memory: assign by model capability). They are not benchmark claims; the lead tracks verification pass rate per agent and adjusts.

### 11.1 Spikes and design prerequisites

| ID | What | Pass criteria | Feeds |
|---|---|---|---|
| S4 | **Codex in a lane sandbox** (OD3). Generate a lane profile; run `codex app-server` with the OD7 `-c` overrides under `sandbox-exec`; drive thread/turn/approval/interrupt/resume. Variants: Codex `workspaceWrite` with restricted `readableRoots` nested inside the outer profile, vs. `externalSandbox`. Also: lane host started detached survives `launchctl kickstart -k` of a test LaunchAgent with `AbandonProcessGroup=true`; the escalation probe (INV-SEC-001); `LOCAL_PEERPID` + `sandbox_check` on the owner socket; git worktree commit inside the profile with the common-dir write rules; login kept; `hooks/list` and `mcpServerStatus/list` empty. | Codex completes an approval round trip and a commit inside the sandbox; every escalation probe fails closed; the lane survives a core restart; a written report with the chosen profile rules and Codex sandbox variant | C7, C8 |
| S5 | **Notifications with the shell closed** (OD8): (b) core launches the shell hidden (`open -g -j`) and it posts; (d) a tiny notifier helper app inside the bundle posts as the app. Measure attribution, permission prompts, focus stealing, latency. | One option posts an app-attributed notification with no focus change and no extra prompt after first approval | C15 |
| D1 | Designs (owner approval, G1): lanes board, review/acceptance screen with checklist and evidence, merge-waiting state, unknown-outcome item, settings for agents, repo templates and credentials | Approved screens under `design/screens/` | C14 |
| D2 | Design: schedules screen | Approved | C19 |
| D3 | Design: review summary (agreement matrix) | Approved | C23 |
| D4 | Designs: group conversation with moderated mode, Bot settings | Approved | C27 |

**S4 result (2026-12-10): PASS** (one criterion partial: `mcpServerStatus/list` cannot be emptied, every entry is disabled with no tools). Variant A chosen (lane profile + Codex `externalSandbox`; nesting impossible); 48/48 escalation probes failed closed; lane host survived `kickstart -k`; owner-socket peer check works; Codex-home rules close R-A9 for lane commands and the trust-config escape. Applied in §2.5, §2.5.1, §2.6.1, §2.6.2, §8.4, C6, C7, C8. **S5 result (2026-12-10): PASS for both options; (d) notifier helper chosen** (fastest, no Dock tile, one permission row), (b) hidden shell kept as fallback. Applied in §2.11, C10, C15.

### 11.2 Slice plan

| Change | Capability | Owns paths | Depends on | Slice | Batch | Vision | Suggested agent |
|---|---|---|---|---|---|---|---|
| C0 `protocol-states-and-wire` | State enums + transitions + reasons (SJ parity, approved and proposed gaps §12.3), wire schemas, ids, errors, client transport lib, invariant registry seed (§10) | `packages/protocol/**`, `design/system/status.json` (gap additions only), `design/system/{status,icons}.ts` (regenerated only), the parity hook in `design/scripts/status.ts`, the `design/system/states.md` §6.2 mirror rows, `bun.lock` (`fast-check`) | — | 1 | 1.0 | P8, all U | Strongest reasoning model |
| C1 `core-store-outbox` | SQLite store, migrations, `commit()`, state tables with version CAS, audit log, receipts, outbox (claim epoch, serial keys, send gate, effect classes), recovery skeleton, kernel ports | `apps/core/src/{kernel,store}/**`, `apps/core/bunfig.toml` (shared test preload config, reused by later core changes) | C0 | 1 | 1.1 | P5, P8 | Strongest reasoning model |
| C2 `agent-adapter-contract` | Driver/instance/session contract, normalized events with `requestKey`/`itemId`, capability flags, fake agents (in-process, stdio), NDJSON replay harness | `apps/core/src/adapters/contract.ts`, `packages/testkit/src/agents/**` | C0 | 1 | 1.1 | P4, D-004 | Strongest reasoning model |
| C3 `credentials-keychain` | Keychain FFI, credential refs + states, redaction (patterns + exact values), paste detection, forward-injection API, in-memory fake | `apps/core/src/secrets/**` | C0 | 1 | 1.1 | §1 pain, SEC S1 | Codex |
| C4 `shell-foundation` | App frame, owner-channel bridge (Tauri IPC -> Rust -> owner socket), `core.*` states + banner, `StatusIndicator` / `RiskChip` from the registry, state catalogue page | `apps/shell/src/{app,status,transport,icons,theme}/**`, `apps/shell/src-tauri/src/channel/**`, `apps/shell/src-tauri/src/main.rs` (declared exceptions: one `daemon::register` line by C6, one notifier command registration line by C15), `apps/shell/src-tauri/tauri.conf.json` (declared exception: one `bundle.macOS.files` entry by C15), `apps/shell/src-tauri/capabilities/**` (declared exceptions: permission entries for C6's and C15's commands), the scan-root line in `design/scripts/lint.ts`, `apps/shell/test/**` except the module test dirs of C10 and C14 | C0 | 1 | 1.1 | P9, ADR2 G5 | Agent strong at React + HeroUI (Claude Code) |
| C5 `core-transport` | Owner socket (peer checks, token), lane-host socket, snapshot + change stream, command ingress | `apps/core/src/transport/**` | C0, C1 | 1 | 1.2 | P6, ADR1 | Codex |
| C7 `lane-host-sandbox` | Lane host process, journal + acked offsets, lane profile generator (rules from S4), `tt.sock` server, `tt` client, sandbox probe + escalation test | `apps/core/src/{lanes,tt}/**`, `packages/testkit/src/sandbox/**` | C0, C1, C2, C3, S4 | 1 | 1.2 | P3, P5, OD3 | Strongest reasoning model (security boundary) |
| C8 `adapter-codex` | Codex app-server adapter: generated types + drift check, `-c` isolation + assertions, approval mapping (§2.5.1), sandbox policy settings, replay fixtures | `apps/core/src/adapters/codex/**` | C2, S4 | 1 | 1.2 | D-004, OD2, OD7 | Codex |
| C9 `authz-mandates` | Mandate model + templates, action normalizer (argv, digest), risk classifier, S5 hard list, exact-match grants, pipeline (no model) | `apps/core/src/authz/**` | C0, C1, C2, C3 | 1 | 1.2 | P3, SEC S5 | Strongest reasoning model |
| C10 `attention-notifications` | Attention queue, dedupe, route-back, needs-you count, notification candidates, core-side suppression from shell `presence`, `NotificationPoster` port (fake until C15), denied-permission banner and onboarding permission step | `apps/core/src/attention/**` except `closed-shell/**` (C15), `apps/shell/src/notifications/**` | C1, C3, C4 | 1 | 1.2 | P1, ST §3 | Codex |
| C14 `shell-lanes-approvals` | Lanes board, review/acceptance (checklist, evidence, merge state), approval card (approved design), settings (agents, repo templates, credentials) | `apps/shell/src/{lanes,review,approval,settings}/**` | C0, C4, D1 | 1 | 1.2 | U1, U2, P9 | Agent strong at React + motion constraints |
| C6 `core-daemon-lifecycle` | LaunchAgent plist (AbandonProcessGroup, KeepAlive) install/repair (Rust), kickstart, uninstall (stops lane hosts explicitly, S4), settings (PATH, proxy), single instance, logs, version handshake | `apps/shell/src-tauri/src/daemon/**`, `apps/core/src/main.ts`, `apps/core/src/daemon/**`, a stub `apps/core/src/modules.ts` (handed over to C16), one `daemon::register` line in `apps/shell/src-tauri/src/main.rs` (declared exception in C4's file) | C5, C7 | 1 | 1.3 | P6, ADR1 §4 | Agent with Rust + macOS experience (Codex or Claude Code) |
| C11 `u1-dispatch-lanes` | Task/attempt state machine, worktrees, lane lifecycle via C7, inbound/outbound fencing, cancel/send serialization, quiescence + candidate, fix rounds (≤2), unknown outcomes, recovery, credential injection at lane start | `apps/core/src/dispatch/**` | C1, C2, C3, C7, C9 | 1 | 1.3 | U1, P2, P5 | Strongest reasoning model |
| C15 `notify-when-shell-closed` | Notifier helper (S5 option d): the only poster, exec'd by the core; permission state; fallback (b) only if nested placement fails | `apps/notifier/**`, `apps/core/src/attention/closed-shell/**`, `apps/shell/src-tauri/src/notifier/**` (the `notifier_request` command), declared exceptions in C4's `main.rs` (one registration line) and `tauri.conf.json` (one `bundle.macOS.files` entry), the helper's member line in the root `Cargo.toml` and its `Cargo.lock` entries | S5, C10 | 1 | 1.3 | P1, U2, U5 | Agent with Rust + macOS experience |
| C12 `u1-verify-finalize` | tasks.md parser, default-check detection, verify sandbox, tamper checks, evidence binding, finalize (common-dir lock, archive probe, target-moved re-verify, push, PR, merge detection, cleanup) | `apps/core/src/verify/**` | C1, C3, C7, C9, C10, C11 | 1 | 1.4 | U1, P2, OD4 | Codex |
| C13 `u2-decision-relay` | Approval state machine, Codex request -> approval, ack via `serverRequest/resolved`, cleared/superseded, expiry timers, delivery_failed, grants | `apps/core/src/app/approval/**` | C7, C8, C9, C10, C11 | 1 | 1.4 | U2, P1, P3 | Strongest reasoning model |
| C16 `slice1-closed-loop-e2e` | Module registration; golden e2e journeys U1 + U2 (compiled core, fake Codex replay, temp HOME); opt-in real-Codex contract run in a sandboxed lane | `apps/core/src/modules.ts`, `e2e/slice1/**` | C6, C8, C12, C13, C14, C15 | 1 | 1.5 | U1, U2 | Claude Code (lead) |
| C17 `bot-runtime-models` | Bot definitions, `api-model` brain, model providers, tool registry (web, files, openspec, conversation), turn executor through authz, delegation | `apps/core/src/{bots,models}/**` | C1, C3, C9 | 2 | 2.1 | §2, V P7 | Claude Code |
| C19 `shell-conversation-schedules` | Conversation screen (approved design) + schedules screen | `apps/shell/src/{conversation,schedules}/**` | C4, C10, D2 | 2 | 2.1 | U5, P9 | Agent strong at React |
| C18 `u5-scheduled-flow` | Job/run/source machines, scheduler, intake gate, late detection, sleep handling, digest verification, in-app delivery; U5 golden journey | `apps/core/src/schedule/**`, `e2e/slice2/**` | C1, C10, C17, C19 | 2 | 2.2 | U5 | Codex |
| C20 `adapter-claude` | Claude Agent SDK adapter + replay fixtures; runs inside the lane sandbox (same probe as S4) | `apps/core/src/adapters/claude/**` | C2, C7 | 3 | 3.1 | D-004 | Claude Code |
| C21 `adapter-acp` | ACP adapter for agy and omp, coverage declarations; runs inside the lane sandbox | `apps/core/src/adapters/acp/**` | C2, C7 | 3 | 3.1 | D-004 | agy or omp (ACP-native) |
| C23 `shell-review-summary` | Review summary screen | `apps/shell/src/reviews/**` | C4, D3 | 3 | 3.1 | U4, P9 | Agent strong at React |
| C22 `u4-second-opinions` | Review fan-out over any ready instances and API models, read-only lanes, findings schema, pairing, disagreement matrix, summary; U4 golden journey | `apps/core/src/review/**`, `e2e/slice3/**` | C11, C17, C23 | 3 | 3.2 | U4 | Claude Code or agy |
| C24 `router-groups-moderated` | Deterministic router, groups, handoff, moderated mode, `agent-session` brain (Codex first) | `apps/core/src/router/**`, `apps/core/src/bots/brains/agent-session/**` | C8, C17 | 4 | 4.1 | §8, U3 | Strongest reasoning model |
| C25 `memory-files` | File memory store, injection, `memory.*` tools | `apps/core/src/memory/**` | C17 | 4 | 4.1 | §2 | Lower-cost model with a narrow spec (omp) |
| C27 `shell-groups-discussion` | Group conversation and moderated discussion UI, Bot settings | `apps/shell/src/{groups,bots}/**` | C4, C19, D4 | 4 | 4.1 | U3, P9 | Agent strong at React |
| C26 `u3-discussion-to-change` | Discussion export -> propose task -> validate -> traceability links; U3 golden journey | `apps/core/src/router/moderated/export/**`, `apps/core/src/verify/propose/**`, `e2e/slice4/**` | C11, C12, C24, C27 | 4 | 4.2 | U3 | Claude Code |

### 11.3 Order of apply

```
Slice 1 (U1 + U2 closed loop, Codex)
  batch 1.0:  C0   S4   S5   D1(owner)
  batch 1.1:  C1   C2   C3   C4                      (each: C0)
  batch 1.2:  C5   C7   C8   C9   C10  C14           (C7, C8 also need S4; C14 needs D1; same-batch peers meet only through ports defined in C2/C4 and wired by C16)
  batch 1.3:  C6   C11  C15                          (C15 needs S5)
  batch 1.4:  C12  C13
  batch 1.5:  C16                                    -> Slice 1 exit: U1 + U2 golden journeys green
Slice 2 (U5)
  batch 2.1:  C17  C19  D2 before C19
  batch 2.2:  C18                                    -> Slice 2 exit: U5 golden journey green
Slice 3 (U4)
  batch 3.1:  C20  C21  C23  D3 before C23
  batch 3.2:  C22                                    -> Slice 3 exit: U4 golden journey green
Slice 4 (U3)
  batch 4.1:  C24  C25  C27  D4 before C27
  batch 4.2:  C26                                    -> Slice 4 exit: U3 golden journey green
```

- A slice starts after the previous slice's exit change is merged; nothing in a later slice is dispatched early.
- Shared-file hot spots: `packages/protocol` (C0 only; a later change that needs a new state lands a small follow-up to C0's table first, reviewed by the lead), `apps/core/src/main.ts` (C6 only), `apps/core/src/modules.ts` (C6 writes the empty stub in 1.3, C16 takes it over in 1.5 and wires the ports between same-batch peers: C5 presence → C10 `PresenceSink`, C15 poster → C10, C7 lane control → C8 via C2's port; then each slice's exit change), `design/system/status.json` (C0 only), `apps/shell/src-tauri/src/main.rs` and `tauri.conf.json` (C4; C6 and C15 each add one declared line), `bun.lock` (C0 in 1.0; a later change that adds a dependency declares it in its tasks and lands in a batch where no other change in the same batch touches the lockfile).
- **Declared ownership exceptions** (the only paths touched by two changes): C6's and C15's lines in C4's `main.rs` and their permission entries in C4's `capabilities/**`; C15's bundle entry in C4's `tauri.conf.json`; `apps/core/src/modules.ts` handed from C6 to C16; `apps/core/src/attention/closed-shell/**` carved out of C10's `attention/**` for C15; C15's member line in the root `Cargo.toml` and the resulting `Cargo.lock` entries (no other Slice 1 change adds a Rust crate).
- Every change's final task runs `openspec validate --all --strict` and `bun run check:fast`; CI runs `bun run check` (ADR3 §2.6, `openspec/config.yaml`).

## 12. Open questions, owner decisions, alternatives

### 12.1 Questions the owner must answer before or during step 05

**Owner decision 2026-12-10:** every recommendation in this table is accepted as the default (Q17 applied to ADR 0001); Q10 is answered in C17's proposal. The `status.json` additions in §12.3 (G-1…G-12, G-1 labelled 收尾中) are approved as C0 inputs.

Decided and removed (OD1–OD9, §12.2): Q1 notifications with the shell closed (-> S5), Q2 Codex config isolation, Q4 merge path, Q5 fix rounds, Q6 decision model, Q14 IM tiers (IM is a non-goal). Numbers of the remaining questions are unchanged.

| # | Question | Options | Recommendation |
|---|---|---|---|
| Q3 | Worktree root and branch naming | sibling `<repo>.worktrees/` / a single root under the home dir / inside the app data dir (path contains a space) | Configurable; default sibling `<repoParent>/<repo>.worktrees/<change-id>-g<N>`, branch `change/<change-id>` (+`-g<N>` on retries). The lane profile grants exactly this path. |
| Q7 | May a supervising Bot answer an agent's *informational* questions (not authorizations)? | owner only / Bot answers with receipt, owner can override | Owner only in v1. |
| Q8 | May a probe returning "definitely not done" re-arm a `once` effect automatically? | never (strict P5) / allowed for specific probes | Never in v1. |
| Q9 | After lost contact, may verification run automatically and move a passing attempt to `awaiting_review`? | no (stay unknown, evidence attached) / yes (owner still reviews before merge) | Run verification automatically and attach evidence; keep `outcome_unknown` until the owner marks it. Needs an SJ transition if "yes". |
| Q10 | Bot brains: which providers get API keys, which Bots run as agent sessions on subscriptions? (Slice 2/4) | per Bot | Owner lists them in C17's proposal. |
| Q11 | U5 delivery target in v1 | in-app conversation + notification only / also email | In-app + notification. |
| Q12 | Prefix allowlist for non-interpreter commands | none (exact only) / short read-only list (`git status`, `git diff`, `git log`, `ls`, `cat` inside the worktree) / owner-edited | Short read-only list, owner-editable per template; interpreters never (RC8). |
| Q13 | Approval expiry | per agent default / per tier | Core-owned timer per agent; Codex documents `autoResolutionMs` only for `requestUserInput` (CX), approval timeouts unknown; measure in C8. |
| Q15 | Audit log and journal retention, backup | keep all / compact after N days | Keep all in v1 (single user); journals of finished lanes compressed after 30 days; backup copy of the DB file. |
| Q16 | `KeepAlive` and `AbandonProcessGroup` for the core plist | KeepAlive true / `{SuccessfulExit: false}` / none; AbandonProcessGroup true required by RA6 | `{SuccessfulExit: false}` + `AbandonProcessGroup = true`, and lane hosts started with `setsid`. **Verified by S4:** with both, lane hosts and sandboxed codex survived `launchctl kickstart -k` and reconnected; only "no setsid + no AbandonProcessGroup" killed them; setsid lane hosts also survive `bootout`, so uninstall stops them explicitly (C6). `KeepAlive` crash restart itself not exercised (S3b §10.5). |
| Q17 | **ADR 0001 §4 amendment:** replace the loopback WebSocket with Tauri IPC -> Rust host -> owner Unix socket, so no TCP port is reachable from lanes (RC1, OD3) | amend / keep WS on a fixed port denied in every lane profile | Amend. Needs the owner's sign-off on the ADR. |
| Q18 | Credential forward injection: confirm at every dispatch, or once per repo template? | every dispatch / once per template, listed on the dispatch card | Once per template, always listed on the dispatch card and revocable; tier 3 confirmation at template creation. |
| Q19 | Default checks per repo: auto-detected and confirmed once, or owner-written? | confirm detected list once / owner writes them | Confirm the detected list at the first dispatch to a repo; editable later. |
| Q20 | CI fails on the PR after acceptance | notify only / offer "send back with CI log" (owner action, starts a fix turn outside the 2-round budget) / automatic fix | Notify + offer send-back; no automatic fix after acceptance. |

### 12.2 Owner decisions and decisions to record

Owner decisions of 2026-12-10 on revision 1 (all approved):

| ID | Decision | Applied in |
|---|---|---|
| OD1 | v1 stays U1–U5, delivered in slices: Slice 1 = U1 + U2 closed loop; then U5, U4, U3; explicit dependencies, no intra-batch dependencies | §0, §11 |
| OD2 | First adapter: Codex (app-server); Claude and ACP adapters in later slices | §2.5, §11 (C8; C20, C21 in Slice 3) |
| OD3 | Lanes run under an OS sandbox (`sandbox-exec` profile per lane); agents cannot read the control directory, token, DB or owner channel; spike S4 before the dispatch change | §2.6.2, §2.14, §11.1 S4 |
| OD4 | Merge path: push + PR; the owner merges; CI is the gate | §2.8.3, §2.8.4, §7.1 |
| OD5 | At most 2 automatic fix rounds after a failed verification | §2.6, INV-DISPATCH-006 |
| OD6 | No decision model in v1; the port is deleted; uncertain cases go to the owner | §2.7, §4.3, §5 |
| OD7 | Codex lanes do not inherit the owner's `~/.codex` hooks/MCP (`-c` overrides) but keep the login | §2.5, §2.5.1, §8.4 |
| OD8 | Notifications with the shell closed: spike S5, hidden shell launch vs. tiny notifier helper | §2.11, §11.1 S5, C15 |
| OD9 | `status.json` additions G-1..G-7 approved; kept as C0 inputs | §12.3 |

Proposed governance edits (only the owner edits these files):

- `docs/product/vision.md` §8 -> §7 if the owner agrees: Bot brain is an API model or an agent session (§2.3); agents report through the injected `tt` CLI, terminal output is not delivery (§4.2); state + audit + receipt + outbox in one transaction (§2.2, restated from "event + projection"); deterministic group routing with fallback to the default Bot (§2.4); auto mode in layers restated for v1 as "scope -> deterministic rules -> owner; unavailable means not allowed; no decision model in v1" (OD6).
- `docs/architecture/adr/0001-tech-stack.md` §4: transport amendment (Q17); §1 context "calls decision models" marked as not in v1 (OD6); note that xterm.js is unused in v1 (takeover opens an external terminal, RA1).

### 12.3 Gaps in `status.json` this design needs (C0 inputs)

Approved by OD9 (G-5 amended because the circuit breaker is removed):

| Gap | Proposal | Why |
|---|---|---|
| G-1 | `task.finalizing` (kind `active`), `awaiting_review -> finalizing -> awaiting_merge`, `awaiting_merge -> finalizing -> done` (cleanup), `finalizing -> blocked`. Label proposal: 收尾中 instead of 合并中, because talktalk no longer merges (OD4) — owner to confirm | Archive/push/PR and cleanup happen after 验收 and can fail |
| G-2 | `task.blocked` reason `merge_conflict` | Target moved and the merge conflicts |
| G-3 | Risk `trust_config` (信任配置, tier 3) | SEC S5 lists trust configuration separately |
| G-4 | `job.late` reason `core_down` | Core not running at the scheduled time is not "asleep" |
| G-5 | Entity `agent` (instance): `ready`, `not_installed`, `not_logged_in`, `untested` (**`degraded` dropped**: no circuit breaker, RA1) | Dispatch needs agent readiness |
| G-6 | `task.failed` reason `timeout`; `task.outcome_unknown` reasons beyond `lost_contact` (concrete reasons now in G-9) | Review deadlines; honest unknown reasons |
| G-7 | Attention item: no entity if every item maps to an existing entity state — confirm | Keeps one renderer (ADR2 G5) |

Proposed by revision 2 (need owner approval before C0):

| Gap | Proposal | Why |
|---|---|---|
| G-8 | `task.awaiting_merge` (待合并, kind `needs_owner`, notify when CI is green) | The owner merges on GitHub (OD4) |
| G-9 | `task.outcome_unknown` reasons `lane_host_lost` (replaces `core_restart`: core restarts no longer end lanes), `verify_unclear`, `archive_unconfirmed` | RA6, RC2, RC7 |
| G-10 | `approval.superseded` reason `cleared` (agent cleared the request: turn ended or interrupted) | CX `serverRequest/resolved`, RC5 |
| G-11 | `task.failed` reasons `agent_start` (replaces the breaker) and `pr_closed` | RA1, OD4 |
| G-12 | No registry change for "needs owner review": it is a flag on checklist items inside `awaiting_review`, not a state — confirm | RA5 |

Proposed by the step 05 changes (numbering canonical in C0 `protocol-states-and-wire`; owner confirms at step 05 sign-off):

| Gap | Proposal | Why |
|---|---|---|
| G-13 | `approval.sending → superseded` (reasons `cleared`, `task_ended`) | The agent clears the request, or the owner cancels, after the answer but before it is `in_flight` (§7.2) |
| G-14 | Task transitions the reviewed flows need: `verifying → running \| cancelled`, `queued → failed`, `queued → outcome_unknown` (reason `setup_unconfirmed`: lane setup crashed, probe inconclusive), `blocked → outcome_unknown`, `awaiting_review → cancelled \| verifying`, `finalizing → verifying \| failed \| outcome_unknown \| awaiting_review`, `awaiting_merge → failed \| running \| cancelled`, `outcome_unknown → awaiting_review` | Fix turns, discard, re-verify, finalize failures, Q9, Q20, P5 setup crash |
| G-15 | `task.awaiting_merge` reason `ci_failed` | Q20 (proposed by D1) |
| G-16 | `task.blocked` reason `remote_diverged` | Remote lane branch moved to a commit talktalk did not push |
| G-17 | `core.disconnected` reason `version_mismatch` | Protocol mismatch banner |
| G-18 | Entity `question`: `pending`, `sending`, `answered`, `superseded` (`task_ended`, `cleared`), `delivery_failed` (`agent_disconnected`); labels from D1 | Question card for Codex `requestUserInput` and `tt ask` (§2.5.1, §6) |

### 12.4 Alternatives considered

| Topic | Chosen | Alternative | Trade-off |
|---|---|---|---|
| State durability | State tables + append-only audit log + receipts + outbox in one transaction | Event log as source of truth, projections rebuilt from it | Less machinery and no projection-drift class of bugs; no time-travel rebuild (not needed by U1–U5) (RA2) |
| Workflow engine | Own outbox in SQLite | Temporal / durable workflow library | P6 lean core, single process; we own retry semantics (needed for "unknown never resends") |
| Lane supervision | One trusted lane host per lane, detached, journaling | Agents as children of the core | Lanes survive core restarts (RA6); one more process per lane and a journal to manage |
| Lane isolation | `sandbox-exec` profile per lane | Separate macOS user per lane / VM / container | Same-UID impersonation closed without account management; relies on a deprecated-but-shipping tool (R-A10) |
| Owner channel | Unix socket in the control dir via the Rust host | Loopback WebSocket + token | Path denial is one profile rule and survives core restarts; needs an ADR amendment (Q17) |
| Codex session grants | Core-held grants, answer `accept` per request | `acceptForSession` | Grants stay in the mandate and the audit log; one more answer per matching request |
| Verification location | Clean checkout of the candidate in a verify sandbox | Agent's live worktree | No side effects, no race with a still-writing agent; costs a checkout + `prepare` per verification |
| Tasks without commands | Default checks + "needs owner review" | Refuse dispatch | Most real changes become dispatchable (88% of tasks lack commands); acceptance of those tasks stays with the owner (RA5) |
| Group routing | Deterministic `@` + default Bot | LLM routing call (Mowen) | Loses "smart" speaker choice; removes the observed silent-swallow failure (R:Mowen) |
| Agent integration | Structured protocols (SDK, app-server, ACP) | PTY / terminal scraping | Per-agent dialect code (V P4, R:herdr) |
| Human takeover | External terminal at the worktree | Embedded xterm.js + core-owned PTY | No PTY code in v1; takeover leaves the app (RA1) |
| Agent write-back | `tt` CLI over the lane's socket | MCP server injected into each agent | Works for all agents with PATH + env; MCP is disabled in Codex lanes anyway (OD7) |
| Completion signal | External fact (verification of a quiescent candidate) | Agent self-report | Costs a verification run per attempt; required by V P2 |
| Uncertain approvals | Owner | Decision model (System One, Jev) | One owner question per uncertain request; no model to calibrate or host (OD6) |
| Memory | Files + index | Vector DB (zvec) | Readable and editable by the owner; retrieval quality limited until benchmarked |
| Fix loop | Same session, ≤ 2 rounds | New attempt per failure | Keeps agent context; new attempts stay owner-initiated |

### 12.5 Risks carried into step 05

- R-A1: Approval coverage differs per agent (omp new-file writes ungated); mitigated by the lane sandbox and post-hoc diff checks (S1 §4).
- R-A2: Codex app-server is experimental; drift CI catches type changes, contract tests catch some behaviour changes (S1 §5, CX).
- R-A3: Notifications with the shell closed: both S5 options post app-attributed notifications; untested until C15: the helper nested in the bundle, banner click relaunch, Focus modes, notarized builds.
- R-A4: LaunchAgent environment (PATH, proxy) and login-time start are untested (ADR1 R3, S3b §10.5).
- R-A5: Lane survival across core restarts depends on `AbandonProcessGroup` and detached sessions; verified by S4 for `kickstart -k`. Not covered by S4: core restart during a running turn or pending approval with journal replay (C7, C16).
- R-A6: 88% of historical tasks have no executable command (V §1); they are dispatched but acceptance stays with the owner, so owner review load drops only as task authoring improves.
- R-A7: The step 02 baseline (CS) is not yet confirmed; step 05 targets depend on it.
- R-A8: Idle sleep pauses running lanes (no power assertion in v1); measured at step 06.
- R-A9: The codex process itself reads `~/.codex` (login kept, OD7). S4's Codex-home rules deny the credential to every lane command (including a lane-started codex) and deny trust-config writes; residual: a prompt-injected model could try Codex's own tools (`view_image` untested), with exfiltration limited to the lane proxy allowlist. The planned inner-sandbox mitigation is gone (`readableRoots` / `readOnlyAccess` rejected by codex 0.173.0).
- R-A10: `sandbox-exec` is deprecated by Apple; a future macOS could remove it. Codex depends on Seatbelt too; re-check on every macOS major.
- R-A11: Injected credentials are readable by everything in the lane; scope limits which, the network allowlist limits where (§2.12).

## 13. Review log

Revision 1 was reviewed by codex (correctness) and agy (scope). Every finding was adopted; partial adoptions say what was kept.

| # | Finding | Source | Change made (or reason declined) | Where |
|---|---|---|---|---|
| RC1 | Agents run as the owner's UID; the token in `ws.json` is readable, so a lane can impersonate the owner | codex | Adopted. Per-lane Seatbelt sandbox denies the control directory; owner channel moved to a Unix socket in that directory reached via the Rust host (no TCP listener; ADR amendment Q17); sandboxed peers rejected; escalation invariant INV-SEC-001 with a real-sandbox probe; spike S4 | §2.6.2, §2.14, §9, §10.1 |
| RC2 | Verification is not read-only | codex | Adopted. Verification runs on a clean checkout of the candidate in its own sandbox (no credentials, registry-only network during `prepare`, none after); external-effect checks never run automatically; an unclear result of an owner-approved one -> `outcome_unknown(verify_unclear)`. Kept an opt-in APFS-clone mode, flagged in evidence | §2.8.1, §2.8.2, INV-VERIFY-001 |
| RC3 | Generation fencing only on inbound | codex | Adopted. Claim epoch + CAS on outbox claims; send gate re-checks task/attempt/mandate/request versions in the `in_flight` transaction; one serial key per attempt serializes cancel and send; interleaving tests with the deterministic scheduler | §2.2, §2.6.3, INV-OUTBOX-003/-004, INV-DISPATCH-003 |
| RC4 | `tt ready` can fire while the agent still writes | codex | Adopted. Quiescence check (turn completed, no open items, stable worktree digest); evidence bound to candidate SHA + head SHA + dirty-file digest + target SHA; re-check before final actions; repeated signals deduped by candidate | §2.6.4, INV-DISPATCH-005 |
| RC5 | Codex approvals: `item/started` precedes the request; JSON-RPC requestId ≠ itemId; persist the mapping; handle resolved (also "cleared") and completed | codex | Adopted after reading CX. Persisted `agent_requests` keyed by (lane, connection epoch, requestId) with thread/turn/item; `serverRequest/resolved` is the ack when we answered and `superseded(cleared)` when we did not; `item/completed` records the outcome; decision mapping avoids `acceptForSession` and exec-policy amendments | §2.5.1, §7.2, G-10 |
| RC6 | Concurrent merges into one repo | codex | Adopted. One final-operation lock per git common dir; source/target SHAs in evidence; target moved -> merge + re-verify or `blocked(merge_conflict)`. Since the owner merges on GitHub (OD4), the lock covers talktalk's own archive/push/PR/cleanup | §2.8.4, INV-FINAL-001 |
| RC7 | Archive success is not "directory exists" | codex | Adopted. Probe checks archive content, removal of the source dir, applied spec deltas, commit content and a clean tree; incomplete -> `outcome_unknown(archive_unconfirmed)`, no cleanup | §2.8.4, DP-24, G-9 |
| RC8 | Prompt injection through approved interpreters/scripts | codex | Adopted. No prefix auto-approval for interpreters/scripts; grants bind argv + cwd + content digest; non-interpreter grants exact by default; lane sandbox as backstop | §2.7, INV-AUTHZ-002, Q12 |
| RA1a | Remove the decision-model port | agy | Adopted (also OD6) | §2.1, §2.7, §4.3, §5 |
| RA1b | Remove IM extension points; keep only a note | agy | Adopted. §2.15 is a note on what keeps IM unblocked; IM box, actor, Q14, IM idempotency key removed | §1, §2.15 |
| RA1c | Remove the circuit breaker | agy | Adopted. Start failures -> `task.failed(agent_start)`; `agent.degraded` dropped from G-5 | §2.6, G-5, G-11 |
| RA1d | Remove the embedded PTY | agy | Adopted. Takeover opens the owner's terminal app at the worktree | §2.6, §12.4 |
| RA1e | Remove the power assertion unless U1/U5 need it | agy | Adopted. Neither needs it for correctness; idle sleep recorded as risk R-A8 | §2.6, §12.5 |
| RA2 | Simplify storage; drop event replay as source of truth unless justified | agy | Adopted. State tables + audit log + receipts + outbox; reconnect = fresh snapshot; rebuild-from-log and gapless-replay invariants removed. Receipts and outbox kept: they carry "processed once" and "unknown never resends" | §2.2, §2.14, §12.4 |
| RA3 | Keep ~15–20 core invariants for Slice 1; move the rest to owning changes | agy | Adopted. 19 core invariants in §10.1, the rest in §10.2 by change | §10 |
| RA4 | Keychain: forward injection of credentials to agents, not only paste detection | agy | Adopted with an honest limit: mandate-listed refs passed only via the spawn env, never stored; exact-value redaction; never given to verification. An injected value is readable inside its lane (R-A11) | §2.12, Q18 |
| RA5 | Verification fallback for tasks without commands | agy | Adopted. Repo default checks (detected, confirmed once) + "needs owner review"; dispatch gate no longer refuses such changes | §2.8.2, Q19, G-12 |
| RA6 | Lanes supervised independently of the core | agy | Adopted. Detached lane host per lane, `AbandonProcessGroup = true`, journal + acked offsets; verified in S4 | §1, §2.6.1, §8.2, INV-DISPATCH-007 |
| S4-1 | Seatbelt cannot nest: Codex `workspaceWrite` inside the lane profile fails every command (exit 71) | S4 | Adopted. Variant A: lane profile outside, Codex `externalSandbox` | §2.5, §2.5.1, C7, C8 |
| S4-2 | `~/.codex` read + write lets a lane read the credential and plant trust config (hooks, MCP servers, `AGENTS.md`) for the owner's own Codex | S4 | Adopted. Codex home usable only by the pinned codex real path; exec of codex from lane commands denied; trust-config writes denied; new threat recorded | §2.6.2, R-A9, C7 |
| S4-3 | `readableRoots` / `readOnlyAccess` no longer exist in codex 0.173.0 | S4 | Adopted. Inner-sandbox mitigation removed | §2.5, R-A9, C8 |
| S4-4 | `turn/interrupt` does not stop a running command; with an approval pending, the turn completes before `serverRequest/resolved` and the item gets no `item/completed` | S4 | Adopted. Cancel = `turn/interrupt` + `thread/backgroundTerminals/clean`, tree-kill fallback; waiter registered first; replay fixtures cover the order | §2.5, §2.5.1, C8 |
| S4-5 | `availableDecisions` omits `decline`, yet `decline` is honoured | S4 | Adopted. `decline` always allowed | §2.5.1, C8 |
| S4-6 | `mcpServerStatus/list` cannot be emptied by `-c`; a bare `.enabled=false` breaks loading | S4 | Adopted. One inline table per MCP server; check = `hooks/list` empty + every thread MCP entry without tools and `serverInfo == null` | §2.5, §8.4, INV-ADAPTER-003, C8 |
| S4-7 | Seatbelt cannot filter host names; DNS in the lane is an exfiltration channel | S4 | Adopted. Per-lane filtering proxy run by the lane host, one loopback port per lane, no DNS in the lane | §2.6.2, C7 |
| S4-8 | setsid lane hosts survive `bootout`; path rules depend on the codex real path | S4 | Adopted. Uninstall stops lane hosts; codex real path pinned at lane start; Q16 verified | §2.6.1, Q16, C6, C7 |
| S5-1 | Both closed-shell options work; the helper is ~2× faster, has no Dock tile; denied permission fails silently; the first prompt blocks for minutes | S5 | Adopted. Notifier helper is the only poster; suppression moves to the core (`presence`); denied state shown in-app; permission requested from the shell during onboarding; (b) fallback | §2.11, C10, C15 |
