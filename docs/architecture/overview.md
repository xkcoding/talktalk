# Architecture overview (step 03)

- **Status:** Draft for review. Exit gate of step 03: "reviewed before step 05" (`docs/process/stages.md`).
- **Written:** 2026-12-10.
- **Serves:** `docs/product/vision.md` §2, §4 (P1–P9), §5 (U1–U5), §7 (D-001, D-002, D-004, D-006, D-013), §8 (candidate directions, reviewed here).
- **Builds on:** ADR 0001 (stack, core as a LaunchAgent, transport), ADR 0002 (design gates G1–G5), ADR 0003 (dev conventions, invariant registry, test isolation), spikes S1 / S3 / S3b, `design/system/states.md` + `status.json`.
- **Feeds:** step 05 (one OpenSpec change per v1 use case and foundation capability; §11), `packages/protocol/invariants.json` (§10), `packages/protocol` state enums (§2.16, §12.3).
- **Not a decision record.** Choices that are expensive to reverse are listed in §12 for the owner. Nothing here authorizes product code before step 05 sign-off (AGENTS.md R1).

## 0. How to read this

**Sources.** Every design choice cites at least one first-hand input:

| Tag | Source |
|---|---|
| V | `docs/product/vision.md` (section or ID) |
| ADR1 / ADR2 / ADR3 | `docs/architecture/adr/0001-tech-stack.md`, `0002-design-workflow.md`, `0003-dev-conventions-and-ci.md` |
| S1 / S3 / S3b | `spikes/s1-core-runtime/REPORT.md`, `spikes/s3-core-packaging/REPORT.md` (§1–9 = S3, §10 = S3b) |
| ST / SJ | `design/system/states.md`, `design/system/status.json` |
| AC | `design/screens/approval-card/spec.md` |
| R:<project> | `docs/research/README.md`, row for that project (t3code, orca, multica, raft, dsh, systemone, pi-jev, neutree, herdr, magpie, zvec, Mowen) |
| RT | `docs/research/dev-tooling-and-testing.md` |
| SEC | `docs/security.md` (S1–S5) |
| AG | `AGENTS.md` (N1–N5, R1–R8) |
| L | `docs/agents/LESSONS.md` |
| CS | `docs/product/current-state.md` (step 02 draft, not yet confirmed; used only for workflow context) |

**Excluded by rule (V D-006).** Outputs of the Mowen Bot group feature test and the `dispatch:*` skills are not design inputs. Mowen *mechanism* facts (delegation limits, observed routing failure) are used as reference only.

**Glossary.**

| Term | Meaning |
|---|---|
| Owner | The single user (V §3). |
| Shell | The Tauri 2 desktop app: thin Rust host + React WebView (`apps/shell`). |
| Core | The headless daemon (`apps/core`), a compiled Bun binary run as a per-user LaunchAgent. Owns all state. |
| Bot | A persona with identity, role prompt, brain (API model or agent session), tool allowlist, memory (V §2). |
| Agent | A local coding-agent CLI: Claude Code, Codex, agy, omp (V D-004). |
| Task | A unit of work the core tracks to a verified outcome. Kinds: `change` (OpenSpec, automated acceptance), `free` (diff + logs for human review, V D-002), `review` (U4), `propose` (U3). |
| Attempt | One execution of a task. Carries a monotonically increasing **generation**. |
| Lane | The execution context of an engineering attempt: git worktree + branch + one agent session. |
| Run | One execution of a scheduled job (U5). Task and Run are both "tickets" in the DSH sense (R:dsh). |
| Mandate | The explicit authorization scope attached to a ticket at creation (V P3, R:dsh). |
| Grant | An owner-approved widening of one mandate ("Allow for task"). |
| Attention item | One owner-facing question or decision, routed back to its origin (R:dsh "Attention"). |
| Effect | A side effect the core performs from the outbox (start an agent turn, answer an approval, push, notify, deliver). |
| Receipt | The durable record that a command was processed (idempotency) or that a decision was made (audit). |

## 1. Context

```
                                   +------------------+
                                   |      Owner       |
                                   +------------------+
                                     |  ^          ^
                       keyboard,     |  | macOS    | (after v1)
                       clicks        v  | notifs   | IM apps
+------------------------------------------+     +---------------------+
| Shell  (Tauri 2: Rust host + React UI)   |     | IM channels (future)|
|  - renders projections, approval cards   |     |  Channel adapters   |
|  - owns core.* connection state only     |     |  run inside core    |
|  - installs/repairs LaunchAgent plist    |     +---------------------+
|  - posts macOS notifications (see Q1)    |               ^
+------------------------------------------+               |
        | WS 127.0.0.1 + token    ^ events                 |
        | (WebView)               | (seq stream)           |
        v                         |                        |
+--------------------------------------------------------------------------+
| Core daemon  (TypeScript on Bun, compiled; LaunchAgent, ProcessType=     |
|               Standard; data in ~/Library/Application Support/<id>/)     |
|  Unix socket 0600 + peer-UID + token  <---  `tt` CLI (lane token)        |
+--------------------------------------------------------------------------+
   |            |              |               |              |
   | stdio      | HTTPS        | Security.fw   | git, fs      | (optional)
   v            v              v  (bun:ffi)    v              v
+-----------+ +-------------+ +-----------+ +---------------+ +-------------+
| Coding    | | Model       | | macOS     | | Repos and     | | Decision    |
| agents    | | providers   | | Keychain  | | worktrees     | | model       |
| - Claude  | | - API keys  | | (secrets  | | (configured   | | (System One |
|   Agent   | |   (Anthr.,  | |  only)    | |  roots only)  | |  provider,  |
|   SDK     | |   OpenAI-   | +-----------+ +---------------+ |  off by     |
| - codex   | |   compat:   |                                 |  default)   |
|   app-    | |   GLM,      |                                 +-------------+
|   server  | |   MiniMax;  |
| - ACP:    | |   Gemini)   |
|   agy,omp | | - magpie    |
| (own      | |   127.0.0.1 |
|  logins)  | |   :3425 opt |
+-----------+ +-------------+
```

| Actor | Talks to core via | Trust | Source |
|---|---|---|---|
| Owner | Shell (later IM) | Sole authority for scope, S5 actions, acceptance | V §3, P3, SEC S5 |
| Shell WebView | WebSocket on 127.0.0.1, token in first frame, Origin check | Same user; untrusted for scope decisions it did not get from the owner | ADR1 §4 |
| Shell Rust host | Unix socket; launchctl | Installs plist, reads the WS token file, hands it to the WebView | S3b §10.7 |
| `tt` CLI (inside agent processes) | Unix socket with a per-attempt lane token | Untrusted: may only report, ask, attach artifacts | R:multica, R:raft, R:orca |
| Coding agents | stdio child processes of the core | Untrusted executors; their permission gates are partial (omp) | S1 §3–4, L |
| Model providers | HTTPS from the core; keys from Keychain | External; content returned is data, never instructions | V P7, SEC S1 |
| Keychain | `bun:ffi` → Security.framework `SecItem*` | Only place secrets live | S1 §2, SEC S1, AG N2 |
| Repos / worktrees | git + filesystem, configured roots only | Owner data | SEC S2 |
| Decision model | HTTPS (or local) typed questions | Judges inside a scope, never defines it; unavailable ⇒ not allowed | R:systemone, R:pi-jev, V §8 |
| IM channels (after v1) | Channel adapters inside the core, same commands as the shell | Same as shell, with stricter tier limits (§12 Q14) | V D-001, R:multica, R:raft |

**Process facts that shape the design.**
- The core outlives the shell. Tauri kills sidecar children on quit, so the core is a LaunchAgent, not a sidecar (R "Tech stack"; ADR1 §4).
- Without a Team ID the core runs as a classic LaunchAgent (absolute `Program`, `launchctl bootstrap` / `kickstart -k`), plist rewritten only when its bytes change (ADR1 §4, S3b §10.7, L candidate).
- A LaunchAgent inherits neither PATH nor proxy; both are explicit core settings passed to every child (ADR1 §4, S1 §4, ADR1 R3).
- Agent CLIs are children of the core. Per `launchd.plist(5)` (`AbandonProcessGroup` defaults to false), launchd kills the job's process group when the core exits, so **a core restart ends every live agent session**. Treat as expected behaviour; verify at step 06 (untested).

## 2. Core components

### 2.1 Workspace mapping

| Package | Contains | Boundary rule (ADR3 §2.1, enforced by dependency-cruiser) |
|---|---|---|
| `packages/protocol` | State enums + transition tables (mirror of SJ), wire message schemas, ids, error codes, transport client library | Imports nothing from apps. The only package both apps share. |
| `apps/core` | Everything in §2.2–2.15 | Never imports the shell. Foreign data paths only under `src/adapters/` (`talktalk/no-foreign-data-paths`, AG N1). |
| `apps/shell` | UI, `core.*` connection state, notification posting, plist install/repair (Rust) | Reaches the core only through `packages/protocol`. |
| `packages/testkit` | Isolation preload, invariant registry check, fake agents and replay harness (added in step 06) | Test-only. |

Proposed `apps/core/src` layout (layering: `kernel` ← `domain` ← `app` ← `effects`/`adapters`/`transport`; `domain` is sans-IO):

```
apps/core/src/
  main.ts        argv dispatch: serve | tt <cmd> | --version   (one binary)
  kernel/        Clock, Scheduler, Random, IdGen ports (injected; ADR3 s2.4)
  domain/        pure state machines: task, attempt, approval, attention,
                 job, run, source, conversation, bot, credential, agent
  store/         bun:sqlite, migrations, commit(), receipts, outbox, leases
  app/           command handlers (decide), projections, queries
  effects/       outbox executors (one per effect type)
  transport/     unix socket + WS server, auth, snapshot/seq subscriptions
  adapters/      contract.ts, claude/, codex/, acp/   (agent dialects)
  dispatch/      lanes, worktrees, attempts, fencing, circuit breaker
  authz/         mandate, action normalizer, risk classifier, rules,
                 decision-model port (null implementation by default)
  attention/     queue, dedupe, routing back, notification candidates
  verify/        tasks.md parser, runner, evidence bundle, tamper checks
  bots/          runtime, brains, tool registry, delegation
  router/        conversation + group routing, moderated discussion
  schedule/      scheduler, intake (trigger -> gate -> run+mandate), delivery
  memory/        file memory store
  secrets/       Keychain FFI, credential refs, redaction
  models/        model provider clients
  tt/            CLI client side of `tt`
```

### 2.2 Event log + projections + receipts + outbox (one SQLite transaction)

Source: R:t3code ("one transaction for event + projection + receipt + outbox"), ADR1 §4 ("State"), V P5, R:dsh.

