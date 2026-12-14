import { expect, test } from "bun:test";

import { fakePorts } from "../kernel/fakes.ts";
import { runRecovery } from "../store/recovery.ts";
import { fakeStore } from "../store/testing/fixture.ts";
import * as lifecycle from "./lifecycle.ts";
import { CoreRegistry } from "./registry.ts";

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
      return { close: () => calls.push("stopped") };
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
