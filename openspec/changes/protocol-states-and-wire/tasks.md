# Tasks

Paths: `packages/protocol/**` and `design/system/status.json` (overview §11.2), plus the paths overview §11.2 also assigns to C0 (`design/system/status.ts` and `design/system/icons.ts` regenerated only, the parity hook in `design/scripts/status.ts`, mirror rows in `design/system/states.md` §6.2, and `bun.lock` for the one dev dependency). Every test runs under the isolation preload (`packages/protocol/bunfig.toml`) with injected clock, scheduler and ids; no sockets, wall clock or sleeps (ADR 0003 §2.4). Each test that proves an invariant names its id in the test title.

## 1. State table, guard and notify rules

- [x] 1.1 Add `fast-check` as an exact-pinned devDependency of `@talktalk/protocol` (ADR 0003 §2.4; newest version older than the 3-day quarantine) and verify `bun install --frozen-lockfile` succeeds and `bun pm ls --all | grep fast-check` shows it
- [x] 1.2 Write `src/states.ts` (all 12 entities incl. `question` (G-18), design.md D1 table) and `src/risks.ts` with derived types; verify `bun run typecheck` passes and `bun test packages/protocol/test/states.test.ts` asserts the entity list, owners, every task/approval/question/agent/step/credential/core transition list and reason list from the spec scenarios (table-driven)
- [x] 1.3 Write `src/guard.ts` (`transition`, `isTerminal`) and verify `bun test packages/protocol/test/guard.test.ts` passes, including the test "INV-PROTOCOL-003 guard accepts exactly the listed pairs" that enumerates every ordered state pair of every entity
- [x] 1.4 Write `src/notify.ts` and `offersFor` in `src/risks.ts`; verify `bun test packages/protocol/test/notify.test.ts` asserts the notify-always list, `blocked` by reason (incl. `remote_diverged`), the predicate id registry (`ci_green`), `awaiting_merge` only with `ci_green`, and tier-3 offers `[allow_once, deny]`
- [x] 1.5 Verify `states.ts`, `risks.ts`, `guard.ts`, `notify.ts`, `parity.ts` import nothing outside that set: `bun test packages/protocol/test/imports.test.ts` parses their import specifiers and fails on any other

## 2. Registry gap additions and parity

- [x] 2.1 Add to `design/system/status.json` exactly the keys of design.md D3 (states, G-13 and G-14 transitions incl. `queued → outcome_unknown`, reasons of G-14 (`setup_unconfirmed`) and G-15…G-17, entities `agent` and `question` (G-18), risk `trust_config`, reason copy), removing nothing; run `bun --cwd=design run status:build` and verify `git diff --stat design/system` lists only `status.json`, `status.ts`, `icons.ts` and `bun --cwd=design run status:check` passes the existing validations
- [x] 2.2 Write `src/parity.ts` (`checkStatusParity`, `formatParityProblem`) and `test/status-parity.test.ts` with "INV-PROTOCOL-001 status.json and protocol key sets are equal" plus one in-memory mutation per problem kind (extra/missing entity, owner, state, transition, reason, notify, notifyWhen, risk, tier) and one visual-only change that must pass; verify `bun test packages/protocol/test/status-parity.test.ts` passes
- [x] 2.3 Replace the "not checked yet" branch of `design/scripts/status.ts` check mode with a call to `checkStatusParity` (missing module = error); verify `bun --cwd=design run status:check` exits 0 and prints the compared entity, state, transition, reason and risk counts — manual (once): the lead adds `task.paused` to `status.json` locally, sees `status:check` exit non-zero with `parity: task.paused missing in protocol`, and reverts
- [ ] 2.4 Add the mirror rows for `task.finalizing`, `task.awaiting_merge`, entities `agent` and `question` and risk `trust_config` to `design/system/states.md` §6.2 — manual: the owner (or lead) checks that every added row matches `status.json` label, glyph, kind and placements

## 3. Projection fields, ids, times, keys, errors

