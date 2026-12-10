# Design: protocol-states-and-wire (C0)

## Context

See proposal.md (Why). Constraints that shape the approach:

- `packages/protocol` is the only package both apps share and imports nothing from apps (ADR 0003 §2.1, `.dependency-cruiser.cjs` rule `packages-never-import-apps`). Today it exports only `PROTOCOL_VERSION = 0` (`packages/protocol/src/index.ts`).
- `design/system/status.json` is canonical for visual data; `design/scripts/status.ts check` validates it, regenerates nothing in check mode, and prints "protocol enum not present yet; key-set equality not checked" (`design/scripts/status.ts`, CLI branch). `design/` is not a Bun workspace member and has its own `node_modules` (`docs/dev/README.md` Follow-ups), so whatever `status:check` imports from the protocol must have no package dependencies.
- The fast gate runs `design status:check` only when a `design/` file changes and runs package tests only for affected workspace packages (`scripts/lib/run-gate.ts`, `fastSteps`).
- The invariant meta-test (`packages/protocol/test/invariant-registry.test.ts`, `packages/testkit/src/invariants.ts`) fails on any registered id without a test; the registry is empty.
- knip ratchet baseline is 0 (`scripts/ratchet/baseline.json`); `packages/protocol` has no explicit knip entry, so its package entry (`exports["."]` = `src/index.ts`) is the entry and only its exports are exempt from unused-export findings (`knip.jsonc`).
- Files over 400 lines are a ratchet failure (`scripts/ratchet/baseline.json` `maxFileLines`).
- Tests: injected Clock / Scheduler / Random / IdGen; no wall clock, sleeps or polling in tests (`talktalk/test-determinism`); new test files pass `--rerun-each 10` (ADR 0003 §2.4).

## Goals / Non-Goals

**Goals:**
- One table from which state types, the transition guard, notify rules and the parity check derive.
- Wire schemas whose decoders are the only way a frame enters core or shell code.
- A client library the shell (through Tauri IPC), dev tools and e2e tests share, with no platform imports.
- A registry seed and meta-test rule that let invariants be registered before their owning change is built, without letting a finished change skip its tests.

**Non-Goals:**
- Socket servers, peer checks, token files, `sun_path` checks (capability `core-transport`).
- The lane host process, journal file format, `tt` CLI argument parsing (capability `lane-host`).
- Mapping Codex JSON-RPC to these messages (capability `codex-adapter`).
- Deciding anything: reducers, gates, classifiers live in their capabilities and call the guard.
- Rows, commands and topics for Slices 2–4 (added by follow-ups when those slices start).

## Decisions

### D1. State table as `as const` data; types and guard derived from it

`src/states.ts` exports `STATES`: per entity `{ owner, states: { <state>: { to: [...], reasons: [...], notify } } }`, `as const satisfies StatesTable`. Derived: `EntityId`, `StateOf<E>`, `ReasonOf<E, S>`, `StatusKey` (`"task.finalizing"`), `TransitionKey` (`"task.verifying->running"`). `src/guard.ts` exports `transition(entity, id, from, to)` returning `{ ok: true } | { ok: false, error }` with `invalid_transition`; `isTerminal(entity, state)` is `to.length === 0`. `notify` is `"never" | "always" | { onlyReasons?: [...], onlyWhen?: PredicateId[] }` (conditional; true if any listed reason or predicate holds; Slice 1 predicate ids: `ci_green`); `src/notify.ts` evaluates it.

Full table (normative; the spec lists the same):

| Entity (owner) | State → allowed targets · reasons · notify |
|---|---|
| task (core) | `queued` → running, cancelled, failed, outcome_unknown · — · never |
| | `running` → waiting_approval, blocked, verifying, failed, cancelled, outcome_unknown · — · never |
| | `waiting_approval` → running, failed, cancelled, outcome_unknown · — · always |
| | `blocked` → running, failed, cancelled, outcome_unknown · dependency, owner_input, merge_conflict, remote_diverged · onlyReasons [owner_input, merge_conflict, remote_diverged] |
| | `verifying` → awaiting_review, done, failed, outcome_unknown, running, cancelled · — · never |
| | `awaiting_review` → done, running, failed, finalizing, cancelled, verifying · — · always |
| | `finalizing` → awaiting_merge, done, blocked, verifying, failed, outcome_unknown, awaiting_review · — · never |
| | `awaiting_merge` → finalizing, failed, running, cancelled · ci_failed · onlyWhen [ci_green] or onlyReasons [ci_failed] |
| | `done` → — · — · always |
| | `failed` → queued · tests, agent_exit, agent_start, pr_closed, timeout · always |
| | `cancelled` → — · — · never |
| | `outcome_unknown` → done, failed, queued, awaiting_review · lost_contact, lane_host_lost, verify_unclear, archive_unconfirmed, setup_unconfirmed · always |
| approval (core) | `pending` → sending, expired, superseded · — · always |
| | `sending` → allowed_once, allowed_for_task, denied, delivery_failed, superseded · — · never |
| | `allowed_once`, `allowed_for_task`, `denied` → — · — · never |
| | `expired` → — · timeout · never; `superseded` → — · newer, task_ended, cleared · never |
| | `delivery_failed` → sending · agent_disconnected · always |
| question (core, G-18) | `pending` → sending, superseded · — · always |
| | `sending` → answered, delivery_failed, superseded · — · never |
| | `answered` → — · — · never; `superseded` → — · task_ended, cleared · never |
| | `delivery_failed` → sending · agent_disconnected · always |
| agent (core) | each of `ready`, `not_installed`, `not_logged_in`, `untested` → the other three · — · never |
| step (core) | `running` → done, failed; `failed` → running, fixed; `done`, `fixed` terminal; all never |
| credential (core) | `not_set` → checking; `checking` → valid, invalid, keychain_denied; `valid` → checking, invalid; `invalid` → checking (always); `keychain_denied` → checking; others never |
| core (shell) | `connected` → reconnecting; `reconnecting` → connected, disconnected; `disconnected` → reconnecting, connected · reason `version_mismatch` (G-17); all never |
| bot, conversation, job, source, file (core) | Exactly as `status.json` of 2026-12-10; `job.late` reasons `asleep`, `core_down` |

