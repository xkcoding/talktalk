# Proposal

Stage: 05 (acceptance criteria). Slice 1, C8, batch 1.2. Awaiting owner sign-off and S4 evidence before apply.

## Why

Codex is the first dispatch target, but its bidirectional app-server requests, item lifecycles and configuration inheritance must be translated precisely to avoid answering the wrong approval or executing with the owner's hooks and MCP servers. A pinned adapter with protocol fixtures gives U1/U2 a verifiable boundary.

Serves `docs/product/vision.md` §4 P1, P3, P4, P5, P6, P7, P8; §5 U1/U2; §6 no steering/fork/rollback; §7 D-004, D-006, D-010, D-013. Architecture OD2 selects Codex and OD7 requires configuration isolation while retaining login. `scripts/baseline/out/baseline.json` has `lanes.byAgent.codex = 98` of `lanes.total = 100`, `relays.decisionRelays = 42`, `authorizations.oneShotGrants = 11`, and `statusPolls.manualPolls = 55`. Current supervision uses coordinator polling and hand-carried decisions (`docs/product/current-state.md` §2/§3).

## What Changes

- Implement stdio app-server initialization, thread/turn/item mapping, interrupt, explicit resume and honest loss handling behind `agent-adapters`.
- Preserve JSON-RPC request identity independently of item identity; distinguish answered acknowledgements from cleared requests and item outcomes.
- Apply process-start `-c` isolation, explicit environment and live isolation assertions; keep Codex-owned login without reading its files.
- Pin the initial protocol to `codex-cli 0.173.0` (S1), generate types, fail on drift, and version replay fixtures with the pin.

Non-goals: other adapters, direct spawning outside `lane-host`, policy decisions, `acceptForSession`, policy amendments, persisted config edits, terminal scraping, steering/fork/rollback, or acceptance of agent self-reports.

## Capabilities

### New Capabilities

- `codex-adapter`: isolated, version-checked Codex app-server sessions with durable request correlation.

### Modified Capabilities

None.

## Impact

Implementation owns only `apps/core/src/adapters/codex/**`, including generated types, drift checks, tests and fixtures. Depends on `agent-adapters` (C2) and spike S4. `protocol` types arrive through C2's contract; persistence, transport, redaction and process effects are injected ports, not imports of same-batch implementations. `decision-relay` owns approval state and `authorization` owns grants.

Guardrails and human checkpoints: owner opt-in is required for an untested version, but cannot waive isolation or required protocol checks. S4 must establish the exact isolation recipe and nested/external sandbox variant; a failed probe blocks readiness. Scope widening, credential/external/trust actions and uncertain or incomplete requests go to the owner through `authorization`; no model decides permissions.

Success: all declared replay scenarios match their expected normalized events and replies; zero stale/wrong approvals, inherited hook/MCP executions, forbidden methods, or automatic resends of uncertain turns/answers. Type drift is a red gate. Synthetic replay is not real-agent acceptance; the opt-in contract run and S4 evidence are separate gates.

Risks: the checked-in S1 generated schema differs from current documentation (including sandbox fields and decision availability); exact `-c` merge behaviour is unproven; login kept means Codex processes may access their own credentials. The design records these limitations and blocks unsupported combinations instead of fabricating fields or replacing the login home.
