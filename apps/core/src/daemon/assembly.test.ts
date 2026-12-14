import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { fakePorts } from "../kernel/fakes.ts";
import { systemPorts, type Ports } from "../kernel/ports.ts";
import { runRecovery } from "../store/recovery.ts";
import { fakeStore } from "../store/testing/fixture.ts";
import { acquire } from "./instance.ts";
import * as lifecycle from "./lifecycle.ts";
import type { ModuleGraph } from "./module.ts";
import { CoreRegistry, RegistryError } from "./registry.ts";
import { serve } from "./serve.ts";

function harness(fault?: string) {
  const calls: string[] = [];
  const note = (code: string, subject?: string) => {
    calls.push(subject ? code + " " + subject : code);
  };
  const resource = (name: string) => {
    note(name);
    return { close: () => note("close " + name) };
  };
  const registry = new CoreRegistry();
  const modules = (fault === "start" ? ["A", "B", "C"] : ["A", "B"]).map((name) => ({
    name,
    stop: () => note("stop " + name),
  }));
  const startup = {
    scheduler: fakePorts(1).scheduler,
    lock: () => resource("lock"),
    settings: () => note("settings"),
    assemble() {
      if (fault === "build") throw new Error("private detail");
      for (const m of modules) note("declare " + m.name);
      if (fault === "check") registry.registerEffect({ type: "x.send", class: "once", deadlineMs: 1 });
    },
    open: () => resource("store"),
    start: () =>
      lifecycle.startModules(
        modules,
        async (m) => {
          note("start " + m.name);
          if (m.name === "C") throw new Error("private detail");
        },
        note,
      ),
    check() {
      note("check");
      registry.check();
    },
    recover: async () => note("recovery"),
    register() {
      for (const m of modules) note("register " + m.name);
      return { start: () => note("worker"), stop: () => note("stop worker"), stopClaiming() {}, async idle() {} };
    },
    listen: async () => resource("listen"),
    log: note,
    recordStartup(code?: string) {
      note(code ?? "reset");
      return code ? 1 : 0;
    },
  };
  return { calls, startup };
}

test("normal order and reverse shutdown around the store", async () => {
  const { calls, startup } = harness();
  const core = await lifecycle.startCore(startup);
  expect(calls).toEqual([
    "lock",
    "settings",
    "declare A",
    "declare B",
    "store",
    "start A",
    "start B",
    "check",
    "recovery",
    "register A",
    "register B",
    "listen",
    "worker",
    "ready",
    "reset",
  ]);
  if (typeof core === "number") throw new Error("startup failed");
  await core.shutdown();
  expect(calls.slice(-6)).toEqual(["stop worker", "close listen", "stop B", "stop A", "close store", "close lock"]);
});

test.each([
  ["build", "module_graph_invalid", ""],
  ["start", "module_start_failed", " C"],
  ["check", "module_executors_invalid", " missing_executor x.send"],
] as const)("%s fails before recovery and listen", async (fault, code, detail) => {
  const { calls, startup } = harness(fault);
  expect(await lifecycle.startCore(startup)).toBe(1);
  expect(calls).not.toContain("recovery");
  expect(calls).not.toContain("listen");
  if (fault === "build") expect(calls).not.toContain("store");
  expect(calls.filter((c) => c.startsWith("stop ") || c.startsWith("close "))).toEqual(
    fault === "build" ? ["close lock"] : ["stop B", "stop A", "close store", "close lock"],
  );
  expect(calls).toContain(code);
  expect(calls.at(-1)).toBe(code + detail);
});

