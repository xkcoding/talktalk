# Proposal

Stage: 06 (implementation, owner-authorized). Slice 1, C8, batch 1.2; spike S4 passed (`spikes/s4-sandboxed-codex/REPORT.md`).

## Why

Codex is the first dispatch target, but its bidirectional app-server requests, item lifecycles and configuration inheritance must be translated precisely to avoid answering the wrong approval or executing with the owner's hooks and MCP servers. A pinned adapter with protocol fixtures gives U1/U2 a verifiable boundary.

Serves `docs/product/vision.md` §4 P1, P3, P4, P5, P6, P7, P8; §5 U1/U2; §6 no steering/fork/rollback; §7 D-004, D-006, D-010, D-013. Architecture OD2 selects Codex and OD7 requires configuration isolation while retaining login. `scripts/baseline/out/baseline.json` has `lanes.byAgent.codex = 98` of `lanes.total = 100`, `relays.decisionRelays = 42`, `authorizations.oneShotGrants = 11`, and `statusPolls.manualPolls = 55`. Current supervision uses coordinator polling and hand-carried decisions (`docs/product/current-state.md` §2/§3).

## What Changes

- Implement stdio app-server initialization, thread/turn/item mapping, interrupt, explicit resume and honest loss handling behind `agent-adapters`.
- Preserve JSON-RPC request identity independently of item identity; distinguish answered acknowledgements from cleared requests and item outcomes.
- Apply the S4-measured process-start `-c` isolation recipe (hooks, apps, memories and default plugins off, `notify=[]`, one inline table per MCP server from `codex mcp list --json`), explicit environment and live isolation assertions (`hooks/list` empty; every MCP entry toolless with null `serverInfo`); keep Codex-owned login without reading its files.
- Run Codex with `externalSandbox` inside the lane profile (S4 variant A; Seatbelt cannot nest).
- Cancel with `turn/interrupt` + `thread/backgroundTerminals/clean` (experimental) and a lane-host command tree kill as fallback; accept S4's interrupt ordering; always allow `decline`.
- Pin the initial protocol to `codex-cli 0.173.0` (S1), generate types, fail on drift, and version replay fixtures with the pin.

Non-goals: other adapters, direct spawning outside `lane-host`, policy decisions, `acceptForSession`, policy amendments, persisted config edits, terminal scraping, steering/fork/rollback, or acceptance of agent self-reports.

## Capabilities

### New Capabilities

- `codex-adapter`: isolated, version-checked Codex app-server sessions with durable request correlation.

### Modified Capabilities

None.

## Impact

Implementation owns only `apps/core/src/adapters/codex/**`, including generated types, drift checks, tests and fixtures. Depends on `agent-adapters` (C2) and spike S4 (passed). Uses C2's lane control port (`killCommandTree()`, `agentRealPath`), which `lane-host` (C7) implements; no same-batch interface is consumed. `protocol` types arrive through C2's contract; persistence, transport, redaction and process effects are injected ports, not imports of same-batch implementations. `decision-relay` owns approval state and `authorization` owns grants.

Guardrails and human checkpoints: owner opt-in is required for an untested version, but cannot waive isolation or required protocol checks. S4 established the isolation recipe and the external sandbox variant; a failed isolation check blocks readiness. Scope widening, credential/external/trust actions and uncertain or incomplete requests go to the owner through `authorization`; no model decides permissions.

Success: all declared replay scenarios match their expected normalized events and replies; zero stale/wrong approvals, inherited hook/MCP executions, forbidden methods, or automatic resends of uncertain turns/answers. Type drift is a red gate. Synthetic replay is not real-agent acceptance; the opt-in contract run and S4 evidence are separate gates.

Risks: the checked-in S1 generated schema differs from current documentation (docs still describe `readableRoots`, which 0.173.0 rejects; `decline` honoured though not listed); `-c` merges and cannot remove MCP entries, so the check relies on toolless entries; `backgroundTerminals/clean` is experimental; the codex process itself can read its credential (lane commands cannot, S4). The design records these limitations and blocks unsupported combinations instead of fabricating fields or replacing the login home.


Owner revision, 2026-12-12: the current offline pin is owner-installed 0.177.3. C7/C5/C9/C10/C14
are merged, and an adapter-local ContractHost may now import the merged lane/store/credentials
implementations for the bounded real-contract harness. Local rebase and schema-only generation are
authorized. Real agent execution remains unrun pending explicit approval of RUN-PLAN.md; older S1/S4
observations and synthetic fixture adaptation do not certify native 0.177.3 behavior.
