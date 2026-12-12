# Tasks

Implementation plan only; apply requires owner sign-off and merged `protocol` (C0) and `core-store` (C1). Implementation, tests, peer adapters, fixtures and local docs stay in `apps/core/src/transport/**`, except the owner-authorized production scheduler correction in `apps/core/src/kernel/ports.ts`. C4/C6/C7/C16 own bridge, startup, sandbox and module integration. Future test commands below are not claims of current execution.

Use ADR 0003 §2.4 isolation: temporary HOME/control roots, fake token and peer ports, injected clocks/IDs/scheduler, real temporary SQLite/Unix sockets only in integration cases, no real agents/Keychain/network, no sleeps/polling/retries/module mocks. S4's real sandbox result remains a separate integration gate.

## 1. Protocol boundary and authentication

- [x] 1.1 Confirm C0/C1 interfaces for immutable committed view, snapshot boundaries/tombstones/change identity, receipt fingerprints and helper registration verifiers; manual: lead checks merged types and INV-TRANSPORT-001/002/003 plus INV-PROTOCOL-004 registration before apply; request follow-up from their owners if absent.
- [x] 1.2 Implement safe socket binding/path-byte limits/ownership/mode checks and singleton-bind authorization; add collision, symlink and no-TCP-fallback tests and endpoint docs. Verify: `bun test apps/core/src/transport/bind.test.ts --randomize --rerun-each 10`.
- [x] 1.3 Implement injected peer UID/PID/sandbox checks and owner/helper token audience, lifetime and revocation rules; add the full negative matrix, secret-safe diagnostics and native adapter fake tests. Verify: `bun test apps/core/src/transport/auth.test.ts --randomize --rerun-each 10`.
- [x] 1.4 Implement bounded NDJSON framing, hello/welcome negotiation, principal-bound operation allowlists and command ingress; add pre-auth/version/cross-lane/forged-actor cases. Verify: `bun test apps/core/src/transport/ingress.test.ts --randomize --rerun-each 10`.

## 2. Snapshot stream and durable commands

- [x] 2.1 Implement the atomic committed-view handoff and immutable row/tombstone streaming, with same-seq multirow changes and unsubscribed-seq gaps; add deterministic commit/rollback interleaving tests. Verify: `bun test apps/core/src/transport/snapshot.test.ts --randomize --rerun-each 10`.
- [x] 2.2 Implement fresh-snapshot reconnect, snapshot completion boundaries, old-connection fencing and bounded queues; test deletes while offline, partial snapshot loss and slow consumers across 15 synthetic lane identities. Verify: `bun test apps/core/src/transport/reconnect.test.ts --randomize --rerun-each 10`.
- [x] 2.2a Accept `presence` frames (shell, full mode only), deliver them and disconnect notices to a registered presence sink, no receipt or audit row. Verify: `bun test apps/core/src/transport/presence.test.ts` with a fake sink covers delivery, disconnect notice and `not_permitted` for other client kinds.
- [x] 2.3 Integrate durable command receipts through the C1 port, with lost-result reconnect, payload-ID conflict and no once-effect resend; document result/commit ordering. Verify: `bun test apps/core/src/transport/receipts.test.ts --randomize --rerun-each 10`.

## 3. Integration and delivery gates

- [x] 3.1 Exercise the native owner/helper socket server using a temporary root and real Unix clients; manual: verify actual 0700/0600 modes and macOS kernel peer IDs, and review S4/C7 evidence that a sandboxed peer is rejected even with a known test token and cannot connect through denied paths. If peer classification is indeterminate, keep the release gate red; no UID-only fallback.
- [x] 3.2 Run owned deterministic tests, snapshot/store integration and read-only invariant consistency; verify: `bun test apps/core/src/transport packages/protocol/test/invariant-registry.test.ts --randomize --rerun-each 10`. Attach passed/total rejection, race and receipt counts; distinguish native/S4 evidence from fake results.
- [x] 3.3 Run final repository gates and attach actual summaries; verify: `openspec validate --all --strict` and `bun run check:fast`. Do not change another lane's files to mask unrelated failures.

## 4. Cross-review regressions

Every fix below starts with an observed failing assertion; its commit quotes the failure.
The reopened original tasks are rechecked after their regression coverage passes.