test.each([[false], [true]])("ready only after recovery (failure=%s)", async (fail) => {
  const { calls, startup } = harness();
  const { store } = fakeStore();
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const boot = lifecycle.startCore({
    ...startup,
    open: () => store,
    start() {
      store.registry.registerRecoveryHook("barrier", 1, async () => {
        entered.resolve();
        await release.promise;
        if (fail) throw new Error("environment");
      });
      return {
        close: () => {
          calls.push("stopped");
        },
      };
    },
    recover: runRecovery,
  });
  await Promise.race([entered.promise, boot]);
  expect(calls.slice(-1)).toEqual(["check"]);
  expect(calls).not.toContain("listen");
  expect(calls).not.toContain("ready");
  expect(calls).not.toContain("reset");
  release.resolve();
  const core = await boot;
  if (fail) {
    expect(core).toBe(1);
    expect(calls.slice(-4)).toEqual(["recovery_failed", "stopped", "close lock", "recovery_failed"]);
    expect(calls).not.toContain("listen");
    expect(calls).not.toContain("ready");
    expect(calls).not.toContain("reset");
  } else {
    expect(calls.slice(-6)).toEqual(["register A", "register B", "listen", "worker", "ready", "reset"]);
    if (typeof core !== "number") await core.shutdown();
  }
});

test("ports default to system implementations and a lock loser never builds", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "core-")));
  const builds: Ports[] = [];
  const build = (ports: Ports) => {
    builds.push(ports);
    throw new Error("abort before open");
  };
  const lock = acquire(root);
  if ("running" in lock) throw new Error("unexpected holder");
  try {
    expect(await serve(root, build, "test", root)).toBe(1);
    expect(builds).toHaveLength(0);
  } finally {
    lock.close();
  }
  expect(await serve(root, build, "test", root)).toBe(1);
  const system = systemPorts();
  expect(builds).toHaveLength(1);
  expect(builds[0]?.clock).toBe(system.clock);
  expect(builds[0]?.scheduler).toBe(system.scheduler);
  expect(builds[0]?.random).toBe(system.random);
});

test("injected ports and graph registry reach store, recovery, registration and bounded startup logs", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "core-")));
  const ports = fakePorts(17);
  const calls: string[] = [];
  const exits = [];
  for (let i = 0; i < 3; i++) {
    const registry = new CoreRegistry();
    exits.push(
      await serve(
        root,
        (resolved) => ({
          registry,
          modules: [
            {
              name: "fixture",
              declare(r) {
                if (r === registry && resolved === ports) calls.push("declare");
              },
              start(ctx) {
                if (ctx.store.ports === ports && ctx.store.registry === registry) calls.push("start");
                ctx.registry.registerRecoveryHook("hook", 0, () => {
                  calls.push("recover");
                });
              },
              register() {
                registry.registerDedicated("late");
              },
              stop() {
                calls.push("stop");
              },
            },
          ],
        }),
        "test",
        root,
        ports,
      ),
    );
  }
  expect(calls).toEqual(Array.from({ length: 3 }, () => ["declare", "start", "recover", "stop"]).flat());
  expect(exits).toEqual([1, 1, 0]);
  const logs = path.join(root, "Library/Logs/talktalk");
  expect(await Bun.file(path.join(logs, "last-failure.json")).json()).toEqual({
    code: "registration_failed",
    count: 3,
  });
  expect(
    (await Bun.file(path.join(logs, "core.log")).text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  ).toEqual(
    Array.from({ length: 3 }, () => ({
      at: ports.clock.now(),
      code: "registration_failed",
      message: "invalid_phase late",
    })),
  );
});

test("INV-SLICE1-004 no fakes or failpoints in production bundle", async () => {
  const outdir = fs.mkdtempSync(path.join(os.tmpdir(), "bundle-"));
  try {
    const result = Bun.spawnSync(
      [process.execPath, "build", import.meta.resolveSync("../main.ts"), "--target=bun", "--outdir", outdir],
      { env: { ...process.env } },
    );
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    const bundle = await Bun.file(path.join(outdir, "main.js")).text();
    expect(bundle.match(/fakePorts|createFakeTime|kernel\/fakes|assemblyEntry|failpoint/i)?.[0]).toBeUndefined();
  } finally {
    fs.rmSync(outdir, { recursive: true, force: true });
  }
});

async function startupFailure(graph: ModuleGraph) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "core-")));
  expect(await serve(root, () => graph, "test", root, fakePorts(1))).toBe(1);
  const logs = path.join(root, "Library/Logs/talktalk");
  return (await Bun.file(path.join(logs, "core.log")).text())
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

