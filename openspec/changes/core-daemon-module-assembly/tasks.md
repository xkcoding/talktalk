# Tasks: core-daemon-module-assembly (C6 follow-up)

Owned paths: `apps/core/src/daemon/**`, `apps/core/src/main.ts` and, under the lead’s option A
decision, the stub export in `apps/core/src/modules.ts`. Tests follow ADR 0003
§2.4 (injected ports, temp roots, no wall clock, no sleeps). Red first: each test below is written
before its code and must fail against `3f2a8171` (quote the failure in the PR, AGENTS R11).

## 0. Daemon CI fixtures

- [x] 0.1 Created the target parent before lifecycle mkdtemp to fix ENOENT on fresh main checkouts. Superseded by 0.2, which uses private socket roots. Task 6.8 removes the redundant mkdir while preserving the original red evidence. Verify from a checkout without target/: `bun test apps/core/src/daemon/lifecycle.test.ts -t 'serve accepts|startup deadline' --seed=37` (three passes).
- [x] 0.2 Prefer TT_TEST_SOCKET_ROOT and fall back to a private short system temporary directory when daemon socket paths cannot fit. Verify: `TT_TEST_SOCKET_ROOT="$PWD/target" bun test apps/core/src/daemon/socket-root.test.ts apps/core/src/daemon/instance.test.ts apps/core/src/daemon/startup.test.ts apps/core/src/daemon/e2e-lifecycle.test.ts apps/core/src/daemon/acceptance.test.ts` from a deep checkout.

## 1. Registry check

- [x] 1.1 Add `CoreRegistry` (`apps/core/src/daemon/registry.ts`): record effect and executor types through overrides that call `super`, `registerDedicated(type)`, `check()` with typed errors `missing_executor`, `duplicate_executor` (including executor plus dedicated, and the base class duplicate translated), `undeclared_effect`, each naming the type, and sealing after `check()` so `registerEffect`, `registerExecutor`, `registerDedicated` and `registerRecoveryHook` throw `invalid_phase`. Verify: `bun test apps/core/src/daemon/registry.test.ts` covers every case above plus an owner-driven `verification.final` passing; the tests fail before the file exists.

## 2. Boot phases

- [x] 2.1 Extend `startCore` (`apps/core/src/daemon/lifecycle.ts`) with optional `assemble`, `start` (returns a closable resource that stops started modules in reverse) and `check` phases with codes `module_graph_invalid`, `module_start_failed` and `module_executors_invalid`, a typed module error whose subject becomes the log message, and the close order worker, server, modules, store, instance. Existing harness cases stay green unchanged. Verify: `bun test apps/core/src/daemon/assembly.test.ts apps/core/src/daemon/lifecycle.test.ts` where `assembly.test.ts` asserts the full order of the spec scenario "Normal order", each new failure code with no listen call and the store closed, partial start stopped in reverse, and shutdown order; the new cases fail before the phases exist.
- [x] 2.2 Readiness after recovery: with a start step that registers a recovery hook blocked on a promise, assert no listen call, no `ready` log and no startup record reset while blocked; after release, register, listen, worker start and ready in order; when the hook throws, `recovery_failed`, no listen, modules stopped. Verify: `bun test apps/core/src/daemon/assembly.test.ts -t "ready only after recovery"`.

## 3. Module graph and ports in `serve`

