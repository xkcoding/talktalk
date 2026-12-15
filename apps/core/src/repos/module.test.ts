import { expect, test, spyOn } from "bun:test";

import { template, tid } from "../authz/testing/builders.ts";
import { CoreRegistry } from "../daemon/registry.ts";
import { repository } from "../dispatch/testing.ts";
import { CommandReceipts } from "../transport/receipts.ts";
import { reposModule } from "./module.ts";
import { graph, project, setup } from "./testing.ts";

const unavailable = { ok: false, error: { code: "unavailable" } };
test("register exactly three commands, resolve paths, leave removals unavailable", async () => {
  const { service, store, run, add, close, names, path } = await graph();
  expect(service.module.name).toBe("repos");
  expect(names.toSorted()).toEqual(["repo.add", "repo.confirmChecks", "template.save"]);
  const row = await add();
  const records = store.snapshot(["repos"]).records;
  expect(service.registeredRepo(records, row.id)).toBe(path);
  expect(service.registeredRepo(records, tid("repo", 0))).toBeUndefined();
  expect(await run("repo.remove", { repoId: row.id })).toMatchObject(unavailable);
  expect(await run("template.remove", { templateId: tid("template", 1) })).toMatchObject(unavailable);
  expect(store.snapshot(["repos"]).records).toEqual(records);
  await close();
});
test("declare no effects, executors or recovery hooks", async () => {
  const registry = new CoreRegistry();
  const spies = [
    spyOn(registry, "registerEffect"),
    spyOn(registry, "registerExecutor"),
    spyOn(registry, "registerDedicated"),
    spyOn(registry, "registerRecoveryHook"),
  ];
  const { ports, root, home, close } = await graph("repos");
  const service = reposModule({ ports, root, home });
  service.module.declare(registry);
  expect(service.module).not.toHaveProperty("start");
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  await close();
});
test.each(["authz", "verify"] as const)("missing %s writes nothing", async (missing) => {
  const { add, run, store, close } = await graph(missing);
  const { id: repoId } = await add();
  const records = () => store.snapshot(["repos", "templates", "authz.templates", "verification"]).records;
  const before = records();
  const result =
    missing === "authz"
      ? await run("template.save", { template: template({ repoId }) })
      : await run("repo.confirmChecks", { repoId, checks: [] });
  expect(result).toMatchObject({ ok: false, error: { code: "internal", details: { storeCode: "unknown_entity" } } });
  expect(records()).toEqual(before);
  await close();
});
test("no module leaves empty topics and unavailable commands", async () => {
  const { path, run, store, close } = await graph("repos");
  expect(await run("repo.add", { path: project(path) })).toMatchObject(unavailable);
  expect(await run("repo.confirmChecks", { repoId: tid("repo", 1), checks: [] })).toMatchObject(unavailable);
  expect(await run("template.save", { template: template() })).toMatchObject(unavailable);
  for (const topic of ["repos", "templates"]) expect(store.snapshot([topic]).records).toEqual([]);
  await close();
});
test.each(["scan", "stop"])(
  "startup registers without launching or awaiting Git: %s",
  async (action) => {
    const { store, home, root, ports, add, rows } = setup();
    const { repo, baseSha } = await repository();
    await add(repo);
    const { module } = reposModule({ home, root, ports });
    const commands = new CommandReceipts(store, () => true);
    const updated = Promise.withResolvers<void>();
    const close = store.subscribe(["repos"], () => updated.resolve());
    const processes = spyOn(Bun, "spawn");
    try {
      module.register({ store, commands, childEnv: () => ({}) });
      expect(processes).not.toHaveBeenCalled();
      if (action === "scan") {
        ports.time.advance(0);
        await updated.promise;
        expect(rows()).toMatchObject([{ changes: { commitSha: baseSha } }]);
      }
      await module.stop();
      ports.time.advance(60000);
      if (action === "stop") expect(processes).not.toHaveBeenCalled();
      expect(ports.time.pending()).toBe(0);
      close();
      store.close();
    } finally {
      processes[Symbol.dispose]();
    }
  },
  15000,
);