Risks (`src/risks.ts`): `scope` 1, `external` 2, `irreversible` 3, `credential` 3, `trust_config` 3. `offersFor(risks)` returns `[allow_once, allow_for_task, deny]` for max tier ≤ 2, else `[allow_once, deny]`.

Alternatives: XState machines in the protocol (ADR 0001 lists XState for the shell) — rejected: reducers are sans-IO core domain code (overview §2.1) and `status:check` must import the table with no dependencies; per-reducer enums and switches — rejected: no single table to compare with `status.json` or to enumerate in the exhaustive guard test.

Kind-specific limits stay out of the table: `verifying → done` and `awaiting_review → done` remain (registered in `status.json`, used by review child tasks in Slice 3); capability `dispatch` forbids them for `change` tasks under INV-DISPATCH-001.

### D2. Parity: one pure function, called from both sides

`src/parity.ts` exports `checkStatusParity(statusJson: unknown): ParityProblem[]`, importing only `states.ts` and `risks.ts`. Problem kinds: `entity-missing`, `owner-mismatch`, `state-missing`, `transition-missing`, `reason-missing`, `notify-mismatch`, `notify-when-mismatch`, `risk-missing`, `tier-mismatch`, each with `{ key, side: "status.json" | "protocol" }`; `formatParityProblem` renders `parity: <key> missing in <side>`.

- `packages/protocol/test/status-parity.test.ts` (INV-PROTOCOL-001) reads `design/system/status.json` and asserts `[]`; it also builds in-memory copies with one key added or removed per kind and asserts the matching problem. Runs whenever `packages/protocol` is affected and in CI.
- `design/scripts/status.ts` check mode replaces the "not checked yet" branch with a dynamic import of `../../packages/protocol/src/parity.ts`; problems print as `status.json  parity: …` and exit 1; success prints the compared counts. A missing protocol module is an error, not a skip. Runs whenever `design/` changes (fast gate) and in `design verify` (CI).

Compared: entity ids, entity owners, `entity.state`, `entity.from->to`, `entity.state.reason`, notify projection (`notify` boolean = protocol notify ≠ `never`; `notifyWhen` present ⇔ conditional), risk ids and tiers. Not compared: label, glyph, kind, where, `after`, `showAfterMs`, `defaultReason`, reason copy, counters (visual or copy data owned by `status.json`; overview §2.16).

Alternatives: generate `status.json` from the protocol — rejected: states.md §8 makes `status.json` canonical for visual data and the design gates (contrast, catalogue) read it. Generate the protocol from `status.json` — rejected: the core would depend on a design file and overview §2.16 gives semantics to the protocol. Check only in the protocol test — rejected: a design-only edit would pass the fast gate (`run-gate.ts` runs only `status:check` for `design/` files).

### D3. Registry additions (values written into `status.json`)

Labels for G-1 and G-8 are owner-approved (overview §12.1, §12.3). Glyphs, `agent` labels and reason copy follow the D1 design lane's proposals (`design/prototypes/heroui/src/status/proposed.ts`, written in parallel and not yet approved) wherever D1 proposed a value, so the screens and the registry agree; the owner confirms them at sign-off. D1's file is deleted once these keys are in `status.json`. All glyphs below exist under canonical names in the pinned `lucide@1.89.0` (`design/node_modules/lucide/dist/esm/icons/`).

| Key | label | glyph | kind | where | notify |
|---|---|---|---|---|---|
| `task.finalizing` | 收尾中 | (kind default) | active | W H | false |
| `task.awaiting_merge` | 待合并 | `git-merge` | needs_owner | W H R | true, `notifyWhen`: "when the pull request's CI is green, or CI failed (reason ci_failed)" |
| entity `agent` (label 编码代理, owner core) | | | | | |
| `agent.ready` | 就绪 | (kind default) | success | W | false |
| `agent.not_installed` | 未安装 | `package-x` | warning | W | false |
| `agent.not_logged_in` | 未登录 | `log-in` | warning | W | false |
| `agent.untested` | 版本未验证 | `flask-conical` | warning | W | false |
| risk `trust_config` | 信任配置 | `shield-cog` | tone danger | tier 3 | |
| entity `question` (label 问题, owner core; G-18) | | | | | |
| `question.pending` | 待回答 | `message-circle-question-mark` | needs_owner | I W R | true |
| `question.sending` | (= `approval.sending` label and `after`) | `loader-circle` | active | I | false |
| `question.answered` | 已回答 | `circle-check` | success | I W | false |
| `question.superseded` | (= `approval.superseded` label) | `replace` | ended | I W | false |
| `question.delivery_failed` | (= `approval.delivery_failed` label) | `triangle-exclamation-point` | error | I W | true |