- [x] 3.1 Change `CoreModule` (`apps/core/src/daemon/module.ts`) to `name`, optional `declare`, `start`, `register` and `stop`; add `ModuleGraph` and `BuildModules`. Change `serve(root, build, coreVersion, home?, ports?)` to resolve ports (default `systemPorts()`), call `build(ports)` in the assemble phase after the lock, use the graph's registry or a new `CoreRegistry`, construct `OwnerTokenFile` with the system random source, and pass `start`, `check` and module `stop` to `startCore`. Update `launchd-probe.ts` and the `serve` callers in `lifecycle.test.ts` and `log.test.ts` to a builder. Verify: `bun test apps/core/src/daemon/lifecycle.test.ts apps/core/src/daemon/log.test.ts apps/core/src/daemon/assembly.test.ts -t "ports"` where the new port tests assert the default ports are the system clock, scheduler and random, and that the lock loser never calls the builder.
- [x] 3.2 Production entry: `main.ts` `Serve` becomes `(dir, build: BuildModules) => Promise<number>` with no ports parameter, and `serve` is called without ports. Wire the production builder per the production builder decision in `proposal.md`. Verify: `bun test apps/core/src/daemon/argv.test.ts` where the serve case asserts the builder yields a graph with no modules and no owner surface; it fails before the change because the callback receives an array.
- [x] 3.3 Scan the production bundle for INV-SLICE1-004 (expanded in 6.1). Verify: `bun test apps/core/src/daemon/assembly.test.ts -t "no fakes or failpoints in production bundle"`.

## 4. Owner surface

- [x] 4.1 The daemon reads `ownerSurface()` once after registration and passes `projection(records ?? empty)`, `presence` when present and the daemon's `CommandReceipts` to `serveEndpoint`. Verify: `bun test apps/core/src/daemon/serve-assembly.test.ts` (darwin; elsewhere asserts `unsupported_peer_check` like `e2e-lifecycle.test.ts`). It runs `serve` in a subprocess with seeded fake ports and a test graph whose module declares a record kind, projects it, registers a command handler and supplies a recording presence sink. Then it connects as owner with `transport/testing/client.ts` and asserts: the snapshot contains the projected row; an authenticated full-mode `presence` frame, then a disconnect, reach the sink as `present` and `disconnected` with one connection id; a presence frame before hello never reaches the sink; the module command returns its handler result; the `welcome` `bootId` encodes the fake clock's wall time. A second run in a fresh root with the same seed yields a different owner token. A graph without a sink still gets `unavailable` for presence. The test fails before 4.1 because the snapshot has no record row and presence is refused.

## 5. Gates

- [x] 5.1 Existing daemon behaviour unchanged with the empty production graph. Verify: `bun test apps/core/src/daemon/e2e-lifecycle.test.ts apps/core/src/daemon/acceptance.test.ts apps/core/src/daemon/shell-contract.test.ts`.
- [x] 5.2 Final gate. Verify: `openspec validate --all --strict` and `bun run check:fast` both exit 0; paste the `check:fast` summary table in the PR (AGENTS R9).

## 6. Independent review

- [x] 6.1 MED-1 Check the production serve argument count and scan the actual Bun bundle. Verify `bun test apps/core/src/daemon/argv.test.ts apps/core/src/daemon/assembly.test.ts`.
- [x] 6.2 MED-2 Record the lead's option A decision on the C6 placeholder. Verify `grep -F '2026-12-14' openspec/changes/core-daemon-module-assembly/proposal.md | grep 'option A'`.
- [x] 6.3 LOW-1 Isolate owner token entropy from mutable module ports. Verify `bun test apps/core/src/daemon/serve-assembly.test.ts`.
- [x] 6.4 LOW-2 Reject schema declarations after store open. Verify `bun test apps/core/src/daemon/registry.test.ts apps/core/src/daemon/assembly.test.ts`.
- [x] 6.5 LOW-3 Await registration and reverse teardown, including failed startup. Verify `bun test apps/core/src/daemon/assembly.test.ts apps/core/src/daemon/lifecycle.test.ts`.
- [x] 6.6 LOW-4 Attribute owner surface failures before bind. Verify `bun test apps/core/src/daemon/assembly.test.ts apps/core/src/daemon/serve-assembly.test.ts`.
- [x] 6.7 LOW-5 Preserve the active phase for registry errors outside the executor check. Verify `bun test apps/core/src/daemon/assembly.test.ts apps/core/src/daemon/registry.test.ts`.
- [x] 6.8 Remove the superseded lifecycle target helper. Verify from a checkout without target/ using `TT_TEST_SOCKET_ROOT="$PWD" bun test apps/core/src/daemon/lifecycle.test.ts -t 'serve accepts|startup deadline' --seed=37 && test ! -e target`.
