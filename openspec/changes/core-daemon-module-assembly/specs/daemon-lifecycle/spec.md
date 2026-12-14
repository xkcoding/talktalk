# Spec Delta: daemon-lifecycle

## Purpose

Defines how the headless core is installed, started, kept running, updated and stopped as a per-user LaunchAgent, which settings it owns, and what the shell may do to it, so that the core outlives the shell and every restart is explicit, bounded and honest.

## ADDED Requirements

### Requirement: Injected kernel ports
`serve` SHALL accept an optional set of kernel ports (Clock, Scheduler, Random, IdGen) and SHALL use them for every time, timer, randomness and id use in the boot path, the store, the owner endpoint and the module graph. When no ports are given it SHALL use the system ports.

#### Scenario: Injected ports drive the boot
- **WHEN** `serve` starts with fake ports whose wall clock and id source are fixed by a seed
- **THEN** the boot id, the log timestamps and the ids the store assigns come from the fake ports, and the graph builder receives the same ports object

#### Scenario: Default ports
- **WHEN** `serve` is called without ports
- **THEN** the clock, scheduler and random source in use are the system implementations

### Requirement: Production entry uses system ports
The production entry SHALL NOT pass ports to `serve` and SHALL NOT read any environment variable, flag or file that selects other ports.

#### Scenario: Production uses the system ports
- **WHEN** the production entry starts `serve`
- **THEN** no ports argument is passed and the clock, scheduler and random source in use are the system implementations

### Requirement: Owner token uses the system random source
The owner token SHALL always be generated from the system random source, even when ports are injected.

#### Scenario: Owner token is never derived from a fake
- **WHEN** two cores start in separate control directories with identically seeded fake ports
- **THEN** their owner tokens differ

### Requirement: Module graph boot order
`serve` SHALL accept a graph builder that is called with the resolved ports and returns the modules in start order, an optional registry and an optional owner surface. The boot SHALL run: instance lock, settings, build the graph and run each declare step, open the store, run each start step in graph order, executor check, recovery including module recovery hooks, each post-recovery registration, open the owner socket, start the outbox worker, report ready.

#### Scenario: Normal order
- **WHEN** `serve` starts with a graph of two modules A then B on a healthy control directory
- **THEN** the observed order is lock, settings, declare A, declare B, store open, start A, start B, executor check, recovery, register A, register B, listen, worker start, ready

#### Scenario: Lock loser builds nothing
- **WHEN** a second `serve` loses the instance lock
- **THEN** the graph builder is never called and no module step runs

### Requirement: Module phase failures and stop order
Building or declaring SHALL fail with `module_graph_invalid`, a start step with `module_start_failed` and the executor check with `module_executors_invalid`. The existing bounded startup retry rule SHALL apply to these codes. On close, started modules SHALL be stopped in reverse start order after the owner socket closes and before the store closes.

#### Scenario: Graph builder throws
- **WHEN** the graph builder throws, for example on a dependency cycle
- **THEN** startup fails with `module_graph_invalid`, the store is not opened and no socket is created

#### Scenario: Module start throws
- **WHEN** the second module's start step throws
- **THEN** startup fails with `module_start_failed`, the log line names that module, the first module is stopped, recovery does not run, the store is closed and no socket is created

#### Scenario: Shutdown stops modules in reverse
- **WHEN** a started core with modules A then B receives SIGTERM
- **THEN** the close order is worker, owner socket, stop B, stop A, store, instance lock

#### Scenario: Empty production graph
- **WHEN** the graph has no modules and no owner surface
- **THEN** the core serves `hello`, `welcome`, the version handshake and `settings.update` exactly as before this change

### Requirement: Listen and ready only after recovery
The owner socket SHALL NOT be bound and ready SHALL NOT be reported, whether as the core log `ready` line, the startup record reset or the IPC `ready` message, before recovery, including every module recovery hook, has completed. If recovery fails, neither SHALL happen in that process.

#### Scenario: Recovery hook still running
- **WHEN** a module's start step registers a recovery hook that has not yet completed
- **THEN** no listen call has happened, no `ready` has been logged or sent, and the startup record is unchanged

#### Scenario: Recovery hook completes
- **WHEN** that recovery hook completes
- **THEN** registration, listen, worker start and ready follow in that order

#### Scenario: Recovery hook fails
- **WHEN** that recovery hook throws an environment failure
- **THEN** startup fails with `recovery_failed`, no listen call happens, no `ready` is logged or sent, and started modules are stopped