Reason copy (D1 values where D1 proposed one): `task.blocked.merge_conflict` 目标分支已更新，合并有冲突 · `task.failed.agent_start` 编码代理没有启动 · `task.failed.pr_closed` PR 已关闭，没有合并 · `task.failed.timeout` 超过截止时间 · `task.awaiting_merge.ci_failed` PR 上的 CI 没有通过 · `task.outcome_unknown.lane_host_lost` 编码代理进程中断时有一步正在执行 · `task.outcome_unknown.verify_unclear` 外部检查的结果不明确 · `task.outcome_unknown.archive_unconfirmed` 无法确认 OpenSpec 归档是否完整 · `approval.superseded.cleared` 对方已撤回请求 · `job.late.core_down` 计划时间核心未运行 · `task.blocked.remote_diverged` 远端分支已被改动 · `core.disconnected.version_mismatch` 核心版本不匹配，需要更新 · `task.outcome_unknown.setup_unconfirmed` 无法确认工作区和车道是否已建好 · `question.superseded.task_ended` (= `approval.superseded.task_ended` copy) · `question.superseded.cleared` (= `approval.superseded.cleared` copy) · `question.delivery_failed.agent_disconnected` (= `approval.delivery_failed.agent_disconnected` copy). The `question` labels, glyphs and kinds are D1's (`design/prototypes/heroui/src/status/proposed.ts`); `question.superseded.cleared` and `question.sending → superseded` are added here because Codex clears pending `requestUserInput` requests on turn end or interrupt (overview §2.5.1). A timed-out `tt ask` does not supersede its question: it stays `pending` and the answer is stored for the next identical `tt ask` (capability `decision-relay`). Existing `task.outcome_unknown.lost_contact` copy (与编码代理失去联系，无法确认是否已执行) is unchanged and fits its narrowed meaning (D12).

Gap numbering (lead's numbering, 2026-12-10): G-13 = `approval.sending → superseded` (reasons `cleared`, `task_ended`; capability `decision-relay`); G-14 = the task transitions in proposal.md; G-15 = `task.awaiting_merge` reason `ci_failed` (proposed by the D1 lane as its "G-13" in `proposed.ts`, used by `verification` for Q20 — D1 should renumber); G-16 = `task.blocked` reason `remote_diverged` (`verification`); G-17 = `core.disconnected` reason `version_mismatch` (`shell-foundation`); G-18 = entity `question` (proposed by the D1 lane as its "G-14"; renumbered in D1's files; capabilities `decision-relay`, `attention`, `work-surfaces`). `queued → outcome_unknown` with reason `setup_unconfirmed` belongs to G-14 (capability `dispatch`: lane setup crashed and the worktree probe is inconclusive while the task is still `queued`).

After editing, `status:build` regenerates `design/system/status.ts` and `design/system/icons.ts`; `status:check` must pass (labels ≤ 6 characters, no identical states within an entity, glyphs canonical, reason copy present).

### D4. Schemas: a small in-package descriptor DSL, no runtime dependency

`src/schema.ts` provides `s.object`, `s.literal`, `s.enum`, `s.string({ max, pattern })`, `s.int({ min, max })` (safe integers only), `s.array({ max })`, `s.optional`, `s.nullable`, `s.union` (discriminated by `type` / `entity`), `s.id(prefix)`, `s.timestamp()`, `s.secret()`. Each schema yields `Infer<typeof schema>`, `decode(unknown) → { ok, value } | { ok: false, path, reason }`, and is walkable, so tests can enumerate fields, generate one invalid fixture per required field, and find every `s.secret()` (D11). Unknown fields are dropped on decode (minor-version compatibility).

Alternatives: zod, valibot, TypeBox, Effect Schema — each would add a runtime dependency to the core binary and the WebView bundle; none marks secret fields natively; and any dependency reachable from `parity.ts` would break the import from `design/scripts`. ADR 0001 R0 also asks for an ADR before new frameworks. Trade-off accepted: the DSL (estimated small, under the 400-line file limit) is code we maintain and test ourselves.

### D5. Framing: NDJSON with per-channel limits

`src/framing.ts`: `FrameDecoder(maxBytes)` accepts byte chunks split anywhere (including inside a multi-byte UTF-8 character), yields complete lines, and reports `frame_too_large` as soon as a pending line exceeds `maxBytes` without buffering the rest. `encodeFrame(value)` serializes with `JSON.stringify` (escapes newlines) plus `\n`. Limits: owner 1 MiB, `tt` 256 KiB, lane-host 16 MiB (agent JSON-RPC lines can carry large diffs). `logFrame(schema, value)` returns text with every secret-typed value replaced by `[redacted]`.

Alternatives: length-prefixed binary frames — no newline escaping concern and cheaper for large payloads, but not readable with `nc`/`socat` during debugging and the Rust bridge would need a parser; JSON-RPC 2.0 — the request id would double as idempotency key, but our idempotency key (`commandId`) must survive reconnects and be client-generated, and subscriptions/snapshots fit JSON-RPC notifications only loosely. Codex's own app-server uses JSON-RPC (CX); that stays inside capability `codex-adapter`.

### D6. Owner channel: Rust host injects the token

Source: overview §2.14, ADR 0001 §4 (amended 2026-12-10). The WebView library sends `hello{token: null}`; the shell's Rust host (capability `shell-foundation`) reads `<control dir>/run/owner.token`, parses only the first frame of each connection, sets `token`, and otherwise relays frames byte-for-byte (enforcing the 1 MiB limit). On socket close it reports close to the WebView; the library reconnects by asking the bridge to open again.

Messages:

| Direction | Type | Fields |
|---|---|---|
| client → core | `hello` | `client: {kind: "shell" \| "notifier" \| "devtool" \| "e2e", version}`, `mode: "full" \| "notify-only"`, `protocolVersion: {major, minor}`, `token: string (secret) \| null` |
| | `subscribe` | `subscriptionId: sub_…`, `topics: Topic[]` (1–16) |
| | `unsubscribe` | `subscriptionId` |
| | `command` | `commandId: cmd_…`, `name`, `args` |
| | `ping` | `nonce: int` |
| | `presence` | `focused: boolean`, `visible: [{entity, id}]` (≤ 64); `shell` clients in `full` mode only; no `result`, no audit row |
| core → client | `welcome` | `coreVersion`, `protocolVersion`, `bootId: boot_…`, `serverTime` |
| | `snapshot` | `subscriptionId`, `asOf`, `seq`, `chunk: {index, last}`, `rows: Row[]` |
| | `changed` | `subscriptionId`, `seq`, `entity`, `id`, `row: Row \| null` |
| | `result` | `commandId`, `ok: true`, `receipt: {commandId, seq, at, duplicate}`, `value?` · or `ok: false`, `error` |
| | `error` | `error`, `fatal: boolean`, `ref?: {subscriptionId? , commandId?}` |
| | `pong` | `nonce` |

