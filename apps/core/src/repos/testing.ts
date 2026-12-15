import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { decodeCommand } from "@talktalk/protocol";

import { registerAuthz } from "../authz/register.ts";
import { CoreRegistry } from "../daemon/registry.ts";
import { fakePorts } from "../kernel/fakes.ts";
import { runRecovery } from "../store/recovery.ts";
import { Store } from "../store/store.ts";
import { tempDb } from "../store/testing/fixture.ts";
import { CommandReceipts } from "../transport/receipts.ts";
import { registerDefaults } from "../verify/default-checks.ts";
import { addRepo } from "./add.ts";
import { reposModule } from "./module.ts";
import { projection } from "./projection.ts";
import { declareRepos } from "./records.ts";

export function project(path: string) {
  for (const name of [".git", "openspec"]) mkdirSync(join(path, name), { recursive: true });
  return path;
}
function environment() {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "home-")));
  const home = join(parent, "owner");
  mkdirSync(home);
  const root = join(home, "data"),
    path = join(home, "code", "app");
  mkdirSync(root);
  const ports = fakePorts(345);
  return { ports, root, home, path };
}
export function setup() {
  const env = environment();
  const registry = new CoreRegistry();
  registerAuthz(registry);
  registerDefaults(registry);
  declareRepos(registry);
  const store = Store.open({ path: tempDb(), registry, ports: env.ports });
  const commands = new CommandReceipts(store, () => true);
  commands.register("repo.add", addRepo(env));
  return owner(env, store, commands);
}
function owner({ ports, root, home, path }: ReturnType<typeof environment>, store: Store, commands: CommandReceipts) {
  async function run(name: string, args: unknown, commandId = ports.ids.id("cmd")) {
    const decoded = decodeCommand(name, args);
    if (!decoded.ok) throw Error(decoded.error.message);
    const frame = await commands.run({ kind: "owner", uid: 1, pid: 1 }, commandId, decoded.command);
    if (frame.type !== "result") throw Error("expected result");
    return frame;
  }
  const rows = () => store.snapshot(["repos", "templates"]).records.flatMap((record) => projection.row(record));
  async function add(dir = project(path)) {
    const result = await run("repo.add", { path: dir });
    const row = rows().find((r) => r.entity === "repo" && r.path === realpathSync(dir));
    if (!result.ok || row?.entity !== "repo") throw Error("registration failed");
    return row;
  }
  return { ports, home, root, path, store, commands, run, add, rows };
}
export async function graph(missing?: "repos" | "authz" | "verify", db = tempDb()) {
  const env = environment();
  const service = reposModule(env);
  const registry = new CoreRegistry();
  if (missing !== "authz") registerAuthz(registry);
  if (missing !== "verify") registerDefaults(registry);
  if (missing !== "repos") service.module.declare(registry);
  registry.check();
  const store = Store.open({ path: db, registry, ports: env.ports });
  await runRecovery(store);
  const names: string[] = [];
  class Commands extends CommandReceipts {
    override register(...args: Parameters<CommandReceipts["register"]>) {
      names.push(args[0]);
      super.register(...args);
    }
  }
  const commands = new Commands(store, () => true);
  if (missing !== "repos") await service.module.register({ store, commands, childEnv: () => ({}) });
  async function close() {
    await service.module.stop();
    store.close();
  }
  return { ...owner(env, store, commands), names, service, close };
}