test.each(["late", "task", "fixture.item"])("schema registration after open rejects %s", async (subject) => {
  const logs = await startupFailure({
    modules: [
      {
        name: "schema",
        declare(registry) {
          registry.registerMigrations("fixture", [{ version: 1, sql: "CREATE TABLE items (id TEXT)" }]);
        },
        start({ registry }) {
          if (subject === "late") registry.registerMigrations(subject, [{ version: 1, sql: "SELECT 1" }]);
          if (subject === "task") registry.registerEntity({ entity: subject, table: "tasks", topic: "tasks" });
          if (subject === "fixture.item") registry.registerRecordKind({ kind: subject, table: "items" });
          throw new Error("accepted late declaration");
        },
      },
    ],
  });
  expect(logs).toMatchObject([{ code: "module_start_failed", message: "invalid_phase " + subject }]);
});

test("async registration completes in order and a rejection aborts before listen", async () => {
  const calls: string[] = [];
  const logs = await startupFailure({
    modules: [
      {
        name: "first",
        async register() {
          await Promise.resolve();
          calls.push("first");
        },
      },
      {
        name: "second",
        async register() {
          calls.push("second");
          throw new Error("private detail");
        },
      },
      {
        name: "third",
        register() {
          throw new Error("unreachable");
        },
      },
    ],
  });
  expect(calls).toEqual(["first", "second"]);
  expect(logs).toMatchObject([{ code: "registration_failed", message: "second" }]);
});

test.each([false, true])("await reverse async stops before closing the store (partial=%s)", async (partial) => {
  const { calls, startup } = harness();
  const modules = ["A", "B", "C"].map((name) => ({
    name,
    async stop() {
      await Promise.resolve();
      calls.push("stop " + name);
      if (name === "B") throw new Error("private detail");
    },
  }));
  const core = await lifecycle.startCore({
    ...startup,
    start: () =>
      lifecycle.startModules(
        modules,
        (module) => {
          if (partial && module.name === "C") throw new Error("failed");
        },
        startup.log,
      ),
  });
  if (typeof core !== "number") await core.shutdown();
  expect(calls.slice(-7)).toEqual(
    partial
      ? [
          "stop B",
          "close_failed B",
          "stop A",
          "module_start_failed",
          "close store",
          "close lock",
          "module_start_failed C",
        ]
      : ["close listen", "stop C", "stop B", "close_failed B", "stop A", "close store", "close lock"],
  );
});

test.each([false, true])("owner surface failure identifies its module before bind (multiple=%s)", async (multiple) => {
  const logs = await startupFailure({
    modules: multiple ? [{ name: "base" }, { name: "attention" }] : [{ name: "attention" }],
    ...(multiple ? { ownerSurfaceModule: "attention" } : {}),
    ownerSurface() {
      throw new Error("private detail");
    },
  });
  expect(logs).toMatchObject([{ code: "owner_surface_failed", message: "attention" }]);
});

test.each([
  ["assemble", "module_graph_invalid"],
  ["start", "module_start_failed"],
  ["check", "module_executors_invalid"],
  ["recover", "recovery_failed"],
  ["register", "registration_failed"],
] as const)("registry errors in %s keep the active phase", async (phase, code) => {
  const { calls, startup } = harness();
  const core = await lifecycle.startCore({
    ...startup,
    [phase]() {
      throw new RegistryError("undeclared_effect", "x.other");
    },
  });
  expect(core).toBe(1);
  expect(calls.at(-1)).toBe(code + " undeclared_effect x.other");
});

test("duplicate generic executors fail the check before recovery", async () => {
  const logs = await startupFailure({
    modules: [
      {
        name: "duplicate",
        declare(registry) {
          registry.registerEffect({ type: "x.send", class: "once", deadlineMs: 1 });
          registry.registerExecutor("x.send", async () => ({ kind: "completed" }));
        },
        start({ registry }) {
          registry.registerExecutor("x.send", async () => ({ kind: "completed" }));
          registry.registerRecoveryHook("unreachable", 1, () => {
            throw new Error("recovered");
          });
        },
      },
    ],
  });
  expect(logs).toMatchObject([{ code: "module_executors_invalid", message: "duplicate_executor x.send" }]);
});