```
 command (from shell / tt / adapter / scheduler / effect result)
   |  { commandId, name, args, actor }
   v
 +-----------------------------------------------------------------+
 | BEGIN IMMEDIATE                                                 |
 |  1. receipts: INSERT commandId  -- duplicate? return old result |
 |  2. load projections needed by the handler                      |
 |  3. decide(state, command) -> events[], effects[]   (pure)      |
 |  4. events: INSERT ... seq = last+1 (gapless)                   |
 |  5. projections: apply(events)                                  |
 |  6. outbox: INSERT effects (status=pending, dedupeKey, class)   |
 | COMMIT                                                          |
 +-----------------------------------------------------------------+
   |  after commit only
   +--> publish events to subscribers (shell, IM)
   +--> wake outbox workers
```

- **Single writer.** One connection writes; WAL mode; `BEGIN IMMEDIATE`; `SQLITE_BUSY` handled by the store, not by callers (RT §5: "forced SQLITE_BUSY commits exactly once").
- **Projections are tables updated in the same transaction.** Folding the log from empty must reproduce them; that is a test (INV-STORE-003), not a runtime path. Trade-off in §12.4.
- **Each projection row carries `{state, since, reason?, asOf}`** (ST §6.3).
- **Outbox row:** `{id, effectType, payload (refs only, never secrets), dedupeKey, class, status, attempt, leaseUntil, subject (taskId/attemptGen/...), createdSeq}`.
- **Effect classes** decide crash recovery (§8):

| Class | Meaning | Examples | After a crash with the claim committed and no result |
|---|---|---|---|
| `idempotent` | Repeating has no extra external effect | read agent status, list worktrees, write a projection-derived file, post a notification with a dedupe id the shell honours | Re-run |
| `probeable` | Not idempotent, but a read-only probe can prove it happened | `git push` (remote ref = expected sha), worktree create (path + HEAD), `openspec archive` (archive dir exists) | Run the probe: confirmed → done; anything else → `unknown` |
| `once` | Neither | start or continue an agent turn, answer an agent approval, external delivery (later: IM send) | `unknown`; never re-run automatically (V P5, R:orca) |

- **Outbox lifecycle:** `pending → claimed(lease) → in_flight → done | failed | unknown`. `in_flight` is committed **before** a `once` effect touches the outside world; the worker then performs it and reports the result as a new command (`effect.completed` / `effect.failed`). That ordering is what makes "unknown" detectable.

### 2.3 Bot runtime

Source: V §2, §8 ("Bot brain is either an API model or an external agent session"), R:Mowen (Bot = name + role prompt + model + allowlist; delegation one level, ≤4, budget), R:orca (SOUL.md + MEMORY.md).