- [x] 3.1 Write `src/schema.ts` (D4 DSL incl. `s.secret()`, schema walker) and verify `bun test packages/protocol/test/schema.test.ts` covers decode success, each failure path, unknown-field dropping, safe-integer bounds and string limits
- [x] 3.2 Write `src/ids.ts`, `src/time.ts`, `src/keys.ts` (prefixed ULIDs, `requestKey` encode/parse, RFC 3339 check, dedupe and notification key builders); verify `bun test packages/protocol/test/ids.test.ts` asserts wrong-prefix rejection, `lane_…/1/n41`, `lane_…/1/sYS9i` for `"a/b"`, round-trip of `requestKey` for numeric and string ids, every dedupe key format and the pull-request observation key (with `ciState`) from the spec
- [x] 3.3 Write the state-row base schema and verify `bun test packages/protocol/test/projection.test.ts` passes "INV-PROTOCOL-002 every state row has state, since, asOf, version and a registered reason" over every entity × state (missing field, unregistered reason, reason on a reasonless state)
- [x] 3.4 Export `CONTROL_STATES` and the send-gate precondition schema (D18); verify `bun test packages/protocol/test/control-version.test.ts` asserts the exact set of states that bump `controlVersion` (none of `running`, `waiting_approval`, `blocked`, `awaiting_review`, `awaiting_merge`) and the precondition fields `{controlVersion, attemptGeneration, mandateVersion, approvalState?, questionState?, requestKey?}` (no task row `version`)
- [x] 3.5 Write `src/errors.ts` (code registry, fixed retryability, `errorFrom` with redaction, unknown-code mapping to `internal`); verify `bun test packages/protocol/test/errors.test.ts` asserts retryable is true exactly for `unavailable`, `read_only`, `timeout`

## 4. Framing

- [x] 4.1 Write `src/framing.ts` (`FrameDecoder`, `encodeFrame`, `logFrame`, per-channel limits); verify `bun test packages/protocol/test/framing.test.ts` passes property tests for arbitrary chunk splits (including inside multi-byte UTF-8), `frame_too_large` at limit + 1 byte without buffering the remainder, `malformed_frame` for non-JSON, non-object and missing `type`

## 5. Owner channel schemas

- [x] 5.1 Write `src/owner/messages.ts`, `src/owner/topics.ts` and `src/version.ts` (`{major: 1, minor: 0}`); verify `bun test packages/protocol/test/owner-messages.test.ts` round-trips a fixture of every message type and rejects one fixture per required field (generated by the schema walker), asserts chunked snapshot and `row: null` decoding, and asserts `hello.client.kind`/`mode` values, that the shared check `notifyOnlyAllows(frame)` permits only `subscribe` to `attention`, `unsubscribe` and `ping`, and that `presenceAllowed(client)` accepts `presence` only from `shell` clients in `full` mode
- [x] 5.2 Write `src/owner/rows.ts` (D14) and verify `bun test packages/protocol/test/rows.test.ts` round-trips each row entity, rejects approval/question/attention rows without origin fields, rejects `settings.update` carrying `notificationPermission`, rejects `core` rows from the core, and accepts a row with an unknown optional field
- [x] 5.3 Write `src/owner/commands.ts` (D13, 25 commands incl. `question.resend`); verify `bun test packages/protocol/test/commands.test.ts` asserts the exact name set, one valid and one invalid fixture per required argument, `review`/`propose` dispatch kinds rejected, and tier-3 `allow_for_task` rejected by the shared check `answerAllowed(offers, decision)`
- [x] 5.4 Verify "INV-PROTOCOL-005 no frame is applied without decoding": `bun test packages/protocol/test/decode-gate.test.ts` feeds every owner, lane and `tt` decoder generated invalid frames (fast-check) and asserts each returns an error and no value

## 6. Lane-host and tt channel schemas

- [x] 6.1 Write `src/lane/messages.ts` and `src/tt/messages.ts` (D15, op allowlist); verify `bun test packages/protocol/test/lane-tt.test.ts` round-trips every message, rejects absolute and `..` artifact paths, and asserts that every owner command name and every reserved op maps to `not_permitted` via the shared `ttOpAllowed(op)`

## 7. Secret-typed fields

- [x] 7.1 Verify "INV-PROTOCOL-006 secret fields only where allowlisted": `bun test packages/protocol/test/secrets.test.ts` walks all schemas and asserts the secret path set equals `{credential.set.args.value, hello.token, lane.hello.laneToken}` (`hello.token` per lead amendment 12.2), `logFrame` replaces each with `[redacted]`, and generated core → client frames seeded with a secret marker never contain the marker

## 8. Client transport library