`mode: notify-only` is reserved for the closed-shell fallback path (b) (a hidden shell that posts): it may subscribe only to `attention`; every command returns `not_permitted`. The chosen path (d) notifier helper is exec'd by the core and never connects (spike S5). `presence` carries the shell's window focus and the visible subjects; capability `attention` keeps the latest per connection and applies the states.md §3 suppression rule in the core (S5 recommendation 2).

Alternatives: the WebView holds the token — any script running in the WebView could read it, and the WebView would need file access to the control directory; the Rust host performs the full handshake and reconnect — moves protocol logic into Rust and duplicates the TypeScript client.

### D7. Identifiers

`src/ids.ts`: `<prefix>_<ULID>`; prefixes `task attempt lane approval question attention cmd effect cred agent mandate grant evidence artifact step repo template call boot sub`. Branded types per prefix (`TaskId`, …); `newId(prefix, idSource)` with an injected `IdSource` (D10) so tests are deterministic. ULID keeps ids time-ordered and short: `lane_` + 26 characters leaves room under macOS's 104-byte `sun_path` for `<laneRuntime>/<laneId>/tt.sock` (overview §2.14).

`requestKey = <laneId>/<connEpoch>/<rpc>` with `rpc = "n" + decimal` for numeric JSON-RPC ids and `"s" + base64url(UTF-8)` for string ids; `/` never occurs in `rpc`, so the key parses unambiguously. Overview §8.3 defines the tuple; the encoding is new here.

`changeId` follows OpenSpec change ids: `^[a-z0-9][a-z0-9-]{0,63}$`. SHAs are 40 lowercase hex. `dirtyDigest` and content digests are `sha256:` + 64 hex.

Alternatives: UUIDv7 (36 characters, longer socket paths), database integers (the shell must generate `commandId` before the core sees it; integers would also restart per DB), nanoid (not time-sortable).

### D8. Times

RFC 3339 UTC with milliseconds as strings; durations as integer milliseconds. Chosen over epoch-millisecond integers because audit rows, logs and fixtures stay readable and the shell formats times anyway (states.md §5). `serverTime` in `welcome` lets the shell detect clock skew; monotonic timers stay inside the core (overview §8.5).

### D9. Invariant registry: owners and pending entries

Entry: `{ id, statement, layer, owner, slice }`. The meta-test keeps `checkInvariantRegistry` from `@talktalk/testkit` for id format, duplicates and unregistered references, and adds, inside `packages/protocol/test/` (no testkit change): field validation; owner resolution against `openspec/changes/<owner>/` and `openspec/changes/archive/*-<owner>/`; untested-and-archived → failure; untested-and-active → printed as pending; `TT_INVARIANTS_REQUIRE_SLICE=<n>` → every entry with `slice ≤ n` must be tested.

Why archive status: the owning change's archive commit is on its PR branch before push (overview §2.8.4), so CI (`bun run check`, the gate per OD4) fails the PR if the change archived without testing its invariants. C16 (`slice1-closed-loop-e2e`) runs the strict mode for slice 1.

Seed (114 entries): the 19 of overview §10.1 with their owners (C1 `core-store-outbox`, C7 `lane-host-sandbox`, C9 `authz-mandates`, C11 `u1-dispatch-lanes`, C12 `u1-verify-finalize`, C13 `u2-decision-relay`, C3 `credentials-keychain`); the Slice 1 rows of §10.2 for C1, C3, C5 `core-transport`, C7, C8 `adapter-codex`, C9, C10 `attention-notifications`, C11, C13 (26 entries); C0's six (below); and 63 new ids defined by the Slice 1 change specs as written on 2026-12-10:

| Owner change | New ids |
|---|---|
| `core-store-outbox` | INV-STORE-008…011, INV-OUTBOX-005…007 |
| `agent-adapter-contract` | INV-CONTRACT-001, -002, INV-FAKEAGENT-001, -002 (renamed from INV-AGENT-CONTRACT-00n / INV-AGENT-TEST-00n, which fail the id format `INV-<AREA>-NNN`; adopted by `agent-adapter-contract`) |
| `credentials-keychain` | INV-CRED-004 |
| `shell-foundation` | INV-SHELL-001…005 |
| `core-transport` | INV-TRANSPORT-003 |
| `core-daemon-lifecycle` | INV-DAEMON-001…005 |
| `lane-host-sandbox` | INV-LANE-001…004 |
| `adapter-codex` | INV-ADAPTER-005 |
| `authz-mandates` | INV-AUTHZ-009…011 |
| `attention-notifications` | INV-ATTN-003, -004, INV-NOTIFY-004…006 |
| `shell-lanes-approvals` | INV-SURFACE-001…006 |
| `u1-dispatch-lanes` | INV-DISPATCH-010…014 |
| `notify-when-shell-closed` | INV-CLOSED-001…003 |
| `u1-verify-finalize` | INV-VERIFY-002…004, INV-FINAL-002…004 |
| `u2-decision-relay` | INV-APPROVAL-005, -006 |
| `slice1-closed-loop-e2e` | INV-SLICE1-001…005 |

Statements and layers are copied from overview §10 or, for the new ids, from the owning change's spec at apply time; an id added to a spec after C0 is applied goes through a follow-up. C0's new ones:

Statements are copied from overview §10; C0's new ones:

| Id | Statement | Layer |
|---|---|---|
| INV-PROTOCOL-005 | Every inbound frame on every channel is decoded against its schema before any part of it is used; a frame that fails decoding is never applied. | property |
| INV-PROTOCOL-006 | Secret-typed fields exist only in `credential.set.args.value`, `hello.token` and `lane.hello.laneToken`; no core → client frame, result, row, error, `tt` frame or logged frame contains a secret value. | property |
| INV-PROTOCOL-007 | One client `send()` maps to exactly one `commandId` across any number of reconnects; resends reuse it. | property |

