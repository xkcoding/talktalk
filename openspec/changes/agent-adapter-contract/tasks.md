# Tasks

Implementation plan only; every checkbox remains open at step 05. Apply requires owner sign-off and merged `protocol` (C0). Owned implementation paths: `apps/core/src/adapters/contract.ts`, `packages/testkit/src/agents/**`. Commands referencing new tests run after those files are implemented; they are not authoring-time evidence.

Tests use the existing isolation preload, injected clocks/schedulers/IDs, explicit scrubbed child environments, no real agents/Keychain/network, no sleeps/polling/retries or module mocks (ADR 0003 §2.4). C0 alone edits shared schemas and invariant registry. No root configuration changes belong to this change.

## 1. Contract and identity

- [ ] 1.1 Confirm the merged protocol IDs/errors/origin types and the four proposed C2 invariant registrations match the design; manual: lead verifies C0's merged interface and owner step-05 sign-off, recording any mismatch before coding rather than editing C0 paths.
- [x] 1.2 Define driver/instance/session operations, readiness and capability flags with unsupported/busy/origin refusal cases; add contract documentation and table tests under testkit agents. Verify: `bun test packages/testkit/src/agents/contract.test.ts --randomize --rerun-each 10` and `bun run typecheck`.
- [x] 1.2a Define the lane control port (`agentRealPath`, `killCommandTree()`) with a scripted fake; verify `bun test packages/testkit/src/agents/lane-control.test.ts` covers the cancel-fallback call and the pinned path.
- [x] 1.3 Define fifteen normalized event variants, typed requestKey, source-record identity and response/effect context; add string/number/epoch/lane collision and no-self-report-completion tests. Verify: `bun test packages/testkit/src/agents/identity.test.ts --randomize --rerun-each 10`.

## 2. Deterministic substitutes and replay

- [x] 2.1 Implement scripted in-process sessions with injected scheduling, close/interrupt/resume failure observations and no policy decisions; document script controls beside the code. Verify: `bun test packages/testkit/src/agents/in-process.test.ts --randomize --rerun-each 10`.
- [x] 2.2 Implement the local stdio fake entrypoint and explicit scrubbed env, chunk framing, EOF and malformed-message controls; test parity with the in-process trace. Verify: `bun test packages/testkit/src/agents/stdio.test.ts --randomize --rerun-each 10`.
- [x] 2.3 Implement NDJSON manifest/version/order/expectation validation, strict replay exhaustion and explicit record mode with required scanner; add fixtures and documentation under agents. Verify: `bun test packages/testkit/src/agents/replay.test.ts --randomize --rerun-each 10`.
- [x] 2.4 Add negative controls for missing/unsafe fixtures, unexpected outbound decisions, forbidden real CLI access and swallowed isolation errors; record passed/total variant and refusal counts. Verify: `bun test packages/testkit/src/agents/safety.test.ts --randomize --rerun-each 10`.

## 3. Integration and delivery gates

- [x] 3.1 Run the shared conformance suite against both fake modes and verify all fifteen event variants and all scenario families have assertions; verify invariant registration read-only. Verify: `bun test packages/testkit/src/agents packages/protocol/test/invariant-registry.test.ts --randomize --rerun-each 10`.
- [x] 3.2 Run final repository gates and attach their actual summary, keeping any unrelated failure visible; verify: `openspec validate --all --strict` and `bun run check:fast`. Do not report implementation done with a red gate, and do not edit another change's owned files to make it green.
