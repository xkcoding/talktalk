# Design: core-daemon-module-assembly

Sources (all read at `3f2a8171`): `apps/core/src/daemon/serve.ts`, `daemon/module.ts`,
`daemon/lifecycle.ts`, `daemon/commands.ts`, `daemon/launchd-probe.ts`, `daemon/lifecycle.test.ts`,
`apps/core/src/main.ts`, `apps/core/src/modules.ts`, `kernel/ports.ts`, `store/registry.ts`,
`store/recovery.ts`, `store/worker.ts`, `transport/server.ts`, `transport/internal-server.ts`,
`transport/ingress.ts`, `transport/presence.ts`, `transport/snapshot.ts`, `transport/receipts.ts`,
`transport/owner-token.ts`, `attention/closed-shell/permission.ts`, `dispatch/recovery.ts`,
`verify/finalize.ts`; C6 `design.md` D6, D9 and spec "Startup sequence and readiness"; C16
`design.md` D1 and D4 and spec "Module registration"; C16 lane branch
`change/slice1-closed-loop-e2e` (`apps/core/src/modules.ts`, `apps/core/test/modules.test.ts`) as
evidence of what the consumer needs. See `proposal.md` for the problem.

## Context

- `startCore` (`daemon/lifecycle.ts`) is already a port-driven state machine with one typed failure
  code per phase: `instance_lock_failed`, `invalid_settings`, `store_open_failed`, `recovery_failed`,
  `registration_failed`, `bind_failed`, `worker_failed`. It closes `[server, store, instance]` in
  that order and is unit-tested with fake phases (`lifecycle.test.ts` `harness()`).
- `serve` (`daemon/serve.ts`) is the only composition root. It builds a `Registry`, declares
  transport and settings, calls `module.declare` inside the `open` phase, runs `runRecovery`, calls
  `module.register` with `{ store, commands, childEnv }`, then binds the owner endpoint with an empty
  record projection and no presence sink.
- `Registry` (`store/registry.ts`, C1-owned) can look up one effect type or executor but cannot list
  them. It rejects a duplicate executor with a `TypeError` (`setOnce`).
- Two `PresenceSink` interfaces exist. The transport one (`transport/presence.ts`:
  `present`, `disconnected`) is what `ServerOptions.presence` accepts. Attention's
  `NotificationPermissions` implements it and needs an open `Store` in its constructor
  (`attention/closed-shell/permission.ts` line 54). The sink therefore cannot exist when the graph is
  built, only after the store opens.

## Goals / Non-Goals

Goals: the four seams in `proposal.md`, with the boot order provable by unit tests that use fake
phases and by one subprocess test against the real `serve`.

Non-goals: module ordering and wiring (C16), any edit to C1, C5 or attention code.

## Decisions

### D1. Ports by argument, owner token excepted

`serve(root, build, coreVersion, home?, ports?)`. A missing `ports` resolves to `systemPorts()`.
`main.ts` keeps calling `serve` without ports, and its `Serve` type has no ports parameter, so the
production entry cannot pass fakes by accident. Every use in `serve` (log clock, store, scheduler for
the startup stop fallback, `Authenticator`, `serveEndpoint`) takes the resolved ports.
`OwnerTokenFile` gets a private adapter over `crypto.getRandomValues`. A builder can mutate the
shared port objects without affecting token generation.

- Alternative: an environment variable that selects fake ports. Rejected by C16 D1: a test backdoor
  in the shipped core.
- No `Failpoints` port. There is none in `kernel/ports.ts`, and this change adds none (lead decision,
  2026-12-14). Crash and failpoint hooks reach modules as typed hook objects, which C16's
  `buildModules` passes to each module, for example C7 `ForwardHooks` and C12 `CrashPoint`. They do
  not go through `serve`. No failpoint name string appears in the daemon source (C16
  INV-SLICE1-004).