New invariant ids proposed in other changes' specs are added to the registry by a lead-reviewed follow-up to capability `protocol` before that change is applied (overview §11.3).

Alternatives: (a) register an entry only when its test lands — every owning change would edit the C0-owned registry, i.e. nine follow-ups in batch 1.1–1.4 and merge contention on one file; (b) a `status: pending | enforced` field flipped by the owning change — same ownership problem, and a forgotten flip silently keeps the exemption. **Tension with ADR 0003 §2.4** ("a meta-test fails when an invariant has no test"): the rule above defers that failure until the owning change is archived. Owner to confirm.

### D10. Client transport library

`src/client/`: platform-free; inputs are ports.

```
FramePort  { open(): Promise<void>; send(frame: string): void;
             onFrame(cb: (frame: string) => void): void;
             onClose(cb: (reason: CloseReason) => void): void; close(): void }
CloseReason = "closed" | "no_listener" | "error"
Clock      { now(): string }                       // RFC 3339
Scheduler  { after(ms: number, cb: () => void): Cancel }
IdSource   { next(): string }                      // ULID body
Auth       { kind: "bridged" } | { kind: "token"; token: () => string }
```

`createCoreClient({ port, auth, clock, scheduler, ids, client })` exposes `connection` (`core.connected | core.reconnecting | core.disconnected`, `staleSince`), `subscribe(topics) → Subscription` (rows by `(entity, id)`, `asOf`, `seq`), `send(name, args) → Promise<Result>`, `close()`.

Behaviour: backoff 250 ms ×2 to a 5 000 ms cap; `disconnected` after a `no_listener` close or 3 consecutive failures; attempts continue at the cap; `protocol_mismatch` stops automatic attempts. Heartbeat: `ping` after 10 000 ms without an inbound frame; no `pong` within 3 000 ms ⇒ close and reconnect. On (re)connect: `hello` (token only in `token` auth), then every active `subscribe`, then every pending command with its original `commandId`. Snapshot chunks are buffered and applied atomically at `last`, replacing the subscription's rows. Inbound decode failure ⇒ close + reconnect. The shell maps `connection` to `StatusIndicator` (`core.reconnecting` shows after `showAfterMs` 1000 per `status.json`).

`Clock`, `Scheduler` and `IdSource` are declared here because the shell cannot import `apps/core`; capability `core-store` (kernel ports) may extend them.

Alternatives: each consumer implements its own client (shell, dev tools, e2e would diverge on resend and snapshot rules); XState inside the library (a dependency in a package that `design/scripts` partly imports, and the machine is small).

### D11. Secret-typed fields

`s.secret()` marks a string field. A test walks every schema and asserts the set of secret paths equals `{ owner.command[credential.set].args.value, owner.hello.token, lane.hello.laneToken }`; row, result, `changed`, `error`, `tt` and every core → client schema contain none. `logFrame` and `errorFrom(…)` replace secret values with `[redacted]`. A generator test builds core → client frames from fixtures seeded with a known secret marker and asserts the marker never appears in any encoded frame. `credential.set` is the single message allowed to carry a secret value over the owner socket — the one exception to INV-CRED-001's "wire messages carry refs only", for the owner to confirm (the alternative, the Rust host writing the Keychain itself, would put a second Keychain caller outside `credentials`). This is the protocol half of INV-CRED-001; capability `credentials` owns storage, redaction of free text and the Keychain.

### D12. `lost_contact` and `lane_host_lost`

`status.json` already has `task.outcome_unknown.lost_contact`; G-9 adds `lane_host_lost`. Keeping both with distinct meanings avoids removing a registered key and gives the owner more precise copy: `lane_host_lost` = the lane host is gone (overview §2.6.1, §8.2); `lost_contact` = only the agent process exited or closed its stdio while the lane host stayed alive (overview §8.5) — both when an agent turn or a send to the agent was in progress (overview §8.2: "running, approval sending, or any item not completed"); with no turn or send in progress the task goes `failed(agent_exit)`. Alternative: rename `lost_contact` to `lane_host_lost` — a removal (major bump before v1 ships, and `status.json` loses a key); rejected for the narrower distinction.

### D13. Owner command catalogue (Slice 1)

Strings are bounded: `note` and free text ≤ 4 000 characters, `prompt` ≤ 20 000, paths absolute and ≤ 1 024 bytes. The "capability" column says which capability implements the handler.

