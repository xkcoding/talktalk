# Proposal: core-daemon-module-assembly (follow-up to C6 `core-daemon-lifecycle`)

- **Stage:** 06 (build), `docs/process/stages.md`. Slice 1 follow-up in the owning module.
- **Owner:** C6 `core-daemon-lifecycle` (`openspec/changes/core-daemon-lifecycle/`). Paths touched:
  `apps/core/src/daemon/**` and `apps/core/src/main.ts` (both C6-owned, C6 `proposal.md` "Risks and
  dependencies"), plus this change directory. See "Open question for the owner" for the one line
  in `apps/core/src/modules.ts`.
- **Consumer:** C16 `slice1-closed-loop-e2e`, tasks 1.1, 1.3, 3.1–3.3, 4.1–4.4, 5.1, 5.2, 6.1 and
  8.1. C16 may not edit C6 paths (`openspec/changes/slice1-closed-loop-e2e/design.md`, "Each owning
  change exposes its failpoints and ports itself; C16 never edits another change's paths"). C16 owns
  `apps/core/src/modules.ts` (`buildModules(ports)`) and the e2e entry (C16 design D1).
- **Serves** `docs/product/vision.md`: §5 U1 and U2 (the Slice 1 loop can only be proven end to end
  once the core can run the real modules), §4 P2 (evidence over claims: C16's journeys are the
  evidence), P5 (honest durability: no owner connection and no ready signal before recovery has
  settled every in-flight effect; no effect type left without an executor), P1 (presence reaches
  the attention module, so a notification is suppressed while the owner is looking at the item),
  P6 (one composition root, injection by argument instead of an environment flag in the shipped
  binary) and P8 (quality by mechanism: wiring gaps fail the boot with a typed code).

## Why

C16's lane stopped because the core's composition root cannot run a module graph
(`/tmp/tt-review/c16-gaps.txt`, the two C6 rows). The code shows four gaps:

1. `serve()` creates its ports itself (`apps/core/src/daemon/serve.ts` line 27,
   `const ports = systemPorts()`). C16 D1 needs the e2e flavour to pass a controllable Clock,
   Scheduler, Random and IdGen into the same boot path, and ADR 0003 §2.4 requires determinism
   through those injected ports.
2. A module has only two hooks (`apps/core/src/daemon/module.ts`): `declare(registry)` before
   SQLite opens and `register(context)` after recovery (`serve.ts` lines 79 and 85). Nothing runs
   after the store opens and before recovery. Existing module code needs exactly that window:
   `registerRecovery(store, ports)` in `apps/core/src/dispatch/recovery.ts` (line 147) takes an
   open `Store` and registers the `dispatch` recovery hook, which must run inside `runRecovery`
   (`apps/core/src/store/recovery.ts` lines 159–161).
3. Nothing checks that every declared effect type can be executed. The outbox worker silently skips
   a pending row whose type has no executor (`apps/core/src/store/worker.ts` line 115), and recovery
   treats an undeclared type as `once` (`apps/core/src/store/registry.ts` `effectClass`). A wiring
   gap therefore shows up as a task that never moves, not as a failed start. One effect type is
   legitimately driven by its owner instead of the generic worker: `verification.final`
   (`apps/core/src/verify/finalize.ts` lines 70–85 declare it; its own worker claims rows at
   line 139).
4. The owner endpoint receives a fixed empty record projection and no presence sink
   (`serve.ts` line 107, `projection({ row: () => [], deleted: () => [] })`; no `presence` option).
   A shell `presence` frame is therefore refused with `unavailable`
   (`apps/core/src/transport/ingress.ts` lines 320–323), so attention can never see window focus
   and visibility, and module records never reach the shell.

Impact: without these seams C16 cannot start the real modules in either flavour, and all of its
journeys fail at the prerequisite check (C16 lane report, 9 of 25 tasks done).

## What Changes

- `serve` accepts injected kernel ports. Production passes none and keeps `systemPorts()`. The owner
  token is always generated from the system random source, even when ports are injected.
- `serve` takes a module graph builder `(ports) => graph` instead of a module list. The graph
  carries the modules in the caller's order, an optional registry instance and an optional owner
  surface (record projection and presence sink) read once after recovery.
- A module gains an optional `start` hook (after SQLite opens, before recovery) and an optional
  `stop` hook (on close, reverse order). `register` stays the post-recovery hook and becomes
  optional.
- Startup gains three typed failure phases: building and declaring the graph
  (`module_graph_invalid`), starting modules (`module_start_failed`) and the executor check
  (`module_executors_invalid`). The check runs after every module started and before recovery: each
  declared effect type has exactly one generic executor or one owner-driven declaration, and
  nothing executes an undeclared type. After the check, effect, executor and recovery-hook
  registration is closed.
- The owner endpoint receives the graph's record projection (composed with the existing state-row
  projection) and presence sink, plus the command receipts that modules registered into.
- Boot order is a tested requirement: the owner socket never listens and ready is never reported
  before recovery, including module recovery hooks, has completed.

## Capabilities

### New Capabilities
- None.

### Modified Capabilities
- `daemon-lifecycle` (introduced by C6, not yet archived): adds requirements for kernel port
  injection, the module graph and its boot phases, the executor check and the owner surface. It
  refines C6's "Startup sequence and readiness" by inserting the module phases between store open
  and recovery. The requirements are written as ADDED because `openspec/specs/daemon-lifecycle/`
  does not exist until C6 is archived.

## Scope and explicit non-goals

In scope: only the injection seams named above, in `apps/core/src/daemon/**` and `main.ts`.

Non-goals:
- The Slice 1 module list, dependency ordering, cycle and missing-dependency checks, and wiring
  peers to each other. These are `buildModules(ports)` in C16's `modules.ts`.
- The e2e entry, control socket and failpoint table (C16 `e2e/slice1/**`).
- Failpoints. No shared `Failpoints` port is added (lead decision 2026-12-14). Crash hooks reach
  modules as their own typed hook objects (C7 `ForwardHooks`, C12 `CrashPoint`), wired by C16's
  `buildModules`, never through `serve`. No failpoint name string appears in daemon source.
- Any change to the store, registry base class, transport, ingress or attention code. The record
  projection shape and the transport `PresenceSink` are used as they are.
- Owner-approved external checks (`sideEffects: external`, `verify_unclear`): not in Slice 1 (owner
  decision 2026-12-14).
- New protocol codes. The three new startup codes are startup-record codes rendered generically by
  the shell banner (`apps/shell/src/transport/daemon-banner.ts`).

## Guardrails and human review points

- Production behaviour with an empty graph stays as today: system ports, empty record projection,
  no presence sink, `settings.update` served, same startup order for the existing steps.
- Injection happens by function argument only. There is no environment variable, flag or file that
  selects fake ports in the production binary (C16 D1, INV-SLICE1-004).
- A wiring gap stops the boot with a typed code before recovery and before any listener. The
  bounded startup retry rule (C6 "Bounded startup retries") applies unchanged.

## Success criteria

Measured by the scenarios in `specs/daemon-lifecycle/spec.md`: across the boot-order tests, owner
socket bind before recovery completion 0 times and ready before recovery completion 0 times; every
injected port observed in use and none of the system ports; a missing, duplicate or undeclared
executor aborts 100% of boots before recovery with the effect type named; an authenticated shell's
presence frames reach the sink and module records reach a subscriber.

## Security considerations

- The owner token must stay unpredictable. A seeded fake `Random` would make it derivable, so the
  token file always uses the system random source (`apps/core/src/transport/owner-token.ts` takes
  the `Random` it is given).
- Presence reaches the sink only through C5's existing gate: an authenticated owner connection whose
  hello allows presence (`ingress.ts` lines 315–325). This change adds no path around it.
- The record projection is composed with the existing state projection in
  `apps/core/src/transport/snapshot.ts`, so generic record fields still never leave the core unless
  the record's owner projects them. Every frame still passes the `safe` redaction check.
- Startup failure logs name the effect type or module name only. Both come from code, not from
  user data. The startup record still carries only the code and count.

## Risks and dependencies

- Lifecycle deadlines (startup stop fallback, drain bound) use the injected scheduler. With fake time
  the e2e harness must advance its clock or kill the process; production is unaffected.
- C16's branch already contains a draft `buildModules` that performs start, check and recovery
  itself (`change/slice1-closed-loop-e2e:apps/core/src/modules.ts`). After this change that work
  belongs to the daemon; C16 keeps ordering and wiring. Duplicate checks are harmless but C16
  should drop its own phase handling.
- Depends on merged C1 (registry, recovery), C5 (endpoint, ingress presence gate) and C6.

## Open question for the owner

`main.ts` (C6) must import the production graph builder from `modules.ts` (C16). Today `modules.ts`
exports only `modules: CoreModule[]` (a C6 stub that C6 handed over to C16). The two changes need
one agreed export name. Options: (a) this change renames the stub export to
`buildModules: BuildModules`, still returning an empty graph. It is a one-line declared exception
to C16's ownership, and C16 later replaces the body. (b) C16 edits one line in `main.ts`. This change
recommends (a), because it keeps C6's entry compiling and leaves the module content to C16.