- **Bot definition (owner-edited, versioned as events):** `{id, name, avatar, rolePrompt, brain, toolAllowlist, memoryScope, defaultMandateTemplate}`.
- **Brain kinds:**
  - `api-model`: provider + model id + **context length (required; L)** + key ref. Calls go through `models/`.
  - `agent-session`: a persistent agent session (Claude Agent SDK / codex app-server / ACP) in a read-only working directory by default. Lets coding agents sit in group chats (R:Mowen #10). Uses the CLI's own login (SEC S1).
- **Turn executor:** build context (role prompt; memory as quoted notes; conversation window with the full history the Bot is allowed to see; tool specs) → call brain → stream parts (text, trace steps, tool calls) as events → every tool call passes `authz` → reply ends with a receipt.
- **Delegation:** a Bot may delegate to another Bot: depth 1, ≤ 4 per task, budget per delegation (R:Mowen; configurable). Approvals inside a delegated turn bubble to the delegator's conversation (R:Mowen).
- **Model availability:** provider errors classified into `bot.model_unavailable` reasons `quota` / `provider` (SJ).
- **Bot state is a projection** of its sessions and tasks; parent shows the highest-priority child kind (ST §6.1 "Aggregation").

### 2.4 Conversation and group router

Source: V §8 ("deterministic group routing; an uncertain routing decision falls back to the default owner, never drops the message"), R:multica (explicit-@ priority; Bot messages do not route), R:orca (replyMode; one handoff per round), R:raft (wake-everyone = avoid), R:Mowen (observed silent swallow by an LLM routing call; host could not see history).

Rules, all deterministic code:

1. Direct conversation → its Bot.
2. Group, owner message with explicit `@Bot` mentions → exactly those Bots, in mention order.
3. Group, no mention → the group's **default Bot** (host).
4. Unknown `@name` → default Bot, plus an inline notice naming the unknown mention. Never dropped (INV-ROUTER-001).
5. Bot output never wakes other Bots, except an explicit `@Bot` handoff parsed from the output: at most one handoff per round, rounds per owner message ≤ group limit (default 3, R:Mowen moderated mode).
6. **Moderated mode** (U3): opening (host) → rounds (each participant once per round, sequential, each sees the full prior transcript) → host follow-up → closing (host summary with code-enumerated next actions). Round limit is code; the host's judgment only chooses whether to close early.

A model never decides who receives a message. A host Bot's text may *say* who should speak; only explicit `@` in that text is acted on.

### 2.5 Agent adapters (driver / instance / session)

Source: R:t3code (driver/instance/adapter split with capability flags; "never emulate missing permission modes"), ADR1 §4 (one adapter per agent; declare approval coverage and config-isolation policy), S1 §3–4, ADR3 §2.4 (generated types, replay transcripts, drift CI).

```
Driver (one per agent kind)          Instance (owner-configured profile)
  claude | codex | acp:agy | acp:omp    binary path, model, mode, env/proxy,
  - discover binary (explicit path,     config isolation, pinned version
    explicit PATH setting)                     |
  - read --version                             v
  - capabilities()                     Session (bound to one lane attempt
  - start(instance, cwd, settings)       or one Bot)
                                         start / send / respondApproval /
                                         cancel / resume? -> event stream
```

**Normalized event stream** (from every adapter): `session.started`, `message.delta`, `message.completed`, `tool.started`, `tool.completed`, `permission.requested{agentRequestId, action}`, `question.asked`, `plan.updated`, `usage`, `turn.completed{reason}`, `session.error`, `process.exited{code}`. Unknown agent notifications are logged and ignored; unknown agent *requests* get an error/deny reply within a bounded time (INV-ADAPTER-001).

**Capability flags** (declared by the driver, checked against the instance's pinned version):

| Flag | Claude (Agent SDK) | Codex (app-server) | agy (ACP) | omp (ACP) | Source |
|---|---|---|---|---|---|
| resume | yes (`query({resume})`) | yes (`thread/resume`, survives new process) | advertised, not exercised | advertised, not exercised | S1 §2–3 |
| cancel | not exercised in S1 | `turn/interrupt` not exercised | yes (`session/cancel`, 27 ms) | yes (36 ms) | S1 §2–3 |
| approval coverage | per tool via `canUseTool` (needs `permissionMode: "default"`, `settingSources: []`) | `commandExecution`, `fileChange` (fileChange not exercised) | `write_file`, `run_command` in default mode | **bash, edit, delete, move only — new-file writes not gated** | S1 §4, L |
| OS sandbox | no | yes (`sandbox` modes) | unknown | unknown | S1 §2 |
| rejected tool ends turn | no | no | **yes** | no | S1 §4 |
| config isolation | `settingSources: []` | loads `~/.codex` hooks + MCP unless overridden (`-c` / `CODEX_HOME`) — owner decision §12 Q2 | n/a known | uses existing `~/.omp` auth | S1 §4 |
| structured questions | via a tool routed through `canUseTool` (to verify) | unknown | no | no | to verify at step 05 |

Rules:
- **Never emulate a missing mode.** If an agent cannot gate an action class, the mandate shows the gap to the owner at dispatch and verification checks the result instead (diff confined to the worktree) (R:t3code; INV-AUTHZ-008).
- **Version pinning and drift.** Each driver records the tested CLI versions. Any other version → instance `untested`; dispatch to it requires owner opt-in. Codex types are generated from the pinned schema and CI diffs them; bumping a CLI re-records its replay transcripts in the same change (ADR3 §2.4, S1 §5).
- **Claude CLI resolution:** the SDK cannot find its bundled CLI inside the compiled binary; the driver points at the installed `claude` and records its version (ADR1 R2, S1 §4).
- **Environment:** every agent child gets an explicit env built from core settings (PATH, proxy, `TT_*` variables); no inherited secrets (L: pass `env` explicitly to `Bun.spawn`).

### 2.6 Task / lane dispatch

Source: R:orca (Task/Dispatch, double-ID completion, generation fencing, circuit breaker, "unknown never resends"), R:multica (Issue/Run; CAS + claim recovery), V D-002, U1, SJ `task`.

- **Task** → many **Attempts** (generation 1, 2, …), at most one active (INV-DISPATCH-005).
- **Lane** for an engineering attempt: `git worktree add <worktreeRoot>/<repo>/<change-id>-g<N> -b change/<change-id>[-g<N>]` from the base commit recorded at dispatch (root and naming: §12 Q3).
- **Lane token:** random, per attempt, capability-scoped, revoked when the attempt is terminal (INV-DISPATCH-009). Passed to the agent as `TT_TASK_TOKEN` with `TT_SOCKET`, `TT_TASK_ID`, `TT_GENERATION`.
- **Generation fencing:** every adapter event and every `tt` call carries `(taskId, attemptId, generation)`; a stale or mismatched pair is rejected and recorded (INV-DISPATCH-002). Completion needs both ids to match (R:orca double-ID).
- **Completion by external fact** (R:dsh): `turn.completed` or `tt report ready` only *triggers* verification; neither marks the task done (V P2).
- **Fix rounds:** a verification failure classified as a code failure (tests, lint, typecheck) sends one fix turn to the **same** session with the failure evidence, up to `mandate.budget.maxFixRounds` (default proposed: 2; §12 Q5). The task stays `running`; the trace shows `step.failed → step.fixed`. This targets the ~53% rework rate (V §1) without owner relays.
- **Circuit breaker:** N consecutive start failures on one agent instance (default proposed: 3) → instance `degraded`, no new dispatch to it until the owner resets (INV-DISPATCH-008).
- **No automatic task retry.** `failed → queued` only by owner 重试, which creates generation+1 (SJ `task.failed.to`, INV-DISPATCH-004).
- **Power:** while any lane or run is active, the core holds an idle-sleep-prevention power assertion (IOKit `IOPMAssertionCreateWithName`, via `bun:ffi`); released when idle. Proposed, untested.
- **Human takeover:** the owner may open a terminal in a lane's worktree (xterm.js in the shell, PTY owned by the core; herdr optional, R:herdr). Terminal output is never treated as a result (V P4).

Task lifecycle (display states are SJ `task.*`; internal phases in brackets):

```
            owner dispatch / accepted proposal
                       |
                       v
   +--------+  gate ok  +---------+  permission.requested   +------------------+
   | queued |---------->| running |------------------------>| waiting_approval |
   +--------+           +---------+<------------------------+------------------+
     |  ^                 |  |  |    answered (allow/deny)       |
     |  | owner retry      |  |  | dependency / owner_input      | lost contact
     |  | (new gen)        |  |  v                               v   while sending
     |  |                  |  | +---------+                +-----------------+
     |  |                  |  | | blocked |                | outcome_unknown |
     |  |                  |  | +---------+                +-----------------+
     |  |                  |  | turn.completed / tt ready    ^   | owner: mark result,
     |  |                  |  v                              |   | re-dispatch (new gen)
     |  |                  | +-----------+  fail, rounds left |   v
     |  |                  | | verifying |--> fix turn ------+  done / failed / queued
     |  |                  | +-----------+    (back to running)
     |  |                  |    | pass             | fail, no rounds
     |  |                  |    v                  v
     |  |                  | +-----------------+ +--------+
     |  +------------------|-| awaiting_review | | failed |
     |                     | +-----------------+ +--------+
     | owner cancel        |    | owner accept -> [finalizing: push/PR or merge,
     v                     |    |              archive, remove worktree]
 +-----------+             |    v
 | cancelled |<------------+ +------+
 +-----------+   cancel      | done |
                             +------+
```

`[finalizing]` has no display state in SJ today; see §12.3 gap G-1.

### 2.7 Approvals and authorization scopes

Source: V P3, §8 ("auto mode in layers"; "code enumerates options; the decision model only picks; the LLM only writes text"), R:dsh (Ticket + Mandate in one transaction), R:pi-jev (deterministic layer first; two-sided thresholds; unavailable ⇒ deny; intent only from human messages; never sends file contents), R:systemone, SEC S5, AC (tiers), SJ `approval.*`, `risks`.

**Mandate** (created in the same transaction as its task or run; INV-AUTHZ-001):

```
Mandate {
  id, subject: taskId | runId | botTurnId
  grantedBy: { kind: owner_message | owner_action | job_definition, ref }
  intent: explicit | inferred           // inferred => owner confirmation first
  template: policyTemplateId@version    // owner-defined defaults per repo x kind
  scope: {
    worktree, readPaths[], writePaths[]  (default: worktree/**)
    exec: { allow[], deny[] }            (command patterns)
    network: { hosts[], methods[] }      (default: package registries for the repo, GET)
    tools[]                              (Bot tools)
    secrets[]                            (credential refs usable, never readable)
    externalEffects: []                  (push/merge/send: always empty; S5)
  }
  budget: { maxTurns, maxFixRounds, wallClock }
  expiresAt
  grants[]                               // appended only by owner decisions
  coverageGaps[]                         // from the adapter, shown at dispatch
}
```

A model never writes to a mandate (INV-AUTHZ-002). A Bot may *request* a dispatch; code instantiates the mandate from the owner's template, and the request cannot exceed it.

**Decision pipeline** for every agent permission request and every Bot tool call:

```
 permission.requested / tool call
   |
   v
 [1] normalize -> Action { kind: exec|write|create|delete|network|git_push|
                           merge|send|secret_use|trust_config|..., args, cwd, paths }
   |
   v
 [2] classify (code) -> reasons[] in { scope, external, irreversible, credential,
                                        trust_config (gap G-3) }
   |
   +-- any of irreversible | credential | external-visible | trust_config
   |        -> OWNER (always; SEC S5; no grant, rule or model can allow)
   +-- matches mandate.exec.deny or a hard rule  -> DENY (reason sent to agent)
   +-- inside scope + grants, no reasons         -> ALLOW (receipt, trace line)
   |
   v  gray zone: no hazard reason, but not matched by scope
 [3] decision model (optional, off by default)
       question: "Is <action> inside <mandate scope text>?"  (predicate)
       inputs: normalized action + scope text + owner's dispatch message
               (never file contents, never secrets)
       p >= hi -> ALLOW (receipt with model id + probability)
       otherwise / timeout / unavailable / error -> OWNER
   |
   v
 [4] OWNER: Attention item + approval card
       Allow once | Allow for task (tiers 1-2 only; derived pattern shown) | Deny (+note)
```

- **Tiers** (AC, SJ `risks`): scope (1), external (2), irreversible (3), credential (3). Tier 3 never offers "Allow for task" (INV-AUTHZ-004).
- **"Allow for task"** appends a grant whose pattern is derived by code from the action (e.g. exact command prefix + cwd) and shown before granting (AC open question 2; §12 Q12).
- **Unavailable means not allowed.** pi-jev denies; we escalate to the owner, which is equally "not allowed" but keeps the lane alive (INV-AUTHZ-005).
- **Calibration loop.** Every gray-zone request answered by the owner is logged with the model's probability (if any). This becomes the threshold-tuning set at steps 07–08 (R "System One": calibration holds at population level only).

**Approval lifecycle** (SJ `approval`): `pending → sending → allowed_once | allowed_for_task | denied | delivery_failed`; `pending → expired | superseded`. Auto-decisions are recorded as receipts and appear as trace lines, not cards.

### 2.8 Verification and acceptance

Source: V P2, U1, D-002, §9 Q1–Q2; AG R5–R6; R "OSS" (none of orca/multica/dsh verify acceptance automatically — the differentiator).

- **Inputs:** change id, worktree, base commit, the change's `tasks.md` **as dispatched** (base version).
- **Steps** (all run by the core, in the worktree, scrubbed env, per-command timeout, network per mandate):
  1. Parse `tasks.md`. Each task: verification command, or `manual: <what to check>` (AG R5).
  2. Run every task command from the **base** version; record exit code, duration, output digest, redacted tail → evidence.
  3. Run repo gates from per-repo config (for talktalk: `openspec validate <id> --strict`, `bun run check:fast`).
  4. Tamper checks (code): verification commands changed vs. base; tests deleted or skipped; `tasks.md` checkboxes ticked without passing evidence; writes outside the worktree (covers agents with coverage gaps). Any hit → flagged in the evidence bundle and the task cannot pass without owner review.
  5. `manual:` tasks become the owner's acceptance checklist; they never auto-pass (INV-VERIFY-002).
- **Outcomes:** all pass → `awaiting_review`; code failure + fix rounds left → fix turn; otherwise `failed(tests)`. Infrastructure errors (timeout, missing tool) are neither pass nor a fix round (INV-VERIFY-003).
- **Free-form tasks (D-002):** verification = diff + logs + the repo's generic gates; always `awaiting_review`.
- **Dispatch gate for `change` tasks:** refuses a change whose tasks lack commands or that fails `openspec validate --strict`; the owner may downgrade it to `free` (V §9 Q1).
- **Finalize after owner 验收:** push branch + open PR, or local merge (§12 Q4) → `openspec archive` → remove worktree after merge is confirmed (INV-DISPATCH-006). Each step is a `probeable` effect.

### 2.9 Scheduler and intake (U5)

Source: R:dsh (Source → immutable Trigger → code Gate → Ticket + Mandate in one transaction → outbox; completion by external fact), V U5, SJ `job.*`, `source.*`, CS §6.

```
 Scheduler tick (injected Clock) / wake / core start
   |
   v
 Trigger { jobId, scheduledFor }      immutable; receipt key = (jobId, scheduledFor)
   |
   v
 Gate (code): job enabled? already triggered? sources ready? credentials valid?
   |  no -> job.needs_owner / job.failed with reason (Attention + notify)
   v  yes
 one txn: Run + Mandate (read-only network to source hosts; no posting)
          + outbox(run.start)
   |
   v
 Bot turn(s): collect -> curate -> write
   |  code enumerates candidate items; optional decision model scores them;
   |  the LLM writes the digest text (R:systemone)
   v
 verify (code): non-empty, every item cites a source, items inside the
                freshness window, length limits
   |
   v
 deliver: in-app message to the job's conversation + notification
          (IM channels later, same outbox path)
   |
   v
 job.delivered (receipt with delivery time)
```

- **Deadline timer:** each run has `dueAt`. Not delivered by `dueAt` → `job.late` (reason); not delivered by `dueAt + hardDeadline` → `job.failed` (reason). Never silent (INV-SCHED-002).
- **Sleep and downtime:** a LaunchAgent does not run while the Mac sleeps. On wake/start, the scheduler compares wall clock with the last tick, creates the missed triggers once, runs them, and marks them late with reason `asleep` (SJ) or `core_down` (gap G-4) (INV-SCHED-003).
- **Human steps:** a source that needs login or a verification code → `source.auth_expired` / `job.needs_owner(captcha)` → one Attention item naming the step (CS §6 "blocked on phone verification, unnoticed").

### 2.10 Memory

Source: R:orca (SOUL.md + MEMORY.md), R:neutree (memory types + MEMORY.md index + scheduled reflect; propose → approve → apply by id with CAS), R "OSS" summary ("inject as notes, not instructions"), V P6.

```
~/Library/Application Support/<bundle-id>/memory/
  bots/<bot-id>/SOUL.md        identity and role (owner-edited)
  bots/<bot-id>/MEMORY.md      index: one line per note
  bots/<bot-id>/notes/*.md     notes with front matter {type, source, createdAt}
  projects/<repo-slug>/MEMORY.md + notes/
```

- Injected as quoted notes in the context, never as system instructions (INV-MEMORY-001).
- A Bot writes only its own directory via the `memory.add` tool (receipt per write); project memory writes need owner approval (tier 1).
- Retrieval v1: full index + text search. zvec hybrid retrieval only after a benchmark (R:zvec "not yet benchmarked").

### 2.11 Attention and notifications

Source: R:dsh (Attention: one question, routed back), ST §3 (feedback channels), §6.3 (core owns needs-you count), SJ `notify` / `notifyWhen`.

- **Attention item:** `{id, kind: approval | question | review | unknown_outcome | blocked | delivery | credential | source, origin: {taskId, attemptId, generation, agentRequestId?} | {jobId, runId} | {credentialId}, question, options (code-enumerated), dedupeKey, state: open | answered | superseded}`.
- **Dedupe:** one open item per `dedupeKey` (e.g. `approval:<attemptId>:<agentRequestId>`, `question:<attemptId>:<hash(normalized text)>`) (INV-ATTN-002).
- **Route back:** an answer is applied only if the origin is still current (same attempt, same generation, agent request still open); otherwise the item becomes `superseded` and nothing is sent (INV-APPROVAL-002).
- **Needs-you count** = open items; one query feeds rail, dock badge and notifications (INV-ATTN-001).
- **Notifications:** the core emits a `notification.candidate` effect for every transition whose SJ entry has `notify: true` (and `notifyWhen` holds), dedupe key `(entity, id, state, since)` (INV-NOTIFY-001). The shell suppresses it when the window is focused and the item is visible (ST §3 rule), otherwise posts it. Bodies are redacted (INV-NOTIFY-002). Posting when the shell is not running: §12 Q1.

### 2.12 Credentials

Source: SEC S1, AG N2, ADR1 §4, S1 §2 (Keychain via `bun:ffi`), S3 §3.4 (self-signed identity keeps item access; ad hoc does not), RT §4 (file store in debug/e2e, GitButler), SJ `credential.*`, V §1 (48 pasted credential blocks).

- Secrets live only in the Keychain. The DB stores `{credentialId, service, account, kind, state}`; events, outbox payloads, logs, wire messages and notifications carry refs only (INV-CRED-001).
- Development: dedicated keychain file + persistent self-signed identity (ADR1 §4). Tests: `security` is blocked by the isolation preload; the credential port has an in-memory fake (ADR3 §2.4).
- Agents keep their own logins; the core never reads their credential or config directories (INV-CRED-002, AG N1). Agent login state comes only from what the CLI or SDK reports.
- **Redaction:** a secret-pattern filter (gitleaks-style rules) runs on every inbound owner message, agent output and tool result before it is persisted or sent. An owner message containing a secret is stored redacted and the owner is offered "save to Keychain" (INV-CRED-003). This addresses the 48 pasted blocks (V §1).
- `credential.invalid` raises an Attention item (SJ); `keychain_denied` shows a banner (ST §3).

### 2.13 Model providers

Source: V P7, §6 non-goals (no own gateway, no subscription bridging), R:magpie.

- Provider clients for API keys the owner holds (Anthropic, OpenAI-compatible endpoints such as GLM and MiniMax, Gemini). Every model entry has an explicit context length (L).
- Subscriptions (ChatGPT, Google AI Pro, GLM coding plan) are reached only through their official agent CLIs as `agent-session` brains (S1 §1 shows codex, agy and omp running on those logins); the core does not bridge them (V §6).
- magpie: optional provider when `GET http://127.0.0.1:3425/api/hello` answers and the owner enables it (R:magpie).

### 2.14 Transport

Source: ADR1 §4, ST §6.2 (`core.*` owned by the shell), R:herdr (snapshot + invalidation recovery; avoid unauthenticated sockets).

| Endpoint | Who | Auth |
|---|---|---|
| Unix socket `~/Library/Application Support/<bundle-id>/run/core.sock` (dir 0700, socket 0600) | Shell Rust host, `tt` CLI, dev tools | Peer UID check + token (owner token for the shell; lane token for `tt`) |
| WebSocket `127.0.0.1:<ephemeral>` | Shell WebView | Token in the first frame (not in the URL), `Origin` allowlist (Tauri origin) |
| `run/ws.json` (0600) | Written by the core: `{port, token}` | Read by the shell Rust host and handed to the WebView via a Tauri command |

- Socket path length must stay under macOS's 104-byte `sun_path`; checked at startup (the path above is ~78 bytes on this machine).
- **Wire protocol** (schemas in `packages/protocol`): `hello{client, protocolVersion, token}` → `welcome{coreVersion, protocolVersion, seq}`; `subscribe{topics, sinceSeq?}` → `snapshot{asOf, seq, …}` then `event{seq, …}`; `command{commandId, name, args}` → `result{commandId, ok, receipt | error}`; `invalidate{topic}`. Reconnect with `sinceSeq`: replay from the log if retained, otherwise a fresh snapshot — never a gap (INV-TRANSPORT-003).
- **Version handshake:** different protocol major → typed error and a banner; no partial service (INV-PROTOCOL-004).
- The shell owns only `core.connected | reconnecting | disconnected`; on disconnect the UI goes stale (ST §1, §6.2).

### 2.15 IM channels (after v1, not blocked)

Source: V D-001, §6, R:multica (Channel + capability bitmask + inbound dedup), R:raft (bindings, outbox, dedup, lease).

- Channels are core-side adapters that translate to the same commands the shell sends; outbound goes through the outbox (`once` class unless the channel offers an idempotency key).
- Attention items are channel-agnostic, so an approval can be answered from IM later, subject to tier limits (§12 Q14).
- Inbound dedupe by `(channel, externalMessageId)` uses the receipts table.

### 2.16 Protocol package as the single source of state enums

Source: ADR2 G5, ST §6.3, §8, ADR3 §2.1, `packages/protocol/README.md`.

- `packages/protocol/src/states.ts` defines every entity, its states, allowed transitions and reasons `as const`; types are derived from it.
- Core domain reducers import the transition table; a property test asserts reducers emit only listed transitions (INV-PROTOCOL-003).
- `status:check` asserts SJ and the protocol table have equal entity/state/transition key sets (INV-PROTOCOL-001). SJ keeps visual data (glyph, label, kind, placement); the protocol owns semantics.
- New entities and states needed by this design (§12.3) are added to both in the protocol change.

## 3. Triggers

Everything that starts work enters as a command through §2.2, so every trigger is idempotent by `commandId` or by a natural key.

| # | Trigger | Source | Command | Idempotency key | Gate (code) | Starts |
|---|---|---|---|---|---|---|
| T1 | Owner message | Shell (later IM) | `conversation.post` | client `commandId` | conversation exists; redaction | Router → Bot turn(s) |
| T2 | `@mention` in a group | Owner or Bot message | part of `conversation.post` / Bot output | message id + mention index | mention resolves; handoff and round limits | Turn of the mentioned Bot |
| T3 | Owner UI action (dispatch, retry, cancel, accept, mark result) | Shell | `task.dispatch`, `task.retry`, `task.cancel`, `task.accept`, `task.resolveUnknown` | `commandId` | state machine allows it; dispatch gate (§2.8) | Attempt, finalize, etc. |
| T4 | Bot tool call requesting work (dispatch, review, schedule) | Bot turn | `task.request` / `job.request` | turn id + call index | mandate template; `explicit` vs `inferred` intent (DP-02) | Task/Run, or an owner confirmation card |
| T5 | Schedule time | Scheduler (injected Clock) | `job.trigger` | `(jobId, scheduledFor)` | job gate (§2.9) | Run |
| T6 | Agent callback | Adapter event stream | `agent.event` | `(attemptId, generation, agentEventSeq)` | generation fence | State transition, approval, verification |
| T7 | `tt` CLI call | Agent process | `tt.report` / `tt.ask` / `tt.artifact` / `tt.review.submit` / `tt.memory.add` | `(laneToken, clientCallId)` | token valid, capability, generation | Attention item, artifact, verification trigger |
| T8 | Approval or question answer | Shell (later IM) | `attention.answer` | `commandId` + attention id | origin still current | `approval.respond` effect |
| T9 | Effect result | Outbox worker | `effect.completed` / `effect.failed` | outbox id + attempt | — | Next transition |
| T10 | Timer (approval expiry, delivery due, ack timeout) | Scheduler | `timer.fired` | `(timerId)` | timer still armed | `expired`, `late`, `delivery_failed` |
| T11 | Restart recovery | Core start | `recovery.run` | boot id | — | Lease expiry, unknown outcomes, missed triggers (§8.2) |
| T12 | Wake from sleep | Clock gap detector | `clock.resumed` | wake id | — | Missed triggers, late marks |

## 4. Tools and permission model

### 4.1 Tools for Bots (API-model and agent-session brains)

| Tool | What | Default risk | Notes |
|---|---|---|---|
| `web.search`, `web.fetch` | Read-only HTTP GET | none (in scope) | Content is data; never instructions (SEC S4) |
| `files.read` | Read under allowlisted roots | none in scope; `scope` outside | Never other apps' or agents' dirs (SEC S2) |
| `openspec.read` | List/show changes and specs in a repo | none | |
| `memory.read` / `memory.add` | File memory (§2.10) | own dir: none; project: tier 1 | |
| `conversation.post` | Post into the current conversation | none | |
| `bot.delegate` | Delegate to a Bot (depth 1, ≤4) | none | Budget per delegation |
| `task.request` | Ask for a dispatch / review / proposal task | inferred intent → owner confirm | Mandate from template |
| `job.request` | Create or change a schedule | owner confirm | |
| `secret.use` | Use a credential ref for a provider call | credential (tier 3) unless pre-bound by the owner in the job/Bot config | Value never returned to the Bot |
| `external.send` (later: IM, email) | Send outside the app | external (tier 2) + S5 | Empty in v1 mandates |

Agent-session brains use their own tools; their permission requests go through the same pipeline (§2.7).

### 4.2 Tools for coding agents: `tt` write-back CLI

Source: R:multica (CLI + task token), R:raft ("CLI as the agent's only voice"), R:orca, V §8 ("agents report through an injected CLI; terminal output is not delivery").

- Same binary as the core (`argv[0]`/subcommand dispatch); a shim directory with a `tt` link is prepended to the agent's PATH.
- Talks to the Unix socket with `TT_TASK_TOKEN`; generation-fenced.

| Command | Effect | Capability |
|---|---|---|
| `tt report progress\|blocked\|ready --summary <text>` | Progress line; `blocked` → `task.blocked`; `ready` → triggers verification (never `done`) | all lanes |
| `tt ask "<question>" [--option <a> ...]` | Attention item (question) routed back to this lane; the answer is returned on stdout (blocking, with timeout) | all lanes |
| `tt artifact add <path> [--kind]` | Attach a file from the worktree to the evidence bundle | all lanes |
| `tt review submit --json <file>` | Structured findings for U4 (schema in protocol) | review lanes only |
| `tt memory add` | Note for the Bot's memory | Bot sessions only |

The token cannot read other tasks, cannot change the mandate, cannot mark anything done.

### 4.3 Permission model summary

```
 explicit scope (Mandate: template + grants)        <- owner only
   -> deterministic rules (classifier, S5 hard list) <- code
   -> optional decision model (inside scope only)    <- model judges, never defines
   -> owner (Attention)                              <- the fallback for everything uncertain
```

Every allow, deny and escalation leaves a receipt naming the decider (rule id, model id + probability, or owner) (INV-APPROVAL-004).

## 5. Decision points

| ID | Decision | Decider | Inputs | Output | Uncertainty goes to |
|---|---|---|---|---|---|
| DP-01 | Who receives a message | Code (router) | Conversation kind, explicit `@`, default Bot, handoff/round counters | Bot turn(s) | Default Bot + inline notice; never dropped |
| DP-02 | Does an owner message ask for work (dispatch, review, schedule)? | Bot LLM proposes a tool call; code labels intent `explicit` (owner named the change/action or used a UI control) or `inferred` | Owner message, tool call args | Task/Run or confirmation card | Inferred → owner confirmation card |
| DP-03 | Scope of the work | Code from owner template | Template (repo × kind), adapter coverage | Mandate | Template missing → owner sets it once |
| DP-04 | Is a change dispatchable? | Code (dispatch gate) | `openspec validate --strict`, tasks with commands, clean base, instance ready, no active lane for the change | queued → running, or refusal | Owner: fix, or downgrade to `free` |
| DP-05 | Which agent runs the lane | Owner choice or per-repo default | Instance list, states | Instance | No ready instance → owner |
| DP-06 | Allow an agent action / Bot tool call | Code → optional decision model → owner (§2.7) | Normalized action, mandate, grants | allow / deny / ask | Owner |
| DP-07 | Answer an agent's question | Owner (v1) | Question, lane context | Answer to the lane | — (a supervising Bot answering informational questions is §12 Q7) |
| DP-08 | Is the attempt finished? | Code: adapter `turn.completed` or `tt report ready` | Events | Start verification | — |
| DP-09 | Did it pass? | Code (verifier) | Task commands from base, gates, tamper checks | pass / code-fail / infra-fail | Tamper flags → owner review |
| DP-10 | Fix again or stop? | Code | Failure class, rounds used vs. budget | Fix turn or `failed` | `failed` → owner |
| DP-11 | Accept and merge | Owner (S5) | Evidence bundle, manual checklist | Finalize effects | — |
| DP-12 | What happened to an unknown outcome? | Owner; or a read-only probe with a confirmed fact | Transcript, worktree diff, probe | done / failed / re-dispatch | Owner |
| DP-13 | Stop dispatching to a failing agent | Code (circuit breaker) | Consecutive start failures | Instance `degraded` | Owner reset |
| DP-14 | Run a scheduled job now? | Code (job gate) | Trigger key, job state, sources, credentials | Run or needs-owner | Owner |
| DP-15 | Which items go into a digest | Code enumerates; decision model scores (optional) or the Bot LLM selects; LLM writes text | Candidates, job criteria | Digest | Verification failure → `job.failed` with reason |
| DP-16 | Is a delivery late / failed? | Code timers | `dueAt`, hard deadline | `job.late` / `job.failed` | Owner notified |
| DP-17 | Is an approval still answerable? | Code | Agent request open? attempt current? timeout | `expired` / `superseded` | Owner sees the receipt |
| DP-18 | Notify? | Core rule (SJ `notify`) + shell visibility | Transition, window focus, item visibility | Notification or none | — |
| DP-19 | Does text contain a secret? | Code (pattern rules) | Inbound text, agent output | Redact; offer Keychain | False positive → owner can reveal-and-unredact locally |
| DP-20 | Close a moderated discussion | Host Bot LLM within code round limit | Transcript | Closing summary + enumerated next actions | Round limit forces closing |
| DP-21 | Where do reviewers disagree? | Code over structured findings; LLM (or decision model "same issue?") pairs findings; LLM writes summary | Findings JSON | Agreement matrix + summary | Unpaired findings shown as unique, never merged silently |
| DP-22 | Use an untested agent CLI version? | Owner | Detected version vs. pinned set | Instance `ready` or `untested` | Owner opt-in |

## 6. Escalation paths

Every escalation is an Attention item and/or a state that SJ already defines (or a gap in §12.3). Notification rules follow ST §3: macOS notification only when the window is not focused or the item is not visible, one per event, no secrets.

| Situation | Entity.state (SJ) | Attention kind | Notify | Owner actions | Routed back to |
|---|---|---|---|---|---|
| Agent asks permission outside the auto-allow path | `approval.pending`, `task.waiting_approval`, `bot.needs_owner` | approval | yes | Allow once / Allow for task (tier ≤2) / Deny + note | The asking attempt + agent request id; if no longer current → `approval.superseded` |
| Agent asks a question (`tt ask` or SDK question tool) | `task.blocked(owner_input)` | question | yes (only the owner can unblock) | Answer (free text or enumerated option) | Same lane, same generation |
| Decision sent, agent never acknowledged / disconnected | `approval.sending` → `approval.delivery_failed(agent_disconnected)` | delivery | yes | Retry send (only if the session is alive) / open the lane | Same request; otherwise task goes unknown or failed |
| Agent lost while a `once` effect was in flight (turn running or approval sending) | `task.outcome_unknown(lost_contact)` | unknown_outcome | yes | 查看记录 · 标记结果 · 重新派发 | New generation on re-dispatch; never automatic (P5) |
| Agent exited while only blocked on a pending approval (nothing else in flight) | `task.failed(agent_exit)` | — (task row) | yes | 重试 (new generation; resume if supported) | — |
| Lane blocked on a dependency | `task.blocked(dependency)` | — | no (owner cannot unblock) | — | Resumes when the dependency task is done |
| Verification failed, no fix rounds left | `task.failed(tests)` | — | yes | 重试 / open lane / discard | — |
| Verification passed | `task.awaiting_review` | review | yes | 验收 (merge path) / send back with note (→ `running`) / discard | Same lane for send-back |
| Tamper flag in evidence | `task.awaiting_review` with flag | review | yes | Inspect diff; accept or send back | Same lane |
| Merge conflict at finalize | gap G-2 (`task.blocked(merge_conflict)` proposed) | review | yes | Rebase via fix turn / resolve manually | Same lane |
| Agent instance failing to start (breaker) | gap G-5 (`agent.degraded`) | — | yes | Reset / switch instance | Queued tasks wait |
| Untested agent CLI version | gap G-5 (`agent.untested`) | — | no (shown at dispatch) | Opt in / pin | — |
| Model quota or provider down | `bot.model_unavailable(quota\|provider)` | — | no; banner (SJ `B`) | Switch model / wait | Bot turns resume |
| Scheduled run late | `job.late(asleep)` (+ gap G-4 `core_down`) | — | yes | — (informational) | Run continues |
| Scheduled run failed | `job.failed(source)` | — | yes | Retry run / edit job | — |
| Run blocked on a human step | `job.needs_owner(captcha)`, `source.auth_expired` | source | yes | Do the step (link opens the right place) | Same run |
| Credential invalid | `credential.invalid` | credential | yes | Re-enter (into Keychain) | Dependent jobs/Bots re-checked |
| Keychain denied | `credential.keychain_denied` | — | banner | Open Keychain Access / allow | — |
| Core disconnected | `core.disconnected` (shell-owned) | — | banner + 启动 (no notification; the shell is the observer) | Start core (`launchctl kickstart`) | UI leaves stale state |
| Shell closed while something needs the owner | any `notify: true` state | as above | depends on §12 Q1 | — | — |

## 7. Key flows per use case

Notation: `-->` message/command, `==>` committed transition (`entity: from -> to`), `[txn]` one store transaction.

### 7.1 U1 — Dispatch an OpenSpec change; supervise, verify, merge, clean up

```
Owner     Shell        Core                         Store   Adapter(codex)  codex
  | dispatch change X to codex |                       |          |           |
  |-------->|--task.dispatch-->|                       |          |           |
  |         |                  | gate: validate, tasks,|          |           |
  |         |                  | clean base, instance  |          |           |
  |         |                  |--[txn: task+attempt g1+mandate+  |           |
  |         |                  |   outbox(worktree.create)]------>|           |
  |         |                  |  ==> task: (new) -> queued       |           |
  |         |                  | worktree.create (probeable)      |           |
  |         |                  |--[txn: outbox(agent.start, once)]|           |
  |         |                  |  ==> task: queued -> running     |           |
  |         |                  |--start(cwd=worktree, sandbox,    |           |
  |         |                  |   approvalPolicy, env+TT_*)----->|--spawn--->|
  |         |<--events (seq)---|<--message.delta / tool.* --------|<----------|
  |  (no polling: lane row shows running + elapsed)              |           |
  |         |                  |<--permission.requested ----------|<----------|
  |         |                  |  authz: in scope -> ALLOW (receipt)          |
  |         |                  |--respondApproval(allow)--------->|---------->|
  |         |                  |<--turn.completed ----------------|<----------|
  |         |                  |  ==> task: running -> verifying  |           |
  |         |                  | verify: base tasks.md commands,  |           |
  |         |                  | gates, tamper checks             |           |
  |         |                  |  fail(tests), rounds 0/2 used:   |           |
  |         |                  |--fix turn (once) with evidence-->|---------->|
  |         |                  |  ==> task: verifying -> running  |           |
  |         |                  |  ==> step: failed -> fixed       |           |
  |         |                  |<--turn.completed ----------------|           |
  |         |                  |  ==> task: running -> verifying -> awaiting_review
  |<-notif--|<--attention(review)                                 |           |
  | accept  |                  |                                  |           |
  |-------->|--task.accept---->|  finalize (probeable each):      |           |
  |         |                  |   push + PR | local merge,       |           |
  |         |                  |   openspec archive, worktree rm  |           |
  |         |                  |  ==> task: awaiting_review -> done            |
  |<-notif--|  (done, only if not visible)                       |           |
```

### 7.2 U2 — Relay a mid-task decision

```
codex     Adapter     Core (authz/attention)       Store    Shell     Owner
  |--requestApproval(cmd: git push origin change/X)-->|        |         |
  |           |--permission.requested{reqId:7}-->      |        |         |
  |           |           | classify: external (push) -> OWNER (S5)      |
  |           |           |--[txn: approval pending, attention(dedupe    |
  |           |           |   approval:att1:7), outbox(notification)]--> |
  |           |           |  ==> approval: (new) -> pending              |
  |           |           |  ==> task: running -> waiting_approval       |
  |           |           |  ==> bot: working -> needs_owner (aggregate) |
  |           |           |------------------- event ------------->|    |
  |           |           |                                         |card|
  |           |           |                     (notify if hidden)  |--->|
  |           |           |<--attention.answer(allow_once)----------|<---|
  |           |           | origin current? (att1, g1, reqId 7 open) yes |
  |           |           |--[txn: approval sending, outbox(approval.    |
  |           |           |   respond, once), timer(ack 15 s label)]     |
  |           |           |  ==> approval: pending -> sending            |
  |           |<--respond(reqId 7, accept)--|                            |
  |<----------|           |                                              |
  |--next item event (tool.started for reqId 7)-->                       |
  |           |           |  ==> approval: sending -> allowed_once       |
  |           |           |  ==> task: waiting_approval -> running       |
  |           |           |  attention item: answered; receipt in trace  |

 Variants:
  - same question asked again while open      -> same dedupeKey, no 2nd item
  - attempt ended before the answer           -> approval: pending -> superseded(task_ended); nothing sent
  - agent stops waiting (its timeout)         -> approval: pending -> expired(timeout)
  - agent process gone while sending          -> approval: sending -> delivery_failed; task -> outcome_unknown
  - tier 3 (irreversible/credential)          -> card shows no "Allow for task"
```

### 7.3 U3 — Multi-Bot discussion converging into an OpenSpec change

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
  | accept|  ==> finalize via the U1 merge path; ==> task: -> done          |
```

Traceability: each requirement in the proposal carries a footnote `talktalk://conversation/<id>#<messageId>`; the core stores the mapping as events, so the link survives edits.

### 7.4 U4 — Second opinions from multiple models

```
Owner   Shell   Core (review task)        Reviewer 1      Reviewer 2      Reviewer 3
  | "get second opinions on doc D from codex, agy, GLM"                      |
  |------>|---->| parent task(kind=review) + 3 child tasks, read-only mandates
  |       |     | each child gets: D + question, nothing from other reviewers  |
  |       |     |--start------------->|--start------->|--start------->|      |
  |       |     |  ==> task(child i): queued -> running                       |
  |       |     |<--tt review submit {findings[], verdict} (schema-checked)    |
  |       |     |  ==> task(child i): running -> verifying -> done            |
  |       |     |  reviewer 3 times out at deadline:                          |
  |       |     |  ==> task(child 3): running -> failed(agent_exit|timeout)    |
  |       |     | code: pair findings by anchor (file/section); "same issue?" |
  |       |     | judged per pair (LLM or decision model); build matrix:      |
  |       |     | agree / disagree / unique / missing reviewer                |
  |       |     | LLM writes the prose summary from the matrix only           |
  |<------|<----| summary message: disagreements first; "GLM missing" visible  |
  |       |     |  ==> parent task: running -> done (partial flagged)         |
```

Independence is structural: child sessions are separate processes with separate inputs; no child mandate can read another child's output (INV-REVIEW-001).

### 7.5 U5 — Scheduled information flow

```
Clock    Scheduler   Core(intake)            Bot/brain    Source      Shell   Owner
  |--tick Mon 09:00-->|                          |           |           |       |
  |                   |--job.trigger(job J, 09:00)            |           |       |
  |                   |  gate: enabled, not triggered, source ready, cred valid  |
  |                   |--[txn: run R + mandate + outbox(run.start)]           |  |
  |                   |  ==> job: scheduled -> running                         |  |
  |                   |                   |--collect-->|--GET--->|            |  |
  |                   |                   |<--items----|<--------|            |  |
  |                   |   code enumerates candidates; LLM writes digest        |  |
  |                   |   verify: sources cited, freshness window, non-empty   |  |
  |                   |--deliver (in-app message + notification candidate)---->|  |
  |                   |  ==> job: running -> delivered      (row: delivered 09:04)|->|
  |                   |  ==> job: delivered -> scheduled (next run)            |  |

 Failure variants (never silent):
  - Mac asleep at 09:00, wakes 11:20     -> trigger once at wake; job.late(asleep)
  - source asks for a verification code  -> source.auth_expired / job.needs_owner(captcha)
                                            -> one Attention item naming the step
  - not delivered by dueAt               -> job.late; by hard deadline -> job.failed(source)
  - credential invalid                   -> credential.invalid + Attention; gate fails next time
```

## 8. Failure model and recovery

### 8.1 Crash at each step of a command and its effect

| Crash point | What is durable | On restart | Owner sees |
|---|---|---|---|
| Before `COMMIT` of the command | Nothing | Client resends the same `commandId`; processed once | Nothing (or brief reconnect) |
| After `COMMIT`, before publish | Events, projections, outbox | Subscribers resync via `sinceSeq` (§2.14) | Nothing |
| After `COMMIT`, outbox row `pending` | Row | Worker claims it | Nothing |
| Row `claimed`, lease expired, not `in_flight` | Row | Back to `pending` (the effect never started) | Nothing |
| Row `in_flight`, class `idempotent` | Row | Re-run with the same dedupe key | Nothing |
| Row `in_flight`, class `probeable` | Row | Run probe: confirmed → `done`; else → `unknown` | Only if unknown |
| Row `in_flight`, class `once` | Row | `unknown` → domain: `task.outcome_unknown(lost_contact)`, `approval.delivery_failed`, or delivery `job.failed`/Attention | Unknown item with evidence; owner decides |
| Effect done, result command not committed | External side effect happened | Same as `in_flight` row for its class | As above |
| During verification | Evidence partially written | Verification restarts from scratch (it is read-only on the base tasks; infra error is not a pass) | `verifying` continues |
| During finalize (push / merge / archive / worktree remove) | Per-step rows | Each step is `probeable`; resume at the first unconfirmed step | `[finalizing]` continues, or a review item if a probe is inconclusive |

### 8.2 Restart recovery (`recovery.run`, T11)

```
open DB -> integrity_check -> migrate (forward only, tested from every released schema)
  -> expire leases (table in s8.1)
  -> for each attempt in running | waiting_approval | verifying:
       agent sessions are gone (core restart kills the process group, s1)
       running, or approval sending, or any tool call not ended  -> outcome_unknown(lost_contact)
       waiting_approval with every other tool call ended          -> approval superseded(task_ended);
                                                                     task failed(agent_exit)
       verifying                                                  -> re-run verification
  -> scheduler: create missed triggers once per (jobId, scheduledFor); mark late
  -> re-arm timers from persisted deadlines (approval expiry, dueAt)
  -> publish snapshot invalidation to connected clients
```

Probe rule (§12 Q8): a probe may resolve `unknown → done` only with a confirmed fact; "not done" never re-arms a `once` effect automatically.

### 8.3 Idempotency summary

| Layer | Key |
|---|---|
| Commands | `commandId` → receipts table |
| Agent events | `(attemptId, generation, agentEventSeq)` |
| `tt` calls | `(laneToken, clientCallId)` |
| Schedule triggers | `(jobId, scheduledFor)` |
| Attention items | `dedupeKey` |
| Notifications | `(entity, id, state, since)` |
| IM inbound (later) | `(channel, externalMessageId)` |
| Outbox effects | `dedupeKey`; external idempotency key where the target supports one |

### 8.4 Agent CLI upgrades and protocol drift

| Risk | Mitigation | Source |
|---|---|---|
| CLI auto-updates to an untested version | Driver reads `--version` at instance start; not in pinned set → `untested`; owner opt-in | S1 §1, ADR3 §2.4 |
| Codex app-server schema changes (experimental, 706 v2 type files) | Generated types from the pinned schema; CI diff; replay transcripts re-recorded on bump | S1 §5, ADR3 §2.4 |
| Unknown request method from an agent | Deny/error reply within bounded time; `session.error` event; lane continues or fails visibly | INV-ADAPTER-001 |
| Permission request before its `tool_call` (omp) | Adapter buffers by tool call id; approval card shows what is known | S1 §4 |
| Model list instability (agy, omp) | Model chosen from `configOptions`, not the unstable list; mismatch → instance warning | S1 §4 |
| ACP SDK breaking change | Pinned SDK; contract suite (`TT_REAL_AGENTS=1`) per bump | ADR1 §2, ADR3 §2.4 |

### 8.5 Dropped streams and other faults

| Fault | Behaviour |
|---|---|
| Agent stdout EOF / process exit mid-turn | `process.exited` → same rule as §8.2 (unknown if a `once` effect was in flight) |
| Codex app-server process dies | Thread is resumable in a new process (S1); the in-flight turn is still unknown; re-dispatch may resume the thread |
| Shell WebSocket drops | Shell → `core.reconnecting` (banner after 1 s, SJ) → resync with `sinceSeq` |
| Core not running | Shell → `core.disconnected` banner with 启动 (`launchctl kickstart`); data stale |
| `SQLITE_BUSY` | Store retries internally with backoff; exactly one commit (INV-STORE-006) |
| Disk full | Commit fails; command rejected with a typed error; core enters read-only mode with a banner |
| Clock jump / sleep | Monotonic clock for timers; wall clock only for schedules; gap → `clock.resumed` (T12) |
| Worktree deleted or dirtied outside talktalk | Probe at verification/finalize detects it → review item; never auto-repair |
| Git lock file present | Effect fails as infra error; retried only if `idempotent` |
| Provider timeout during a Bot turn | `conversation.failed(provider)`; manual 重试 (SJ) |

## 9. Security boundaries

| Rule | Boundary in this design | Enforced by |
|---|---|---|
| SEC S1 / AG N2 — credentials only in the Keychain; never in chat, commits, logs | `secrets/` is the only Keychain caller; refs everywhere else; redaction on all inbound/outbound text; notification bodies redacted | INV-CRED-001, INV-CRED-003, INV-NOTIFY-002; gitleaks in CI (ADR3 §2.3) |
| SEC S1 — each agent CLI owns its login; never read their credential files | Drivers ask the CLI/SDK for status; no file reads | INV-CRED-002; lint `no-foreign-data-paths` (adapters only, and only paths passed to the CLI, never read); isolation preload write guards (ADR3 §2.4) |
| SEC S2 / AG N1 — only this app's data, configured repos, worktree root | Core data under `~/Library/Application Support/<bundle-id>/`; repos and worktree root are explicit settings; Bot `files.read` limited to allowlisted roots; Codex config isolation is an owner decision (§12 Q2) | INV-SEC-001; fs guard tests |
| SEC S3 — no running downloaded scripts | Core never downloads code; agents installing dependencies is governed by mandate network scope (package registries only) and runs inside worktrees | Mandate classifier |
| SEC S4 — no posting externally without the owner | Bot web tools are GET only; `external.send` and push/merge/PR are external tier → owner | INV-AUTHZ-003 |
| SEC S5 — irreversible, externally visible, credentials, trust configuration always need the owner | Hard list in the classifier; tier 3 has no "Allow for task"; writes to `AGENTS.md`, `CLAUDE.md`, `.claude/`, `.codex/`, `.agents/`, `.omp/`, `lefthook.yml`, `.github/workflows/` are `trust_config` | INV-AUTHZ-003, INV-AUTHZ-004 |
| Transport | Socket 0600 in 0700 dir + peer UID + token; WS loopback + token + Origin; lane tokens scoped and revoked | INV-TRANSPORT-001/002, INV-DISPATCH-009 |
| Prompt injection | Intent only from owner-authored messages and UI actions; web/agent content is data; mandates cannot be widened by model output; decision model sees no file contents | INV-AUTHZ-002, -006, -007 |
| Agent environment | Explicit env per child; no inherited secrets; proxy/PATH from settings | INV-ADAPTER-003 |

## 10. Invariants (seed for `packages/protocol/invariants.json`)

Format follows ADR3 §2.4 (`INV-<AREA>-NNN`). "Layer" is the cheapest test layer expected (unit / property / integration with fake agents / contract / e2e).

| ID | Statement | Layer |
|---|---|---|
| INV-PROTOCOL-001 | Entity, state, transition and reason keys in `packages/protocol` equal those in `design/system/status.json`. | unit |
| INV-PROTOCOL-002 | Every projection sent to a client has `state`, `since`, `asOf`; `reason`, if present, is a registered reason for that state. | unit |
| INV-PROTOCOL-003 | Domain reducers produce only transitions listed in the protocol transition table. | property |
| INV-PROTOCOL-004 | A client with a different protocol major gets a typed error and no partial service. | integration |
| INV-STORE-001 | Receipt, events, projection updates and outbox rows of one command commit together or not at all (fault injected at every statement). | integration |
| INV-STORE-002 | A `commandId` is processed at most once; a duplicate returns the original result. | unit |
| INV-STORE-003 | Folding the event log from empty reproduces the stored projections. | property |
| INV-STORE-004 | Event `seq` is strictly increasing and gapless. | property |
| INV-STORE-005 | Subscribers never receive an event from a rolled-back transaction. | integration |
| INV-STORE-006 | A command hit by forced `SQLITE_BUSY` commits exactly once. | integration |
| INV-STORE-007 | Migrating from every released schema with seeded rows preserves projections. | integration |
| INV-OUTBOX-001 | A `once` effect whose `in_flight` mark committed without a result is never re-executed automatically; it resolves to unknown. | integration |
| INV-OUTBOX-002 | An effect runs only after the transaction that created it has committed. | integration |
| INV-OUTBOX-003 | An unknown effect is resolved only by an owner command or by a probe that returns a confirmed fact. | unit |
| INV-DISPATCH-001 | An unknown outcome never authorizes a resend. | integration |
| INV-DISPATCH-002 | Adapter events and `tt` calls with a stale generation or mismatched attempt id are rejected and recorded, never applied. | unit |
| INV-DISPATCH-003 | `task.done` is reachable only through a core-produced passing evidence bundle and an owner acceptance; no agent message can set it. | property |
| INV-DISPATCH-004 | `failed → queued` happens only on an owner retry and creates generation + 1. | unit |
| INV-DISPATCH-005 | At most one active attempt per task and one active lane per (repo, change id). | property |
| INV-DISPATCH-006 | A worktree is removed only after its branch is confirmed merged or the owner discards it. | integration |
| INV-DISPATCH-007 | Automatic fix turns per attempt never exceed `mandate.budget.maxFixRounds`. | unit |
| INV-DISPATCH-008 | After N consecutive start failures on an instance, no dispatch starts on it until the owner resets it. | unit |
| INV-DISPATCH-009 | A lane token works only for its attempt and stops working when the attempt is terminal. | integration |
| INV-AUTHZ-001 | A task or run and its mandate are created in the same transaction; no effect runs for a subject without a mandate. | integration |
| INV-AUTHZ-002 | Model output (Bot or decision model) never adds to a mandate; only owner decisions append grants. | property |
| INV-AUTHZ-003 | Actions classified irreversible, credential, external-visible or trust-config always go to the owner; no rule, grant or model allows them. | property |
| INV-AUTHZ-004 | Tier-3 approvals neither offer nor accept `allowed_for_task`. | unit |
| INV-AUTHZ-005 | Decision model timeout, error or absence routes the request to the owner. | unit |
| INV-AUTHZ-006 | Decision-model requests contain no file contents and no secrets. | unit |
| INV-AUTHZ-007 | `explicit` intent is assigned only from owner-authored messages or owner UI actions; `inferred` intent needs owner confirmation before a task starts. | unit |
| INV-AUTHZ-008 | An action class the adapter cannot gate is listed in the mandate's coverage gaps and never presented as gated. | unit |
| INV-APPROVAL-001 | One agent permission request produces at most one owner-facing item. | integration |
| INV-APPROVAL-002 | An answer is delivered only to the attempt and request it came from; if either is no longer current, the item is superseded and nothing is sent. | integration |
| INV-APPROVAL-003 | A decision that cannot be delivered becomes `delivery_failed`; it is never dropped silently and is resent only by the owner. | integration |
| INV-APPROVAL-004 | Every allow, deny or escalation leaves a receipt naming the decider. | unit |
| INV-ATTN-001 | The needs-you count equals the number of open attention items, from one query. | unit |
| INV-ATTN-002 | A repeated question with the same dedupe key does not create a second open item. | unit |
| INV-NOTIFY-001 | At most one notification per (entity, id, state, since). | unit |
| INV-NOTIFY-002 | Notification text never contains a string the redaction filter matches. | property |
| INV-NOTIFY-003 | Notifications fire only for states whose registry entry has `notify: true` and whose `notifyWhen` holds. | unit |
| INV-SCHED-001 | Exactly one trigger per (jobId, scheduledFor), across restarts and clock changes. | property |
| INV-SCHED-002 | A run not delivered by its due time becomes `job.late` or `job.failed` with a reason. | integration |
| INV-SCHED-003 | A schedule time missed during sleep or downtime is detected on wake/start and reported late. | integration |
| INV-ROUTER-001 | Every owner message produces at least one Bot turn or a visible inline error. | property |
| INV-ROUTER-002 | In a group, explicit mentions route exactly to the mentioned Bots; without mentions, to the default Bot. | unit |
| INV-ROUTER-003 | Bot messages trigger other Bots only through explicit handoff, at most one per round, within the round limit. | property |
| INV-VERIFY-001 | Verification runs task commands from the dispatched base version, flags changed verification commands, and ignores checkbox state. | integration |
| INV-VERIFY-002 | `manual:` tasks appear in the owner checklist and never auto-pass. | unit |
| INV-VERIFY-003 | An infrastructure error in verification is neither a pass nor a consumed fix round. | unit |
| INV-REVIEW-001 | A review child's inputs never include another child's output. | integration |
| INV-REVIEW-002 | A reviewer that failed or timed out is listed as missing in the summary. | integration |
| INV-CRED-001 | Secrets never appear in events, outbox payloads, logs, wire messages or notifications; only credential refs do. | property |
| INV-CRED-002 | The core never opens files under other apps' or agents' data directories. | integration (fs guard) |
| INV-CRED-003 | Inbound text matching a secret pattern is persisted redacted. | unit |
| INV-TRANSPORT-001 | Socket is 0600 in a 0700 directory; other-UID or tokenless connections are rejected. | integration |
| INV-TRANSPORT-002 | WebSocket accepts only loopback, token-authenticated clients with an allowed Origin. | integration |
| INV-TRANSPORT-003 | A reconnect with `sinceSeq` receives every later event or a full snapshot, never a gap. | property |
| INV-ADAPTER-001 | An unknown request from an agent gets an error/deny reply within the bound; the session never hangs on it. | contract (replay) |
| INV-ADAPTER-002 | An agent CLI version outside the pinned set makes the instance `untested`; dispatch needs owner opt-in. | unit |
| INV-ADAPTER-003 | Agent child processes get the explicit env from core settings and none of the core's secrets. | integration |
| INV-MEMORY-001 | Memory is injected as quoted notes, never as system instructions; a Bot writes only its own memory directory. | unit |
| INV-BOT-001 | Delegation depth ≤ 1 and ≤ 4 delegations per task (configurable). | unit |
| INV-SEC-001 | Bot `files.read` and agent mandates never include paths under other apps' or agents' data directories. | unit |

## 11. Proposed OpenSpec changes for step 05

Principles: one change per foundation capability and per v1 use case (`docs/process/stages.md` progress note); each change **owns** a set of paths so lanes rarely touch the same files; contracts land first so dependants can build against interfaces and fakes; UI changes cite approved screens (ADR2 G1) — only `conversation` and `approval-card` have design artifacts today, other screens need designs first (V D-012).

Agent profiles are suggestions for the lead to dispatch (owner memory: assign by model capability). They are not benchmark claims; the lead should track verification pass rate per agent and adjust.

| # | Change id | Capability | Owns paths | Depends on | Vision | Suggested agent profile | Wave |
|---|---|---|---|---|---|---|---|
| C0 | `protocol-states-and-wire` | State enums + transitions + reasons (SJ parity, gaps §12.3), wire schemas, ids, errors, client transport lib, invariant registry seed | `packages/protocol/**`, `design/system/status.json` (gap additions only) | — | P8, all U | Strongest reasoning model (state machines, schema design) | 0 |
| C1 | `core-store-outbox` | SQLite store, migrations, `commit()`, receipts, outbox, effect classes, leases, recovery skeleton, kernel ports | `apps/core/src/{kernel,store}/**` | C0 | P5, P8 | Strongest reasoning model | 1 |
| C2 | `agent-adapter-contract` | Driver/instance/session contract, normalized events, capability flags, fake agents (in-process, stdio binary), NDJSON replay harness | `apps/core/src/adapters/contract.ts`, `packages/testkit/src/agents/**` | C0 | P4, D-004 | Strongest reasoning model | 1 |
| C3 | `credentials-keychain` | Keychain FFI, credential refs + states, redaction filter, paste detection, in-memory fake | `apps/core/src/secrets/**` | C0 | §1 pain, SEC S1 | Systems TS agent (e.g. Codex) | 1 |
| C4 | `shell-foundation` | App frame, transport client wiring, `core.*` states + banner, product `StatusIndicator` / `RiskChip` from the registry, state catalogue page | `apps/shell/src/{app,status,transport}/**` | C0 | P9, ADR2 G5 | Agent strong at React + HeroUI | 1 |
| C5 | `core-transport` | Unix socket + WS servers, auth, snapshot/seq subscriptions, command ingress | `apps/core/src/transport/**` | C0, C1 | P6, ADR1 | Systems TS agent (Codex) | 2 |
| C6 | `core-daemon-lifecycle` | LaunchAgent plist install/repair (Rust), kickstart, settings (PATH, proxy), power assertion, single instance, logs, version handshake | `apps/shell/src-tauri/src/daemon/**`, `apps/core/src/main.ts` | C5 | P6, ADR1 §4 | Agent with Rust + macOS experience (Codex or Claude Code) | 2 |
| C7a | `adapter-claude` | Claude Agent SDK adapter + replay fixtures | `apps/core/src/adapters/claude/**` | C2 | D-004 | Claude Code | 2 |
| C7b | `adapter-codex` | Codex app-server adapter, generated types + drift check, config isolation option | `apps/core/src/adapters/codex/**` | C2 | D-004 | Codex | 2 |
| C7c | `adapter-acp` | ACP adapter for agy and omp, coverage declarations | `apps/core/src/adapters/acp/**` | C2 | D-004 | agy or omp (ACP-native) | 2 |
| C8 | `authz-mandates` | Mandate model + templates, action normalizer, risk classifier, S5 hard list, decision pipeline, decision-model port (null impl) | `apps/core/src/authz/**` | C0, C1 | P3, SEC S5 | Strongest reasoning model | 2 |
| C9 | `attention-notifications` | Attention queue, dedupe, route-back, needs-you count, notification candidates + shell posting | `apps/core/src/attention/**`, `apps/shell/src/notifications/**` | C0, C1, (C4) | P1, ST §3 | Systems TS agent | 2 |
| C10 | `bot-runtime-router` | Bot definitions, brains (API + agent session), model providers, tool registry, delegation, deterministic router, moderated mode | `apps/core/src/{bots,router,models}/**` | C1, C8 (interface), C2 | §2, §8, U3/U4 base | Strongest reasoning model or Claude Code | 2 |
| C11 | `memory-files` | File memory store, injection, `memory.*` tools | `apps/core/src/memory/**` | C10 (interface) | §2 | Lower-cost model with a narrow spec (omp) | 2 |
| C12 | `u1-dispatch-lanes` | Task/attempt/lane state machine, worktrees, fencing, lane tokens + `tt`, fix rounds, breaker, unknown outcomes, recovery | `apps/core/src/{dispatch,tt}/**` | C1, C2, C8 | U1, P5 | Strongest reasoning model | 3 |
| C13 | `u1-verify-accept` | tasks.md parser, verifier, gates, tamper checks, evidence bundle, finalize (push/PR or merge, archive, cleanup) | `apps/core/src/verify/**` | C1, C12 (interface) | U1, P2 | Codex | 3 |
| C14 | `u2-decision-relay` | Approval state machine, ack/expiry timers, supersede, delivery_failed, end-to-end relay across adapters | `apps/core/src/app/approval/**` | C8, C9, C2 | U2, P1, P3 | Strongest reasoning model | 3 |
| C15 | `u5-scheduled-flow` | Job/run/source machines, scheduler, intake gate, late detection, sleep handling, in-app delivery | `apps/core/src/schedule/**` | C1, C9, C10 | U5 | Codex | 3 |
| C16 | `shell-conversation-approvals` | Conversation screen + approval card in product (approved designs) | `apps/shell/src/{conversation,approval}/**` | C4, C14 (protocol only) | U2, U3, P9 | Agent strong at React + motion constraints | 3 |
| C17 | `u4-second-opinions` | Review fan-out, isolation, findings schema, pairing, disagreement matrix, summary | `apps/core/src/review/**` | C10, C12 | U4 | Claude Code or agy | 4 |
| C18 | `u3-discussion-to-change` | Moderated discussion → propose task → validate → traceability links | `apps/core/src/router/moderated/**`, `apps/core/src/verify/propose/**` | C10, C12, C13 | U3 | Claude Code | 4 |
| C19 | `shell-work-surfaces` | Lane board, attention inbox, schedules, review summary, settings (agents, credentials, Bots) | `apps/shell/src/{lanes,inbox,schedules,reviews,settings}/**` | C4; **design artifacts approved first (G1)** | P1, P9 | Agent strong at React | 4 |

**Order of apply.**

```
wave 0:  C0
wave 1:  C1  C2  C3  C4                       (+ owner: designs for C19 screens)
wave 2:  C5  C6  C7a C7b C7c  C8  C9  C10  C11
wave 3:  C12 C13 C14 C15 C16
wave 4:  C17 C18 C19
```

- Interfaces before implementations: C2 and C8 publish ports that C10, C12 and C14 build against with fakes, so wave 2 and 3 lanes can run in parallel.
- Shared-file hot spots: `packages/protocol` (C0 only; later changes add states through a small follow-up to C0's table, reviewed by the lead), `apps/core/src/main.ts` (C6 only; others register through a module index), `design/system/status.json` (C0 only).
- Every change's final task runs `openspec validate --all --strict` and `bun run check:fast`; CI runs `bun run check` (ADR3 §2.6, `openspec/config.yaml`).

## 12. Open questions, owner decisions, alternatives

### 12.1 Questions the owner must answer before or during step 05

| # | Question | Options | Recommendation |
|---|---|---|---|
| Q1 | How are macOS notifications posted when the shell is not running? A LaunchAgent helper inside the bundle may not be able to post as the app (untested). | (a) Shell posts; core queues while the shell is closed. (b) Core opens the shell hidden (`open -g -j`) to post. (c) `osascript display notification` (attributed to Script Editor). (d) Small notifier helper app. | Spike S4 before C9: test (b) and (d). (a) alone fails U5 "told why not" when the app is closed. |
| Q2 | Codex config isolation: inherit the owner's `~/.codex` hooks and MCP servers, or isolate per thread? | inherit (familiar behaviour, ≈1.1 GB process tree, hooks run in lanes) / isolate via `-c` overrides (keeps login) / separate `CODEX_HOME` (separate login) | Isolate via `-c` overrides; keep login. Verify in C7b. |
| Q3 | Worktree root and branch naming | sibling `<repo>.worktrees/` / a single root under the home dir / inside the app data dir (path contains a space) | Configurable; default sibling `<repoParent>/<repo>.worktrees/<change-id>-g<N>`, branch `change/<change-id>` (+`-g<N>` on retries). |
| Q4 | Merge path after 验收 | push + open PR (GitHub; CI runs there) / local merge into `main` / both, per repo | Per repo; default push + PR, so CI stays the gate (ADR3 §2.7). Merging the PR stays an owner action unless the owner opts in. |
| Q5 | Automatic fix rounds after a failed verification | 0 / 1 / 2 / per change | 2, per-mandate override. |
| Q6 | Decision model in v1 | off (gray zone → owner) / on with a provider (Jev is US-hosted; Clef is self-hostable; Gemini Decision 1) | Off at step 06; collect owner answers as calibration data; decide at step 08. |
| Q7 | May a supervising Bot answer an agent's *informational* questions (not authorizations)? | owner only / Bot answers with receipt, owner can override | Owner only in v1; revisit with eval data. |
| Q8 | May a probe returning "definitely not done" re-arm a `once` effect automatically? | never (strict P5) / allowed for specific probes | Never in v1. |
| Q9 | After lost contact, may verification run automatically and move a passing attempt to `awaiting_review`? | no (stay unknown, evidence attached) / yes (owner still reviews before merge) | Run verification automatically and attach evidence; keep `outcome_unknown` until the owner marks it. Needs an SJ transition if "yes". |
| Q10 | Bot brains: which providers get API keys, which Bots run as agent sessions on subscriptions? | per Bot | Owner lists them in C10's proposal. |
| Q11 | U5 delivery target in v1 | in-app conversation + notification only / also email | In-app + notification (IM is a v1 non-goal). |
| Q12 | "Allow for task" grant pattern | exact command / command prefix + cwd / owner edits the pattern | Code-derived prefix + cwd, shown on the card (AC Q2). |
| Q13 | Approval expiry | per agent default / per tier | Core-owned timer per agent (Claude has no agent-side timeout; Codex/ACP unknown) — measure in C7*. |
| Q14 | Which tiers may be answered from IM later? | all / tiers 1–2 / none | Tiers 1–2; tier 3 only in the desktop app. |
| Q15 | Event log retention and backup | keep all / compact after N days with snapshot | Keep all in v1 (single user); add a backup copy of the DB file. |
| Q16 | `KeepAlive` for the core plist | true / `{SuccessfulExit: false}` / none | `{SuccessfulExit: false}` so an owner quit stays quit but crashes relaunch (untested, S3b §10.5). |

### 12.2 Decisions to record

The following move items from vision §8 to §7 if the owner agrees (only the owner edits the vision):

- Bot brain is either an API model or an agent session (§2.3).
- Agents report through the injected `tt` CLI; terminal output is not delivery (§4.2).
- Event + projection + receipt + outbox in one transaction (§2.2).
- Deterministic group routing; unresolved routing falls back to the default Bot (§2.4).
- Auto mode in layers: scope → deterministic rules → optional decision model → owner; unavailable ⇒ owner (§2.7).

### 12.3 Gaps in `status.json` this design needs (to add in C0)

| Gap | Proposal | Why |
|---|---|---|
| G-1 | `task.finalizing` (合并中, kind `active`), `awaiting_review → finalizing → done`; `finalizing → blocked` | Push/PR/merge/archive/cleanup happen after 验收 and can fail |
| G-2 | `task.blocked` reason `merge_conflict` | Finalize conflicts |
| G-3 | Risk `trust_config` (信任配置, tier 3) or map to `credential` | SEC S5 lists trust configuration separately |
| G-4 | `job.late` reason `core_down` | Core not running at the scheduled time is not "asleep" |
| G-5 | Entity `agent` (instance): `ready`, `not_installed`, `not_logged_in`, `untested`, `degraded` | Dispatch needs agent readiness; circuit breaker state |
| G-6 | `task.failed` reason `timeout`; `task.outcome_unknown` reasons beyond `lost_contact` (e.g. `core_restart`) | Review deadlines; honest unknown reasons |
| G-7 | Attention item: no entity needed if every item maps to an existing entity state (approval, task, job, source, credential) — confirm | Keeps one renderer (ADR2 G5) |

### 12.4 Alternatives considered

| Topic | Chosen | Alternative | Trade-off |
|---|---|---|---|
| State durability | Projection tables updated in the same transaction as events; rebuild-from-log is a test | Pure event sourcing (projections rebuilt at start) | Faster start and simpler queries; risk of projection drift, covered by INV-STORE-003 |
| Workflow engine | Own outbox in SQLite | Temporal / durable workflow library | P6 lean core, single process; we own retry semantics (needed for "unknown never resends") |
| Group routing | Deterministic `@` + default Bot | LLM routing call (Mowen) | Loses "smart" speaker choice; removes the observed silent-swallow failure (R:Mowen) |
| Agent integration | Structured protocols (SDK, app-server, ACP) | PTY / terminal scraping | Per-agent dialect code; terminal kept only for human takeover (V P4, R:herdr) |
| Agent write-back | `tt` CLI with lane token | MCP server injected into each agent | CLI works the same for all four agents with only PATH + env; MCP gives typed tools but per-agent config (Codex loads the owner's MCP set). Claude's in-process MCP may be added later as an optimisation |
| Completion signal | External fact (verification) | Agent self-report | Costs a verification run per attempt; required by V P2 |
| Approval fallback when the model is unavailable | Owner | Auto-deny (pi-jev) | Keeps lanes alive at the cost of one owner question; both are "not allowed" |
| Agent processes | Children of the core | One supervisor process per lane | Simpler; a core restart ends all sessions (handled as unknown/failed, §8.2) |
| Notification posting | Core decides, shell posts | Core posts directly | Depends on Q1 spike |
| Memory | Files + index | Vector DB (zvec) | Readable and editable by the owner; retrieval quality limited until benchmarked |
| Fix loop | Same session, bounded rounds | New attempt per failure | Keeps agent context; bounded by mandate budget; new attempts stay owner-initiated |

### 12.5 Risks carried into step 05

- R-A1: Approval coverage differs per agent (omp new-file writes ungated); mitigated by post-hoc diff checks, not prevention (S1 §4).
- R-A2: Codex app-server is experimental; drift CI catches type changes, not behaviour changes (S1 §5).
- R-A3: Notification posting without the shell is unverified (Q1).
- R-A4: LaunchAgent environment (PATH, proxy) and login-time start are untested (ADR1 R3, S3b §10.5).
- R-A5: Core restart ends all agent sessions; frequent rebuilds during development will produce unknown outcomes on live lanes (expected; keep dev and owner-use bundle ids separate, S3 §5).
- R-A6: 62% of historical tasks are prose-only (V §9 Q1); the dispatch gate will refuse many changes as `change` tier until authoring improves.
- R-A7: The step 02 baseline (CS) is not yet confirmed; step 05 targets depend on it.