| Command | Args | Success value | State effect | Capability |
|---|---|---|---|---|
| `task.dispatch` | `repoId`, `kind: change \| free`, `changeId` (iff change), `prompt` (iff free), `instanceId`, `templateId?` | `{taskId, attemptId}` | new task `queued`; refusal `gate_refused` with `details.reason` ∈ {change_invalid, change_uncommitted, instance_not_ready, active_lane_exists, template_missing, credential_unavailable} | dispatch |
| `task.cancel` | `taskId` | `{}` | → `cancelled` | dispatch |
| `task.retry` | `taskId` | `{attemptId, generation}` | `failed → queued`, generation + 1 | dispatch |
| `task.sendBack` | `taskId`, `note` | `{}` | `awaiting_review \| awaiting_merge → running` | dispatch |
| `task.accept` | `taskId`, `candidateSha`, `confirmedItemIds: string[]` (every checklist item of the current evidence) | `{}` | `awaiting_review → finalizing`; `precondition_failed` (`stale_candidate` \| `checklist_incomplete`) otherwise | verification |
| `task.discard` | `taskId` | `{}` | `awaiting_review \| awaiting_merge → cancelled`; on `failed`: state unchanged, worktree removed | dispatch |
| `task.resolveUnknown` | `taskId`, `resolution: review \| done \| failed \| redispatch`, `note?` | `{attemptId?}` | `outcome_unknown → awaiting_review \| done \| failed \| queued`; `done` on a `change` task → `invalid_transition` (`done_requires_merge`) | dispatch |
| `task.openLane` | `taskId` | `{}` | none (opens the owner's terminal at the worktree) | dispatch |
| `task.openPr` | `taskId` | `{}` | none (the core opens the PR URL in the owner's browser) | verification |
| `task.refreshMerge` | `taskId` | `{}` | none (queues a PR-state query) | verification |
| `attention.answer` | `attentionId`, `answer: {decision, note?} \| {optionId} \| {text}` | `{}` | item `open → answered`; approval or question `pending → sending` | attention, decision-relay |
| `approval.resend` | `approvalId` | `{}` | `delivery_failed → sending` | decision-relay |
| `question.resend` | `questionId` | `{}` | question `delivery_failed → sending` (G-18) | decision-relay |
| `agent.configure` | `instanceId?`, `driver: "codex"`, `binaryPath`, `model?` | `{instanceId}` | instance re-detected | codex-adapter |
| `agent.recheck` | `instanceId` | `{}` | instance re-detected | codex-adapter |
| `agent.optIn` | `instanceId`, `cliVersion` | `{}` | `untested → ready` | codex-adapter |
| `credential.set` | `credentialId?`, `service`, `account`, `kind: api_key \| token \| cookie \| password \| other`, `value` (secret) | `{credentialId}` | → `checking` | credentials |
| `credential.check` | `credentialId` | `{}` | → `checking` | credentials |
| `credential.remove` | `credentialId` | `{}` | row leaves the topic | credentials |
| `settings.update` | `patch: {path?: string[], proxy?: {http?, https?, noProxy?: string[]}, worktreeRoot?, laneRuntime?, terminalApp?}`; proxy URLs without userinfo | `{}` | settings row | daemon-lifecycle |
| `repo.add` | `path` | `{repoId}` | repo row with detected checks | verification |
| `repo.remove` | `repoId` | `{}` | row leaves; `precondition_failed` while a task of the repo is not terminal | verification |
| `repo.confirmChecks` | `repoId`, `checks: [{id, argv: string[], source: detected \| owner, sideEffects: none \| external}]` | `{}` | `checksConfirmed: true` | verification |
| `template.save` | `template: {templateId?, repoId, taskKind, scope: {readPaths[], writePaths[], exec: {allow: string[][], deny: string[][]}, prefixAllowlist: string[][], network: {hosts[], methods[]}, secrets: [{credentialId, envName}]}, budget: {maxTurns, maxFixRounds: 0–2, wallClockMs}}` | `{templateId, version}` | template row | authorization |
| `template.remove` | `templateId` | `{}` | row leaves | authorization |

`task.dispatch` with `kind: review | propose` is `invalid_args` (`kind_not_available`) in Slice 1 (enum values reserved for Slices 3–4).

### D14. Row schemas (Slice 1)

Every row: `{entity, id, version, asOf}`; state rows add `{state, since, reason?}`.

| Entity | Topic | Fields |
|---|---|---|
| `task` | `tasks` | `kind`, `repoId`, `changeId?`, `title`, `instanceId`, `attemptId`, `generation`, `fixRounds: {used, max}`, `candidate?: {candidateSha, headSha, dirtyDigest, targetSha}`, `branch?`, `worktreePath?`, `pr?: {number, url, state: open \| merged \| closed, ci: none \| pending \| green \| red}`, `evidenceId?`, `coverageGaps: string[]`, `reviewItemsOpen: int` |
| `question` (G-18) | `questions` | `taskId`, `attemptId`, `generation`, `requestKey?` (present iff `source: agent_request`), `source: agent_request \| tt_ask`, `text` (redacted, ≤ 4 000), `options: [{id, label}]` (≤ 8), `answer?: {optionId} \| {text}`, `answeredBy?: "owner"` |
| `approval` | `approvals` | `taskId`, `attemptId`, `generation`, `requestKey`, `action: {kind, summary, argv?, cwd?, paths?, host?, port?, protocol?, contentDigest?}`, `risks: RiskId[]`, `tier`, `flags: ("interpreter")[]`, `offers`, `grantPreview?`, `decision?`, `decidedBy?: "owner" \| {ruleId}`, `note?` |
| `attention` | `attention` | `kind`, `origin: {taskId, attemptId, generation, requestKey?} \| {credentialId}`, `subject: {entity, id}`, `question`, `options: [{id, label}]` (≤ 8, label ≤ 200), `dedupeKey`, `state: open \| answered \| superseded`, `since` |
| `counter` | `attention` | `id: "needs_you"`, `value: int` |
| `agent` | `agents` | `driver`, `label`, `binaryPath`, `model?`, `cliVersion?`, `pinnedVersions`, `capabilities: {resume, cancel, approvalCoverage: string[], ownSandbox, structuredQuestions, rejectedToolEndsTurn}`, `coverageGaps` |
| `credential` | `credentials` | `service`, `account`, `kind`, `usedBy: TemplateId[]` |
| `step` | `steps:<taskId>` | `taskId`, `attemptId`, `generation`, `ordinal`, `title`, `detail?`, `decider?: "owner" \| "code" \| {ruleId}` |
| `evidence` | `evidence:<taskId>` | `taskId`, `attemptId`, `generation`, `candidate`, `checks: [{id, source: task \| default \| tamper, taskRef?, argv?, exitCode?, durationMs?, outputDigest?, tail? (≤ 8 KiB, redacted), result: pass \| fail \| infra_error \| not_run}]`, `checklist: [{id, text, kind: manual \| needs_owner_review \| tamper_flag \| external_check}]`, `flags: [{kind: verification_changed \| tests_removed \| checkbox_without_evidence \| outside_worktree \| secret_in_diff, detail}]`, `ignoredFilesReused` |
| `settings` | `settings` | `id: "settings"`, `path`, `proxy`, `worktreeRoot`, `laneRuntime`, `terminalApp`, `notificationPermission: unknown \| authorized \| provisional \| denied \| not_determined` (read-only; set by the core from the notifier helper, capability `closed-shell-notifications`) |
| `repo` | `repos` | `path`, `label`, `defaultChecks`, `checksConfirmed` |
| `template` | `templates` | `repoId`, `taskKind`, `scope`, `budget` (`version` doubles as the template version a mandate cites, `<templateId>@<version>`) |

Action kinds: `exec`, `write`, `create`, `delete`, `move`, `network`, `git_push`, `merge`, `send`, `secret_use`, `trust_config`, `sandbox_widen`, `question`, `other` (overview §2.7 lists the first twelve with "…"; `question` and `other` close the set; `other` always goes to the owner).

### D15. `tt` and lane-host messages

`tt` (`<laneRuntime>/<laneId>/tt.sock`, served by the lane host; environment `TT_SOCKET`, `TT_TASK_ID`, `TT_ATTEMPT_ID`, `TT_GENERATION` — `TT_ATTEMPT_ID` is added to overview §2.5's list because §2.6.3 requires the attempt id on every call):

| Op | Args | Reply value |
|---|---|---|
| `report` | `kind: progress \| blocked \| ready`, `summary` (≤ 2 000) | `{applied: boolean}` (false = accepted durably, applied later) |
| `ask` | `question` (≤ 4 000), `options?` (≤ 8 × ≤ 200), `timeoutMs?` (1–86 400 000) | `{answer: {optionId} \| {text}}` or error `timeout` |
| `artifact.add` | `path` (relative to the worktree, no `..`), `kind?: log \| screenshot \| report \| other` | `{artifactId}` |

Reserved for later slices, `not_permitted` in Slice 1: `review.submit`, `memory.add`.

Lane-host channel (`<control dir>/run/lanes.sock`; the per-lane token is passed to the lane host at spawn by capability `lane-host` and is never put in argv):

| Direction | Type | Fields |
|---|---|---|
| host → core | `lane.hello` | `laneId`, `laneToken` (secret), `protocolVersion`, `hostPid`, `agentPid: int \| null`, `connEpoch`, `journalHead: int` |
| | `lane.journal` | `offset`, `connEpoch`, `at`, `line` (the agent's JSON-RPC line, redacted by the lane host) |
| | `lane.tt` | `callId`, `taskId`, `attemptId`, `generation`, `op`, `args` |
| | `lane.writeResult` | `outboxId: effect_…`, `claimEpoch`, `written: boolean`, `error?` |
| | `lane.exited` | `connEpoch`, `code: int \| null`, `signal: string \| null`, `at` |
| | `pong` | `nonce` |
| core → host | `lane.welcome` | `coreVersion`, `protocolVersion`, `ackedOffset: int` (−1 = none) |
| | `lane.ack` | `offset` |
| | `lane.write` | `outboxId`, `claimEpoch`, `line` |
| | `lane.ttReply` | `callId`, `ok`, `value? \| error?` |
| | `lane.closeTt` | — (attempt terminal; INV-DISPATCH-009) |
| | `lane.stop` | `reason: task_ended \| owner \| shutdown` |
| | `ping` | `nonce` |

Why in the protocol although both ends are in `apps/core`: capabilities `core-transport` (owns `lanes.sock`) and `lane-host` are in the same batch (1.2); overview §11 forbids building against a not-yet-merged interface, so the shared schema must already exist in C0.

### D16. Error codes

| Code | Channel(s) | Fatal on connection | Retryable |
|---|---|---|---|
| `hello_required`, `unauthorized`, `protocol_mismatch`, `frame_too_large`, `malformed_frame` | all | yes | no |
| `unknown_message_type` | all | no | no |
| `unavailable` (core starting or recovering; lane host cannot reach the core) | all | no | yes |
| `unknown_command`, `invalid_args`, `not_found`, `invalid_transition`, `precondition_failed`, `stale_origin`, `gate_refused`, `conflict` | owner | no | no |
| `not_permitted` | owner, `tt` | no | no |
| `read_only` (disk full, overview §8.5) | owner, lane | no | yes |
| `internal` | all | no | no |
| `stale_generation`, `lane_mismatch`, `lane_closed` | `tt`, lane | no | no |
| `stale_epoch` | lane | no | no |
| `timeout` | `tt` | no | yes |

`message` is English diagnostic text; the shell maps codes to Chinese copy. `details` carries structured data (`invalid_transition`: `{entity, id, from, to, reason?}`; `gate_refused`: `{reason, ref?}` (ref names the template or credential, never a value); `protocol_mismatch`: `{core, client}`; `precondition_failed`: `{reason, expected?, actual?}`). Registered `details.reason` slugs: `gate_refused`: change_invalid, change_uncommitted, instance_not_ready, active_lane_exists, template_missing, credential_unavailable; `invalid_transition`: not_cancellable, done_requires_merge; `precondition_failed`: stale_candidate, checklist_incomplete, not_terminal, session_ended, repo_busy; `invalid_args`: path_outside_worktree, kind_not_available. Slugs follow capability `dispatch`'s names where it defined one first.

### D18. Attempt control version and send-gate preconditions

Overview §2.2 lists `taskVersion` among the send-gate preconditions. The task row `version` changes on every row change, including `waiting_approval ↔ running`, so a queued answer to approval B would be superseded merely because approval A resolved. The protocol therefore names `controlVersion` per attempt: it increases exactly on entering `cancelled`, `queued` (retry), `verifying`, `finalizing`, `outcome_unknown`, `done`, `failed` (`src/states.ts` exports `CONTROL_STATES`), and preconditions are `{controlVersion, attemptGeneration, mandateVersion, approvalState?, questionState?, requestKey?}` (`questionState` for answers to G-18 questions). Capabilities `core-store` (stores and compares), `dispatch` (bumps) and `decision-relay` (records on answers) use it. Alternative: per-approval precondition only — misses cancel and verification start, which must stop every queued send.

Pull-request observation key (T13) includes `ciState`, so a CI change on an unchanged PR state is a new observation: `pr:<taskId>:<prNumber>:<state>:<ciState>:<mergeSha|->`.

### D17. Package layout

```
packages/protocol/
  invariants.json
  src/index.ts            re-exports everything public (knip entry)
  src/version.ts          PROTOCOL_VERSION = { major: 1, minor: 0 }
  src/states.ts guard.ts notify.ts risks.ts parity.ts       (no imports outside these)
  src/schema.ts ids.ts time.ts keys.ts errors.ts framing.ts
  src/owner/{messages,commands,rows,topics}.ts
  src/lane/messages.ts  src/tt/messages.ts
  src/client/{client,store,ports,backoff}.ts
  test/*.test.ts  test/fixtures/*.json
```

## Interfaces provided to other capabilities

C0 has no dependencies. What each consumer can rely on after C0 merges:

| Capability | Uses from `protocol` |
|---|---|
| core-store (C1) | `STATES`, `transition()` for CAS state changes; `controlVersion` and the precondition shape (D18); error codes; `Clock`/`Scheduler`/`IdSource` shapes; `newId`; invariant ids |
| agent-adapters (C2) | `requestKey` encoding; action kinds; ids |
| credentials (C3) | `credential` states/rows; `credential.*` commands; `s.secret()` and `logFrame` redaction; INV-CRED-001 wire half |
| shell-foundation (C4) | client library; `core.*` states incl. `disconnected(version_mismatch)`; `hello` token-injection rule; framing limits; `status.json` parity guarantee |
| core-transport (C5) | owner and lane-host message schemas, framing, handshake and version rules, snapshot/chunk/`seq` rules, error codes |
| daemon-lifecycle (C6) | `settings.update`; `welcome.coreVersion`; `bootId` |
| lane-host (C7) | lane-host and `tt` schemas, `tt` op allowlist, `TT_*` env names, `stale_epoch` rule |
| codex-adapter (C8) | `agent` states, `agent.*` commands, approval offers, decision enum |
| authorization (C9) | risk ids/tiers, `offersFor`, action kinds, template schema |
| attention (C10) | attention kinds/states/rows, `needs_you` counter, dedupe and notification key formats, notify rules (incl. `question.*`), `presence` frame |
| dispatch (C11) | task table incl. G-14 (`queued → failed`, `queued → outcome_unknown` with `setup_unconfirmed`, `verifying → running \| cancelled`, `awaiting_review → cancelled`, `outcome_unknown → awaiting_review`), task commands, gate and transition detail reasons, `tt` fencing fields, reasons |
| verification (C12) | `finalizing`/`awaiting_merge` transitions incl. `finalizing → awaiting_review`, `awaiting_review → verifying`, `blocked.remote_diverged`, PR observation key with `ciState`, `awaiting_merge.ci_failed` (sets it when PR checks fail; Q20), evidence row, repo commands, `task.accept` candidate binding |
| decision-relay (C13) | `controlVersion` preconditions (D18, incl. `questionState`); approval table incl. `sending → superseded` (G-13); question table (G-18); `attention.answer`, `approval.resend`, `question.resend`, `stale_origin` |
| work-surfaces (C14) | every row schema and topic (incl. `question` rows, `notificationPermission`), every owner command, the `presence` frame |
| closed-shell-notifications (C15) | notify rules and predicate ids, notification key format, `settings.notificationPermission`; `hello{kind: notifier, mode: notify-only}` only if the fallback path (b) is used |
| slice1-acceptance (C16) | strict invariant mode `TT_INVARIANTS_REQUIRE_SLICE=1` |

## Risks / Trade-offs

- [A name chosen here turns out wrong once a lane implements it] → follow-up change to `protocol` (minor for additions); names were taken from overview §2–§8 wherever it fixes them; the owner confirms G-13…G-17 before lanes start.
- [The command and row catalogue is larger than a "vocabulary" change] → it is the minimum that lets batch 1.1–1.2 lanes (C4, C5, C7, C14 in particular) build without depending on each other (overview §11.2 rule).
- [Pending invariants let a lane forget a test until archive] → CI fails the PR at archive; strict slice mode in C16; each owning change's tasks.md should name its invariant tests.
- [In-package schema DSL bugs] → the DSL is tested by the same round-trip and per-field rejection fixtures that test the schemas.
- [`design/scripts/status.ts` imports a file across the package boundary] → `parity.ts` and its imports are dependency-free by rule; a test asserts `states.ts`, `risks.ts`, `parity.ts` import nothing else.
- [Large agent lines exceed 16 MiB] → `frame_too_large` closes the lane-host connection; capability `lane-host` truncates or stores oversize payloads as artifacts before framing.
- [knip flags exports used only by later changes] → all public symbols re-exported from `src/index.ts`.

## Migration Plan

No consumer exists; `PROTOCOL_VERSION` changes from `0` to `{major: 1, minor: 0}`. `status.json` changes are additive. Rollback: revert the change; nothing else depends on it until batch 1.1 starts.

## Open notes for other changes

- **core-transport (C5): `snapshot.seq` is ≥ 1.** The spec (“Scalars, times and keys”) makes `seq` a counter ≥ 1 everywhere, including `snapshot.seq`, the audit sequence a snapshot reflects. A core with no audit row yet therefore cannot send `seq: 0`; C5 (or C1's first boot audit row) must make sure a snapshot always reflects at least one audit row, or propose a `protocol` follow-up that allows 0 for snapshots. Lead decision 2026-12-10: keep ≥ 1 as specified.

## Open Questions

None that change specs or tasks. The items for the owner's sign-off (G-13…G-17, D3 glyphs and `agent` labels, D9 pending rule, D12 meanings, ownership extension) are listed in proposal.md "Guardrails and human review points".
