# @talktalk/protocol

The one vocabulary shared by the core, the shell, the lane hosts and the `tt` CLI (OpenSpec change
`protocol-states-and-wire`, capability `protocol`). Everything public is exported from `src/index.ts`;
`apps/shell` reaches the core's contracts only through this package (`bun run deps:check`).

The protocol makes no decisions. Its only automatic decisions are deterministic rejections — decode
failure, unlisted transition, version mismatch, op not allowed — each a typed error that changes nothing.

## State table and parity

`src/states.ts` holds `STATES`: every display entity (`bot`, `conversation`, `task`, `step`, `approval`,
`question`, `job`, `source`, `file`, `credential`, `agent` owned by the core; `core` owned by the shell),
its states, allowed transitions (`to`), reason codes and notification rule (`never`, `always`, or
conditional on reasons / predicate ids; Slice 1 has one predicate, `ci_green`). Types (`EntityId`,
`StateOf`, `ReasonOf`, `StatusKey`, `TransitionKey`) derive from it, so removing a name breaks `tsc`.

- `transition(entity, id, from, to)` accepts exactly the listed pairs and returns `invalid_transition`
  otherwise (self-transitions and terminal exits included). Reducers change state only through it
  (INV-PROTOCOL-003).
- `notifies(entity, state, { reason, holds })` evaluates the notify rule; `offersFor(risks)` gives the
  owner's decisions (tier 3 never offers `allow_for_task`).
- `CONTROL_STATES` / `bumpsControlVersion(state)`: task states whose entry increases the attempt's
  `controlVersion`. `SendPreconditions` is `{controlVersion, attemptGeneration, mandateVersion,
  approvalState?, questionState?, requestKey?}` — never the task row `version`.

**Parity rule (INV-PROTOCOL-001).** `design/system/status.json` keeps visual data (label, glyph, kind,
placement, timing, reason copy) and must have the same key sets as `STATES`: entity ids and owners,
`entity.state`, `entity.from->to`, `entity.state.reason`, the notify projection (`notify: true` iff the
protocol rule is not `never`; `notifyWhen` iff conditional) and risk ids with tiers. `checkStatusParity`
(`src/parity.ts`, dependency-free) is called by `test/status-parity.test.ts` and by `status:check`:

```sh
bun test packages/protocol/test/status-parity.test.ts
bun run --cwd=design status:check
```

Each difference prints one line, e.g. `parity: task.paused missing in protocol`.

## Channels and framing

All three channels are newline-delimited JSON over a Unix stream socket: one UTF-8 object per line
with a string `type`. `FrameDecoder(FRAME_LIMITS.<channel>)` splits byte chunks anywhere and reports
`frame_too_large` as soon as a line exceeds the limit (owner 1 MiB, `tt` 256 KiB, lane host 16 MiB).
`parseFrame(schema, line)` is the only way a frame is used (INV-PROTOCOL-005): non-JSON, non-object,
missing `type` or a schema failure is a fatal `malformed_frame`; an unknown `type` is a non-fatal
`unknown_message_type`. Unknown fields are dropped (minor-version compatibility).

| Channel                         | Schemas                                       | Notes                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| owner (shell, dev tools ↔ core) | `ClientFrame`, `CoreFrame`, `Row`, `COMMANDS` | `hello` → `welcome`; the WebView sends `token: null` and the shell's Rust host injects the owner token; `subscribe` → chunked `snapshot` then `changed` (increasing `seq`, gaps normal, `row: null` = left the topic); `command` → exactly one `result` with a receipt; `presence` only from `shell` in `full` mode; `notify-only` may subscribe to `attention` only |
| lane host ↔ core                | `LaneHostFrame`, `CoreToLaneFrame`            | `lane.hello` → `lane.welcome{ackedOffset}`, journal catch-up, epoch-fenced `lane.write`                                                                                                                                                                                                                                                                              |
| `tt` ↔ lane host                | `TtFrame`, `TT_OPS`                           | one `tt.call` per connection; ops `report`, `ask`, `artifact.add`; every other op, including every owner command, is `not_permitted` (`ttOpAllowed`)                                                                                                                                                                                                                 |