### Requirement: Effect executor check
After every start step and before recovery, the core SHALL check that every declared effect type has exactly one way to run (one generic executor, or one declaration that its owner drives its rows) and that nothing runs an undeclared type. A violation SHALL fail startup with `module_executors_invalid`, logging the effect type and the reason `missing_executor`, `duplicate_executor` or `undeclared_effect`.

#### Scenario: Missing executor
- **WHEN** a module declares effect type `x.send` and nothing executes it
- **THEN** startup fails with `module_executors_invalid` naming `x.send` and `missing_executor`, before recovery runs and before any socket is created

#### Scenario: Two ways to run one effect
- **WHEN** effect type `x.send` gets a generic executor and an owner-driven declaration, or two generic executors
- **THEN** startup fails with `module_executors_invalid` naming `x.send` and `duplicate_executor`

#### Scenario: Executor without a declaration
- **WHEN** a module registers an executor for `x.other`, which no module declared
- **THEN** startup fails with `module_executors_invalid` naming `x.other` and `undeclared_effect`

#### Scenario: Owner-driven effect passes
- **WHEN** a module declares `verification.final` and marks it owner-driven, with no generic executor
- **THEN** the check passes and the generic worker never claims its rows

### Requirement: Schema declarations close at store open
The daemon SHALL reject migration, entity and record kind registrations with `invalid_phase` once store opening begins.

#### Scenario: Schema declared in start
- **WHEN** a module attempts to register a migration, entity or record kind in its start hook
- **THEN** startup fails with `module_start_failed` and the log identifies `invalid_phase` and the offending name

### Requirement: Registration closes after the check
After the executor check, registering an effect type, an executor, an owner-driven declaration or a recovery hook SHALL be refused with `invalid_phase`.

#### Scenario: Late registration refused
- **WHEN** a module's post-recovery registration step registers an executor or a recovery hook
- **THEN** it fails with `invalid_phase` and startup fails with `registration_failed`

### Requirement: Owner surface passthrough
After post-recovery registration, the core SHALL read the graph's owner surface once and SHALL give the owner endpoint the graph's record projection composed with the state-row projection and the command receipts into which modules registered handlers.

#### Scenario: Owner surface fails
- **WHEN** the graph's owner surface throws after registration
- **THEN** startup fails with `owner_surface_failed` before bind and the log identifies the provider module

#### Scenario: Module records reach a subscriber
- **WHEN** the graph's record projection maps a module record kind to rows and the owner subscribes to its topic
- **THEN** the snapshot and later changes contain the projected rows, and state rows are projected as before

#### Scenario: Module command handler is served
- **WHEN** a module registers a handler for a protocol command during post-recovery registration and the owner sends that command
- **THEN** the owner receives the handler's result through the owner socket

### Requirement: Presence passthrough
When the owner surface has a presence sink, the core SHALL give it to the owner endpoint. Presence frames SHALL reach the sink only through the transport's existing authentication and hello-mode gate, and a closed connection that delivered presence SHALL be reported as disconnected. Without a sink, presence frames SHALL be refused as before.

#### Scenario: Authenticated window visibility reaches the sink
- **WHEN** an authenticated shell in full mode sends `presence` with `focused: true` and one visible item, then disconnects
- **THEN** the sink receives that frame with the connection id, then one `disconnected` for the same id

#### Scenario: Unauthenticated presence never reaches the sink
- **WHEN** a connection sends `presence` before a successful hello, or from a hello mode that does not allow presence
- **THEN** the sink receives nothing and the connection is refused as before

#### Scenario: No presence sink
- **WHEN** the graph has no presence sink and an authenticated shell sends `presence`
- **THEN** the core answers `unavailable` as before this change

### Requirement: Critical errors of module assembly
The following SHALL never happen, and the tests named in the tasks SHALL catch them if they do.

#### Scenario: Owner served before recovery
- **WHEN** any boot runs, with or without modules
- **THEN** the owner socket is never bound and `welcome` is never sent before recovery completed

#### Scenario: Effect that can never run
- **WHEN** a boot reaches recovery
- **THEN** every declared effect type has exactly one way to run, so no pending row is silently skipped by the worker

#### Scenario: Fake ports or failpoints in production
- **WHEN** the production entry runs and its Bun bundle is searched
- **THEN** the bundle contains no reference to the fake kernel ports and no failpoint name, and the production entry passes no ports

#### Scenario: Predictable owner token
- **WHEN** ports are injected
- **THEN** the owner token is still generated from the system random source