- [x] 4.1 Chain production scheduler delays above the native timer maximum; verify long owner/helper expiry using `systemPorts`, not fake time. Verify: `bun test apps/core/src/transport/scheduler.test.ts`.
- [x] 4.2 Preserve ordered frames under bounded ingress backpressure and replace the ineffective flood test. Verify: `bun test apps/core/src/transport/ingress.test.ts`.
- [x] 4.3 Honor C0 endpoint frame limits (owner 1 MiB, helper 16 MiB) and correct the spec/design. Verify: `bun test apps/core/src/transport/ingress.test.ts`.
- [x] 4.4 Remove raw helper tokens before invoking any lane hook. Verify: `bun test apps/core/src/transport/ingress.test.ts`.
- [x] 4.5 Use committed read-only helper snapshots, preserve authentication in read_only mode, and close revoked live sessions. Verify: `bun test apps/core/src/transport/auth.test.ts`.
- [x] 4.6 Self-test native peer inspection at startup and expose a typed owner repair condition when unavailable. Verify: `bun test apps/core/src/transport/native.test.ts`.
- [x] 4.7 Cap all accepted connections and reject failed peer inspections before hello. Verify: `bun test apps/core/src/transport/native.test.ts`.
- [x] 4.8 Contain throwing presence/disconnect callbacks without preventing cleanup or other clients. Verify: `bun test apps/core/src/transport/presence.test.ts`.
- [x] 4.9 Distinguish permanent subscription/row limits from retryable resnapshot overflow. Verify: `bun test apps/core/src/transport/reconnect.test.ts`.
- [x] 4.10 Investigate audit-token sandbox classification without variadic FFI; use the owner-authorized documented residual-risk path if unavailable. Verify: `bun test apps/core/src/transport/peer-contract.test.ts`; manual: review the native ABI and design risk statement.

## 5. Missing acceptance coverage and delivery

- [x] 5.1 Emit redacted, bounded rejection records for token/scope confusion without raw tokens or claimed identity leakage. Verify: `bun test apps/core/src/transport/ingress.test.ts`.
- [x] 5.2 Enforce server-owned helper connection fencing and retain the hello deadline across slow laneWelcome. Verify: `bun test apps/core/src/transport/fencing.test.ts apps/core/src/transport/ingress.test.ts`.
- [x] 5.3 Verify native no-INET listeners, stale takeover, real-registry live revocation, slow-consumer drain/caps and continued service for healthy clients. Verify: `bun test apps/core/src/transport/native.test.ts`.
- [x] 5.4 Re-run all reopened task commands and final gates; report each review finding and exit code. Verify: `bun test apps/core/src/transport --rerun-each 10`, `openspec validate --all --strict`, `bun run check:fast`, `bun run check`, `committed --config committed.toml origin/main..HEAD`.


## 6. Cross-review round two

- [x] 6.1 N1: Dispatch bounded, callId-keyed tt work without blocking ordered lane observations; fence late results and enforce call deadlines. Verify: `bun test apps/core/src/transport/lane-calls.test.ts`.
- [x] 6.2 N5: Remove peer inspection overrides from the production API; retain only an internal test factory. Verify: `bun test apps/core/src/transport/native.test.ts` and `bun run typecheck`.
- [x] 6.3 N2: Identify only the startup probe's own connection; concurrent clients cannot alter its result. Verify: `bun test apps/core/src/transport/native.test.ts`.
- [x] 6.4 N3: Limit pre-hello frames to 64 KiB and switch limits only after authentication, including coalesced reads. Verify: `bun test apps/core/src/transport/handshake-limit.test.ts`.
- [x] 6.5 N4: Persist redacted rejection audits with bounded rate handling and distinct connection_limit diagnostics. Verify: `bun test apps/core/src/transport/rejections.test.ts apps/core/src/transport/native.test.ts`.
- [x] 6.6 F9: Fail oversized projections only within their subscription; retain the connection and other subscriptions. Verify: `bun test apps/core/src/transport/reconnect.test.ts apps/core/src/transport/native.test.ts`.
- [x] 6.7 Remove the design-text grep test; verify native slot release and terminal-observer live helper revocation. Verify: `bun test apps/core/src/transport/peer-contract.test.ts apps/core/src/transport/native.test.ts`.
- [x] 6.8 Run all final gates including installed design dependencies and record exit codes. Verify: `bun test transport --rerun-each 10`, `openspec validate --all --strict`, `bun run check:fast`, `bun run check`, `committed --config committed.toml origin/main..HEAD`.


## 7. Cross-review round three

- [x] 7.1 R1: Run only asks beside a per-lane serial queue; preserve report/artifact and exit order. Verify: `bun test apps/core/src/transport/lane-order.test.ts apps/core/src/transport/lane-calls.test.ts`.
- [x] 7.2 R2: Abort tt hooks on disconnect; retain per-lane in-flight accounting and callId deduplication across reconnects until hooks settle. Restate writer-I/O and accepted PID-reuse risks. Verify: `bun test apps/core/src/transport/call-reconnect.test.ts apps/core/src/transport/lane-order.test.ts apps/core/src/transport/fencing.test.ts`.
- [x] 7.3 Re-run final gates including design and record exit codes. Verify: `bun test transport --rerun-each 10`, `openspec validate --all --strict`, `bun run check:fast`, `bun run check`, `committed --config committed.toml origin/main..HEAD`.