`decodeCommand(name, args)` turns a command frame into a typed command (`unknown_command`,
`invalid_args` naming the field). Errors are `{code, message, retryable, details?}` from a 23-code
registry; `retryable` is fixed per code (`unavailable`, `read_only`, `timeout`); `details.reason`
uses only registered slugs (`DETAIL_REASONS`). `PROTOCOL_VERSION` is `{major: 1, minor: 0}`; a
different major is `protocol_mismatch`.

Ids are `<prefix>_<ULID>` (`newId(prefix, idSource)`); a request key is
`<laneId>/<connEpoch>/n<int>` or `.../s<base64url>` (`encodeRequestKey`, `parseRequestKey`). Times are
RFC 3339 UTC with milliseconds. `dedupeKey.*`, `notificationKey` and `prObservationKey` build the keys
the spec defines.

## Client library

`createCoreClient` (`src/client/`) imports no platform module; every effect goes through ports:

```ts
import { createCoreClient } from "@talktalk/protocol";

const client = createCoreClient({
  port, // FramePort: open/send/onFrame/onClose/close (Tauri IPC bridge, socket, or a fake)
  auth: { kind: "bridged" }, // or { kind: "token", token: () => readOwnerToken() }
  clock, // { now(): RFC 3339 }
  scheduler, // { after(ms, cb): cancel }
  ids, // { next(): ULID body }
  client: { kind: "shell", version: "0.1.0" },
});
client.onConnection(({ state, reason, staleSince }) => render(state, reason, staleSince));
const tasks = client.subscribe(["tasks"]);
tasks.onChange(() => render(tasks.rows));
const result = await client.send("task.cancel", { taskId });
```

`connection` is the `core` entity: `connected → reconnecting` at once on close; reconnects back off
250 ms doubling to 5 s; `disconnected` after a `no_listener` close or three consecutive failures
(attempts continue at the 5 s cap); `disconnected(version_mismatch)` on `protocol_mismatch`, with no
further attempts. After 10 s without an inbound frame it pings; no frame within 3 s means the
connection is lost. Every reconnect re-sends `hello`, every active `subscribe` (rows are replaced by
the new snapshot) and every pending command with its original `commandId` (INV-PROTOCOL-007). A frame
that fails decoding closes the port and reconnects.

## Secret-typed fields

`s.secret()` marks a field whose value is a secret. Exactly three exist: `credential.set.args.value`
(owner channel, client → core), `hello.token` (the owner token; `null` from the WebView) and
`lane.hello.laneToken` (INV-PROTOCOL-006). No core → client frame,
row, result, error or `tt` frame has one. `logFrame(schema, frame)` and `errorFrom(code, message,
{ secrets })` replace secret values with `[redacted]`. Adding a secret field anywhere else fails
`test/secrets.test.ts`.

## Invariant registry

`invariants.json` lists every invariant as `{id, statement, layer, owner, slice}`: `id` is
`INV-<AREA>-NNN` (one-segment area), `layer` one of `unit | property | integration | contract | e2e`,
`owner` the OpenSpec change that must test it, `slice` 1–4. A test proves an invariant by naming its id
in the test title. `test/invariant-registry.test.ts` fails on a malformed or duplicate id, an invalid
field, an id a test names but the registry lacks, an unknown owner, and an untested entry whose owner
is archived (`openspec/changes/archive/<date>-<owner>/`).

**Pending rule.** An untested entry whose owner is still active (`openspec/changes/<owner>/`) passes
and is printed as `pending: <id> (<owner>)`. **Strict mode** makes every entry of slice ≤ n require a
test; it fails today by design, listing the Slice 1 ids other changes still have to test:

```sh
bun test packages/protocol/test/invariant-registry.test.ts
TT_INVARIANTS_REQUIRE_SLICE=1 bun test packages/protocol/test/invariant-registry.test.ts
```

## Change control

After `protocol-states-and-wire`, a new entity, state, transition, reason, message, field, command,
topic, error code or registry entry lands only through an OpenSpec change to capability `protocol`,
reviewed by the lead, and `status.json` changes in the same change (parity). Adding optional fields,
messages, commands or topics bumps `minor`; removing or changing the meaning of a name bumps `major`.

```sh
bun test packages/protocol
```
