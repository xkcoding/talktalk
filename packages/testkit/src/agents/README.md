# Agent adapter contract and fake agents

OpenSpec change `agent-adapter-contract` (capability `agent-adapters`, overview §2.5). Test-only
except `contract.ts`.

## Contract (`contract.ts`)

The canonical file is `apps/core/src/adapters/contract.ts`; `contract.ts` here is a byte-identical
copy because packages may not import apps (dependency-cruiser `packages-never-import-apps`).
`contract.test.ts` fails when the two differ. Both import `@talktalk/protocol` by path
(`../../../../packages/protocol/src/index.ts`) until the workspace dependency is declared.

| Part                                             | What it fixes                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AgentDriver`                                    | `kind`, `capabilities()`, `discover(instance)` (readiness facts only, never reads credential files or starts a task), `start({instance, identity, ports, onEvent})`                                                                                                                                                                                                                                                                                                       |
| `InstanceConfig`, `Readiness`, `readinessFrom`   | `not_installed`, `not_logged_in`, `untested` (version outside `testedVersions` without an owner opt-in for that exact version), `ready`; `coverageGaps` lists every action class not declared `gated` and stays visible after an opt-in                                                                                                                                                                                                                                   |
| `Capabilities`                                   | tested versions, resume, cancel, structured questions, approval coverage per `ACTION_KINDS` entry (missing = `unknown`), own sandbox, outer-sandbox compatibility, config isolation, whether tool denial ends a turn                                                                                                                                                                                                                                                      |
| `SessionIdentity`                                | `{taskId, attemptId, generation, laneId, instanceId, connEpoch}`, immutable, carried as every event's `origin`                                                                                                                                                                                                                                                                                                                                                            |
| `AgentSession`                                   | `send` (new turn only), `respond`, `interrupt` (resolves on submission; the outcome is a later `turn.completed`), `resume` (explicit instruction, advertised support, new epoch), `close` (stops the transport; not a cancel, not success), `snapshot`                                                                                                                                                                                                                    |
| `OpResult` / `Refusal`                           | `unsupported`, `invalid_origin`, `not_ready`, `busy`, `transport_lost`, `protocol_error`, each with a reason slug; refused answers keep their `requestKey`                                                                                                                                                                                                                                                                                                                |
| `EffectContext`, `checkOrigin`, `requestStateOk` | `outboxId`, `claimEpoch`, attempt, lane, epoch and protocol `SendPreconditions`; a mismatch is refused before any write; an answer also needs its `requestKey` and `approvalState`/`questionState` `sending`                                                                                                                                                                                                                                                              |
| `WritePort`                                      | the caller's final gate (lane-host relay); `written: false` is a refusal, a rejected promise is an unknown outcome that is never resent; `WriteAccepted` is local acceptance, not an agent acknowledgement                                                                                                                                                                                                                                                                |
| `LaneControlPort`, `cancelWithFallback`          | `agentRealPath` pinned at lane start, `commandProcesses()` lists surviving command pids, `killCommandTree()` kills command processes only; the interrupt step must return the observed `turn.completed` and clean a `Confirmed` response (a locally accepted write does not type-check); each step is bounded on the injected Scheduler and a rejecting step counts as failed; then the kill runs if the adapter or the lane still sees a command; the session stays open |
| `AgentEvent` (15 variants, `EVENT_TYPES`)        | envelope `{type, origin, observedAt (injected clock), source, historical?, vendor?}`; `source` is `journal {laneId, connEpoch, journalOffset}` or `exit {laneId, connEpoch}`; a replayed line keeps its source                                                                                                                                                                                                                                                            |
| `RequestRef`, `requestKeyOf`                     | `{laneId, connEpoch, rpcId}` encoded with C0's `encodeRequestKey`: number `0` and string `"0"` differ, another lane or epoch differs, an unsafe numeric id is refused, `itemId` is never the key                                                                                                                                                                                                                                                                          |

Events are observations. No variant marks a task accepted or done; `turn.completed` and
`item.completed` are separate facts; `item.completed.status` never turns `declined` into
`completed`; usage counters the agent did not report are absent; resumed history is `historical`
and never opens a request.

## Fake agents

`FakeDriver` (`session.ts`) runs one script per session in either mode; both share `ScriptEngine`
(`engine.ts`, the agent side) and `Normalizer` (`normalizer.ts`, the adapter side), so they produce
the same trace:

- `in-process`: no byte I/O; the engine starts on a later macrotask (like a child process), then calls straight into the session. Tests await readiness gates in both modes.
- `stdio`: `stdio-agent.ts` runs as a local Bun child with an explicit environment (`PATH` with the
  isolation stand-ins first, the isolation's temp `HOME` and `TMPDIR`, `TT_FAKE_AGENT=1`; nothing
  else). Lines are framed with protocol's `FrameDecoder`; `chunkSize` splits every agent line into
  byte chunks (also inside UTF-8 characters).

Defaults never invoke a real agent, the Keychain or a non-local network; discovery uses a scripted
probe and never executes `executablePath`. Ports are deterministic (`ports.ts`): `VirtualScheduler`
(callbacks run only in `advance`), `virtualClock`, `RecordingWritePort` (queue a refusal or an
unknown outcome with `then`), `EventLog.until` (register a gate before the action), and builders
`testIdentity`, `testInstance`, `effectContext`. `ScriptedLaneControl` (`lane-control.ts`) resolves the
agent path once and kills a scripted pid list.

### Script controls (`script.ts`)

| Step                  | Agent behaviour                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------- |
| `emit(frame)`         | writes one line (one journal offset)                                                                 |
| `expect(frame)`       | waits for the client's next line; a different line fails (`outbound_mismatch`) and the agent exits 3 |
| `delay(ms)`           | waits `ms` on the caller's `VirtualScheduler` (stdio: `$fake delay` → parent schedules `$fake tick`) |
| `raw(text)`           | writes a malformed line (one journal offset)                                                         |
| `redeliver(ordinal)`  | re-delivers an earlier line with its original offset (journal replay, duplicate delivery)            |
| `exit(code, signal?)` | ends the stream and exits; last step only                                                            |

Client lines after the script ended fail (`unexpected_outbound`); closing the session before the
script ended fails (`not_exhausted`). Failures go to `session.failures`, never into the event stream.

### Fake dialect

Agent → client: notifications `session/started`, `session/resumed`, `turn/started`, `message/delta`,
`message/completed`, `item/started`, `item/completed`, `request/resolved {requestId}`, `plan/updated`,
`usage`, `turn/completed`, `error`; server requests `{id, method: "request/approval" | "request/question",
params}`; `params.historical: true` marks resumed history. Unknown notifications are ignored; an
unknown request or a malformed line becomes `session.error{protocol_error}`. Client → agent:
`turn/start`, `turn/interrupt`, `session/resume` (ids 1, 2, … per connection) and responses
`{id, result: {decision} | {answers}}`. `request.resolved.resolution` is `answered` when the write was
accepted, `ambiguous` when its outcome is unknown, `cleared` otherwise.

## Conformance suite (`conformance.ts`, `families.ts`, `audit.ts`)

`families.ts` holds the scenario families (lifecycle, interrupt-reordered, disconnect-after-send,
malformed-duplicate, resume, one per refusal code). Each has a fake agent script, a client plan
that uses only `AgentSession` calls and event gates, and the expected event types, operation
results (`ok` or `code:reason`) and number of admitted writes. `defineConformanceSuite(target)`
registers them (plus the identity families in `families-identity.ts`: id types and epochs in the key, request keys on refusals, redelivered resolved requests, unknown write outcomes) for any driver; `fakeTarget(mode)` is the fake. Results are compared by refusal code unless the target sets `exactReasons`; the audit uses the driver's own `capabilities()`; `instanceFor(identity)` supplies the driver's instance configuration. A real adapter supplies
`driverFor(scenario, scheduler)` (its agent side plays the family, e.g. from replay fixtures),
its `capabilityMethods` (wire methods per optional capability) and `agentFailures(run)`. Every
case also runs `auditRun`, which replays events and write attempts in order (`RecordingWritePort`
records every attempt, including refused and unknown ones, with the number of events seen before
it) and reports cross-lane answers, lost request identity (an answer to a request that its context
did not authorize, that is not open, historical or resolved), foreign event origins, emulation of
an unadvertised capability, self-reported completion, resent effects, and isolation violations.
After the suite, 15/15 event variants and all six refusal codes must have been exercised.

## Fixtures (`replay.ts`, `fixtures/`)

`<agent>-<scenario>-<cliVersion>.ndjson` plus `<…>.expected.ndjson`:

- Line 1, manifest: `formatVersion` (1), `agent`, `cliVersion`, `protocolFingerprint`, `scenario`,
  `provenance` (`synthetic` | `recorded`), `redaction {rule, revision, credentialSafe}`. The file name
  must match the manifest.
- Records: strictly increasing `ordinal`, `direction` (`agent-to-client`, `client-to-agent`, `control`),
  one `connEpoch`, optional non-decreasing logical `at`, and a `frame` or a `control`
  (`delay {ms}`, `malformed {text}`, `redeliver {of}`, `exit {code, signal?}`).
- Expectation file: one normalized event per line without `origin` and `observedAt`; request keys,
  sources and decisions are compared exactly. Replay uses fixed ids (`replayIdentity`).

`replay(fixture, mode, {chunkSize})` plays the client side (each client record becomes the matching
session call once the preceding agent lines arrived) and `checkReplay` reports every difference:
agent-side failures, outbound lines, each expected event, origins. A missing fixture or expectation
file is `fixture_missing`; any validation problem is `fixture_invalid`; messages never echo content.

Record mode (`record.ts`) is a separate entrypoint: `recordFixture(capture, {scanner, sink, env})`
refuses CI (`CI`, `GITHUB_ACTIONS`), needs a scanner, scans both files before writing and refuses
any finding (`unsafe_capture`, rule names only), writes new files only through `confinedSink(dir)`,
and records the scanner in the manifest. `syntheticScanner` is for tests and is never
`credentialSafe`. Strings at the declared `volatile` (frame) and `volatileEvents` (expected event)
paths, and only there, are replaced by one bijection (`volatile-1`, …) across both files; ids,
methods, request ids, decisions, kinds and action scope can never be volatile.
