import { test, expect } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { decodeCommand } from "@talktalk/protocol";

import { fakePorts } from "../kernel/fakes.ts";
import { StoreError } from "../store/errors.ts";
import { runRecovery } from "../store/recovery.ts";
import { effect, enqueue, fakeStore, fixtureRegistry, FX } from "../store/testing/fixture.ts";
import { declareSettings, settingsCommands } from "./commands.ts";
import { managedHolder } from "./instance.ts";
import { DaemonWorker, DRAIN_MS, startCore } from "./lifecycle.ts";
import { shortRoot } from "./service-fixture.ts";
import { readSettings, writeSettings } from "./settings.ts";

function harness() {
  const calls: string[] = [];
  const note = (name: string) => {
    calls.push(name);
  };
  const resource = (name: string) => {
    note(name);
    return { close: () => note("close " + name) };
  };
  const ports = fakePorts(1);
  const startup = {
    lock: () => resource("lock"),
    settings: () => note("settings"),
    open: () => resource("store"),
    recover: async () => {
      note("recovery");
      return "boot";
    },
    register: () => {
      note("modules");
      return {
        start: () => note("start"),
        stopClaiming: () => note("freeze"),
        idle: async () => note("idle"),
        stop: () => note("stop"),
      };
    },
    listen: async () => resource("socket"),
    scheduler: ports.scheduler,
    log: note,
  };
  return { calls, startup, ports };
}
test("INV-DAEMON-004 empty module list serves after recovery and releases only core resources", async () => {
  const { startup, calls } = harness();
  const core = await startCore(startup);
  expect(calls).toEqual(["lock", "settings", "store", "recovery", "modules", "socket", "start", "ready"]);
  if (typeof core === "number") throw new Error("not started");
  expect(await Promise.all([core.shutdown(), core.shutdown()])).toEqual([0, 0]);
  expect(calls.slice(8)).toEqual(["freeze", "idle", "stop", "close socket", "close store", "close lock"]);
});
test("INV-DAEMON-002 loser exits before store or socket", async () => {
  const { startup, calls } = harness();
  const holder = 123;
  const inspect = (target: string) => (target.endsWith(".dev.core") ? target + " = {\n pid = " + holder + "\n}" : "");
  const contender = {
    ...startup,
    lock: () => ({ running: holder }),
    managedHolder: (pid: number) => managedHolder(pid, 501, inspect),
  };
  expect(await startCore(contender)).toBe(0);
  expect(managedHolder(124, 501, inspect)).toBe(false);
  expect(managedHolder(123, 501, (target) => target + " = {\n child = {\n pid = 123\n }\n}")).toBe(false);
  expect(calls).toEqual(["already_running"]);
});
test("corrupt database refuses startup without binding", async () => {
  const { startup, calls } = harness();
  expect(
    await startCore({
      ...startup,
      open() {
        throw new StoreError("store_corrupt", "fixture");
      },
    }),
  ).toBe(1);
  expect(calls).toEqual(["lock", "settings", "close lock", "store_integrity_failed"]);
});

test.each([FX.idempotent, FX.once])(
  "INV-OUTBOX-002 drain commits completed work and leaves unfinished %s for recovery",
  async (type) => {
    const { startup, ports } = harness();
    const fixture = fixtureRegistry();
    const running = Promise.withResolvers<void>(),
      finish = Promise.withResolvers<{ kind: "completed" }>();
    fixture.controls.outcome = () => {
      running.resolve();
      return finish.promise;
    };
    const { store, path: file } = fakeStore(4, { fixture, volatile: false });
    const id = await enqueue(store, effect(type, "flight"));
    const core = await startCore({
      ...startup,
      open: () => store,
      register: () => new DaemonWorker(store, { id: "test" }),
    });
    if (typeof core === "number") throw new Error("not started");
    await running.promise;
    const done = core.shutdown();
    if (type === FX.once) ports.time.advance(DRAIN_MS);
    else finish.resolve({ kind: "completed" });
    expect(await done).toBe(0);
    const next = fakeStore(5, { path: file, volatile: false });
    try {
      expect(next.store.outbox.row(id)?.status).toBe(type === FX.once ? "in_flight" : "done");
      await runRecovery(next.store);
      expect(next.store.outbox.row(id)?.status).toBe(type === FX.once ? "unknown" : "done");
      const worker = new DaemonWorker(next.store, { id: "next" });
      await worker.drain();
      await worker.idle();
      worker.stop();
      expect(next.log).toEqual([]);
    } finally {
      next.store.close();
    }
  },
);

test("settings command during shutdown receives retryable unavailable and cannot mutate", async () => {
  const fixture = fixtureRegistry();
  declareSettings(fixture.registry);
  const { store, ports, path: file } = fakeStore(2, { fixture });
  const root = path.dirname(file);
  let stopping = false;
  try {
    const commands = settingsCommands(
      root,
      store,
      () => true,
      () => stopping,
    );
    const actor = { kind: "owner", uid: 1, pid: 1 } as const;
    const update = (dir: string, id = ports.ids.id("cmd")) => {
      const decoded = decodeCommand("settings.update", { patch: { path: [dir] } });
      if (!decoded.ok) throw new Error("decode");
      return commands.run(actor, id, decoded.command);
    };
    const original = ports.ids.id("cmd");
    expect(await update("/bin", original)).toMatchObject({ ok: true });
    expect(await update("/usr/bin")).toMatchObject({ ok: true });
    expect(await update("/bin", original)).toMatchObject({ ok: true, receipt: { duplicate: true } });
    stopping = true;
    expect(await update("/bin")).toMatchObject({
      ok: false,
      error: { code: "unavailable", message: "shutting down", retryable: true },
    });
    expect(readSettings(root).path).toEqual(["/usr/bin"]);
  } finally {
    store.close();
  }
});

