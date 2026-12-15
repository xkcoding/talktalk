import type { CoreModule } from "../daemon/module.ts";
import type { Ports } from "../kernel/ports.ts";
import type { RecordRow } from "../store/types.ts";
import { addRepo } from "./add.ts";
import { confirmChecks } from "./confirm-checks.ts";
import { projection } from "./projection.ts";
import { declareRepos, REPO } from "./records.ts";
import { watchRepos } from "./refresh.ts";
import { saveTemplate } from "./template-save.ts";

function registeredRepo(records: readonly RecordRow[], repoId: string) {
  const record = records.find((item) => item.kind === REPO && item.id === repoId);
  if (!record) return undefined;
  const [row] = projection.row(record);
  return row?.entity === "repo" ? row.path : undefined;
}

/** Declare alongside registerAuthz and registerDefaults before opening the store. */
export function reposModule(options: { ports: Ports; root: string; home: string }) {
  let watcher: ReturnType<typeof watchRepos> | undefined;
  const module = {
    name: "repos",
    declare: declareRepos,
    async register({ store, commands }) {
      commands.register("repo.add", addRepo(options));
      commands.register("repo.confirmChecks", confirmChecks);
      commands.register("template.save", saveTemplate);
      watcher = watchRepos(store, options.ports);
      await watcher.idle();
    },
    async stop() {
      await watcher?.stop();
    },
  } satisfies CoreModule;
  return { module, projection, registeredRepo };
}