- [x] 8.1 Write `src/client/ports.ts`, `backoff.ts`, `store.ts`, `client.ts` (D10) with a fake frame port and fake scheduler in `test/support/`; verify `bun test packages/protocol/test/client-connection.test.ts` covers `connected → reconnecting` on close, backoff 250→5000 ms, `disconnected` on `no_listener` and after 3 failures, no attempts after `protocol_mismatch`, heartbeat timeout, and bridged `hello` with `token: null`
- [x] 8.2 Verify snapshot and change handling: `bun test packages/protocol/test/client-store.test.ts` covers chunk buffering, replacement on reconnect (rows absent from the new snapshot are dropped), duplicate `seq` dropped, `seq` gaps accepted, malformed frame → close and reconnect
- [x] 8.3 Verify "INV-PROTOCOL-007 one send maps to one commandId": `bun test packages/protocol/test/client-commands.test.ts` runs a fast-check model of sends interleaved with drops and reconnects and asserts every resend reuses its `commandId`, and that an idle connected client sends only `ping` over 100 ticks of 10 s
- [x] 8.4 Verify the client is platform-free: `bun test packages/protocol/test/imports.test.ts` also fails if any file under `src/client/` imports `bun`, `bun:*`, `node:*` or `@tauri-apps/*`

## 9. Invariant registry

- [x] 9.1 Seed `invariants.json` with the 114 entries of design.md D9 (statements of new ids copied from their owners' specs) (`id`, `statement`, `layer`, `owner`, `slice`); verify `bun test packages/protocol/test/registry-seed.test.ts` asserts the exact id set, each owner change id, and that the 19 §10.1 ids are present
- [x] 9.2 Extend `test/invariant-registry.test.ts` with field validation, owner resolution (active / archived / unknown), pending reporting and `TT_INVARIANTS_REQUIRE_SLICE`; verify `bun test packages/protocol/test/invariant-registry.test.ts` passes and prints the pending entries, and `bun test packages/protocol/test/registry-rules.test.ts` covers each rule on an in-memory registry and a temp `openspec/changes` tree
- [x] 9.3 Verify strict mode fails today as intended: `TT_INVARIANTS_REQUIRE_SLICE=1 bun test packages/protocol/test/invariant-registry.test.ts` exits non-zero listing the untested Slice 1 ids owned by other changes (run as `! TT_INVARIANTS_REQUIRE_SLICE=1 bun test …`), and `grep -rlE "INV-PROTOCOL-00(1|2|3|5|6|7)" packages/protocol/test | wc -l` prints at least 6

## 10. Package entry and documentation

- [x] 10.1 Re-export every public symbol from `src/index.ts`; verify `bun scripts/ratchet/run.ts --metric knip` passes at baseline 0, `bun run deps:check` passes, and `bun scripts/ratchet/run.ts --metric lines` passes (no file over 400 lines)
- [ ] 10.2 Rewrite `packages/protocol/README.md`: state table and parity rule, channels and framing, client library usage, secret-field rule, registry entry format, pending rule and strict mode, change-control rule; manual: the lead checks every rule in the spec is described and every example command in the README runs as written

## 11. Integration

- [x] 11.1 Run `bun test packages/protocol --rerun-each 10` and verify it passes with no flaky test
- [x] 11.2 Run `openspec validate --all --strict` and `bun run check:fast`; verify both pass and paste their output into the PR description

## 12. Lead amendments (2026-12-10)

- [x] 12.1 D1 cleanup (scope widened by the lead): delete `design/prototypes/heroui/src/status/proposed.ts`, point its importers at the registry keys, drop its proposal-only glyphs from `icons.json`, reword the two catalogue lines in `states.tsx` that contained 就绪; verify `bun run --cwd=design verify` exits 0 — manual: the D1 screen baselines (`design/screens/{lanes-board,needs-you,lane-detail,review,outcome-unknown,settings}/baseline/*.png`) are unchanged; evidence: the 76 D1 state captures rendered from the old and the new build in the same browser are byte-identical
- [x] 12.2 Owner token secret-typed (spec amendment, AGENTS.md N2): `hello.token` becomes `s.secret()`; verify `bun test packages/protocol/test/secrets.test.ts` asserts the three-field allowlist and that `logFrame` redacts `hello.token`

## Workflow follow-up

- After C0 merges, other changes' proposed invariant ids are registered by lead-reviewed follow-ups to capability `protocol` before those changes are applied.
- C16 (`slice1-closed-loop-e2e`) runs `TT_INVARIANTS_REQUIRE_SLICE=1 bun test packages/protocol/test/invariant-registry.test.ts` as part of the Slice 1 exit.