test("removed PATH entries cannot block startup, override a repair or prevent updates", async () => {
  const fixture = fixtureRegistry();
  declareSettings(fixture.registry);
  const { store, ports, path: file } = fakeStore(5, { fixture });
  const root = path.dirname(file);
  const gone = path.join(root, "gone");
  fs.mkdirSync(gone);
  const boot = () =>
    settingsCommands(
      root,
      store,
      () => true,
      () => false,
    );
  let commands = boot();
  async function update(dir: string) {
    const decoded = decodeCommand("settings.update", { patch: { path: [dir] } });
    if (!decoded.ok) throw new Error("decode");
    return commands.run({ kind: "owner", uid: 1, pid: 1 }, ports.ids.id("cmd"), decoded.command);
  }
  try {
    expect(await update(gone)).toMatchObject({ ok: true });
    fs.rmdirSync(gone);
    const warnings: string[] = [];
    expect(readSettings(root, (entry: string) => warnings.push(entry)).path).not.toContain(gone);
    expect(warnings).toEqual([gone]);
    commands = boot();
    expect(await update(gone)).toMatchObject({ ok: false, error: { code: "invalid_args" } });
    writeSettings(root, { path: ["/bin"], proxy: {} });
    commands = boot();
    expect(readSettings(root).path).toEqual(["/bin"]);
    expect(await update("/usr/bin")).toMatchObject({ ok: true });
    expect(readSettings(root).path).toEqual(["/usr/bin"]);
  } finally {
    store.close();
  }
});

function lifecycleRoot() {
  fs.mkdirSync(path.resolve("target"), { recursive: true });
  return shortRoot(process.env["TT_TEST_SOCKET_ROOT"] || path.resolve("target"));
}

test.each(["SIGTERM", "SIGINT"])("serve accepts %s before recovery or bind", async (signal) => {
  const root = lifecycleRoot();
  try {
    const script = `
      import {serve} from "${import.meta.resolveSync("./serve.ts")}";
      const root = process.argv.at(-1);
      const module = {
        name: "signal",
        declare() {
          if (!process.emit("${signal}")) process.exit(72);
        },
        register() { process.exit(73); },
      };
      process.exit(await serve(root, () => ({ modules: [module] }), "0.1.0", root));
    `;
    const child = Bun.spawn([process.execPath, "-e", script, root], { env: { ...process.env }, stderr: "ignore" });
    expect(await child.exited).toBe(0);
    expect(fs.existsSync(path.join(root, "run/core.sock"))).toBe(false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("failed drain still closes resources and honors exit zero", async () => {
  const { startup, calls } = harness();
  const core = await startCore({
    ...startup,
    register: () => ({ ...startup.register(), idle: () => Promise.reject(new Error("drain")) }),
  });
  if (typeof core === "number") throw new Error("not started");
  expect(await core.shutdown().catch(() => 1)).toBe(0);
  expect(calls.slice(-4)).toEqual(["stop", "close socket", "close store", "close lock"]);
});

test("INV-DAEMON-002 a manual or unknown lock holder must not silence launchd", async () => {
  for (const running of [123, null]) {
    const { startup, calls } = harness();
    const contender = { ...startup, lock: () => ({ running }), managedHolder: () => false };
    expect(await startCore(contender)).toBe(1);
    expect(calls).toEqual(["already_running"]);
  }
});

test("startup deadline cannot exit during a graceful drain before store close", async () => {
  const root = lifecycleRoot();
  try {
    // Isolate real process.exit and deliver SIGTERM at the worker handoff.
    const script = `
      import {serve} from "${import.meta.resolveSync("./serve.ts")}";
      import {DaemonWorker,DRAIN_MS} from "${import.meta.resolveSync("./lifecycle.ts")}";
      import {createFakeTime} from "${import.meta.resolveSync("../kernel/fakes.ts")}";
      const time=createFakeTime(), root=process.argv.at(-1);
      const module={name:"drain",register({store}) {
        store.ports.scheduler.after=time.scheduler.after;
        const close=store.close.bind(store);
        store.close=()=>{close(); console.log("store closed");};
      }};
      DaemonWorker.prototype.start=()=>{process.emit("SIGTERM"); time.advance(1);};
      DaemonWorker.prototype.idle=async()=>time.advance(DRAIN_MS-1);
      await serve(root, () => ({ modules: [module] }),"0.1.0",root);
    `;
    const child = Bun.spawn([process.execPath, "-e", script, root], { env: { ...process.env }, stdout: "pipe" });
    expect(await child.exited).toBe(0);
    expect((await child.stdout.text()).trim()).toBe("store closed");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