- Alternative: inject ports into the token file too, for full determinism. Rejected: the token
  authenticates the owner. C16's harness reads the token file and needs no predictable value.

### D2. A graph builder, not a module list

```ts
type BuildModules = (ports: Ports) => ModuleGraph;
interface ModuleGraph {
  readonly modules: readonly CoreModule[];      // caller's order = start order
  readonly registry?: CoreRegistry;             // default: new CoreRegistry()
  readonly ownerSurfaceModule?: string;        // provider for diagnostics
  ownerSurface?(): { records?: RecordProjection; presence?: PresenceSink };
}
interface CoreModule {
  readonly name: string;
  declare?(registry: CoreRegistry): void | Promise<void>;                           // before SQLite opens
  start?(ctx: { store; registry: CoreRegistry; childEnv() }): void | Promise<void>; // after open, before recovery
  register?(ctx: { store; commands; childEnv() }): void | Promise<void>;            // after recovery, before listen
  stop?(): void | Promise<void>;                                                    // on close, reverse start order
}
```

`build(ports)` runs inside `startCore`, so a builder that throws (C16's cycle or missing dependency)
gets a typed startup code and the bounded retry rule. It is not called before the instance lock, so
a losing contender never builds modules. `ownerSurface()` is called once, after `register`, so it can
return objects that need the open store (attention's sink). `RecordProjection` is the existing
argument type of `projection()` in `transport/snapshot.ts`; the daemon always composes it with the
state-row projection.

- Alternative: the graph owns `open` and `recover` (the C16 branch draft:
  `buildModules({ports, components}).open(path)` / `.recover(store)`). Rejected: the boot order would
  then be C16 code, but it is C6's contract ("Startup sequence and readiness"). It would also hide the
  daemon's own declarations (transport, settings, persist filter) from the same phase checks.
- Alternative: keep `serve(root, modules[])` and add parameters for projection and presence.
  Rejected: the sink needs the open store, so it cannot be an eager argument.
- `register` stays, now optional, so `launchd-probe.ts` and the existing tests keep their shape.

### D3. Phases and codes in `startCore`

New optional phases. Existing harnesses that omit them behave exactly as today:

| Order | Phase | Failure code |
|---|---|---|
| 1 | lock | `instance_lock_failed` (unchanged) |
| 2 | settings | `invalid_settings` (unchanged) |
| 3 | `assemble()`: build graph, daemon declarations, `module.declare` | `module_graph_invalid` |
| 4 | open store | `store_open_failed` (unchanged) |
| 5 | `start(store, stopping)`: `module.start` in order | `module_start_failed` |
| 6 | `check()`: executor check, then seal | `module_executors_invalid` |
| 7 | recovery | `recovery_failed` (unchanged) |
| 8 | register (settings commands, `module.register`) | `registration_failed` (unchanged) |
| 9 | resolve `ownerSurface()` once | `owner_surface_failed` |
| 10 | listen | `bind_failed` or a `BindError` code (unchanged) |
| 11 | worker start, log `ready`, record startup, then `serve` sends IPC `ready` | `worker_failed` (unchanged) |

The daemon awaits declaration and registration hooks in graph order. A rejected registration fails
with `registration_failed` before listen. `start` returns a resource whose `close()` awaits `stop` on every started module in reverse order.
`close()` order becomes worker stop, server, modules, store, instance: no command reaches a stopped
module, and a module never outlives the store it holds. On a typed module failure, the log line
carries the module name or effect type as its message. The startup record stays code and count only.

- Alternative: one code for all module failures. Rejected: the shell banner and C16's journeys need
  to tell a wiring bug (deterministic, stops after three attempts) from a start that touched the
  environment.

### D4. Executor check in a daemon-owned registry subclass

`daemon/registry.ts` adds `CoreRegistry extends Registry`. It records effect and executor types
in overrides that call `super`, adds `registerDedicated(type)` for an effect type whose owner drives
its rows (`verification.final`), and exposes `check()`:

- a declared effect with neither an executor nor a dedicated declaration fails as `missing_executor`;
- an executor and a dedicated declaration for one type fail as `duplicate_executor`, and so does a
  second executor (the base class `TypeError` is translated);
- an executor or dedicated declaration for an undeclared type fails as `undeclared_effect`.

During assembly the registry retains the first duplicate executor error for `check()` while
keeping the first binding. Standalone registrations still reject duplicates immediately.
Only the check phase reports `module_executors_invalid`. Other phases retain their failure
codes even when a hook throws a `RegistryError`.

After `check()` the registry is sealed. `registerEffect`, `registerExecutor`, `registerDedicated` and
`registerRecoveryHook` then throw `invalid_phase`. A late effect would have been recovered as `once`,
and a late hook would never run. Other registrations (unknown fallbacks, observers) are untouched,
because C1 designed `registerUnknownFallback` to attach after recovery.

C16 may pass its own subclass through `ModuleGraph.registry`, as long as overrides call `super`.

- Alternative: add listing methods to C1's `Registry`. Rejected: C1's path, and the daemon is the
  only consumer.
- Alternative: leave the check to C16's `buildModules`. Rejected by the gap row: the daemon must
  guarantee it for any graph, including the empty production graph.
- Alternative: wrap the registry in a `Proxy`. Rejected: the base class uses private fields, which do
  not survive a proxied `this`.

### D5. Owner surface passthrough

A throwing surface reports its provider before bind. A graph can identify the provider with
`ownerSurfaceModule` or throw a named `ModuleError`. Otherwise the log uses the graph's module
names, falling back to `ownerSurface` for an empty graph.

`listen` passes `projection(surface.records ?? empty)`, `surface.presence` (omitted when absent) and
the daemon's `CommandReceipts` (into which modules registered during `register`) to `serveEndpoint`.
Presence authentication stays in C5's ingress: only an authenticated owner connection whose hello
allows presence reaches the sink, and the sink receives `disconnected` when that connection closes.
Without a sink the current behaviour (`unavailable`) is kept.

### D6. Testability

- Order and failure codes: `startCore` with fake phases (extends `lifecycle.test.ts` `harness()`).
- Registry check: pure unit tests on `CoreRegistry`.
- `serve` wiring: a subprocess test in the style of the existing `lifecycle.test.ts` subprocess cases.
  It runs `serve` with fake ports and a test graph, connects as the owner with
  `transport/testing/client.ts`, and observes the projection, presence and command paths. It is
  darwin-only like `e2e-lifecycle.test.ts`, because the endpoint's peer check needs macOS.
- Production defaults: `argv.test.ts` asserts `dispatch` hands `serve` a builder that yields an empty
  graph, and a unit test asserts the default ports are the system ports.

## Risks / Trade-offs

- [Fake scheduler stalls lifecycle deadlines in e2e] → documented in the proposal. C16's harness
  already drives time or kills the process. Production uses the system scheduler.
- [Graph-supplied registry subclass skips `super`] → `check()` would see an incomplete ledger.
  Mitigation: `check()` confirms each recorded type against the base lookups (`effect(type)`,
  `executor(type)`). C16's own module test exercises its subclass through the daemon check.
- [Sealing breaks a module that registers late] → intended. The failure names the type and phase.
  Every executor in the tree today is registered next to its effect
  (`rg "registerEffect\(|registerExecutor\(" apps/core/src`).
- [Merge overlap with the C16 branch] → C16's branch edits `main.ts` (lazy imports for its task 1.2)
  and drafts phase handling in `modules.ts`. This change owns `main.ts`; the C16 rebase keeps the lazy
  imports, so its task 1.2 remains true.

## Migration Plan

No persisted data changes. Existing callers move from `serve(root, list, …)` to
`serve(root, () => ({ modules: list }), …)`. Rollback is reverting the commit; the database is
untouched.
