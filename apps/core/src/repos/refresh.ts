import type { Ports } from "../kernel/ports.ts";
import type { Store } from "../store/store.ts";
import type { RecordRow } from "../store/types.ts";
import { discover, type ChangeList } from "./discover.ts";
import { projection } from "./projection.ts";
import { REPO } from "./records.ts";

const actor = "module:repos";
function same(previous: ChangeList | undefined, next: ChangeList | null) {
  if (!next) return !previous;
  return (
    previous?.commitSha === next.commitSha &&
    previous.truncated === next.truncated &&
    previous.ids.length === next.ids.length &&
    previous.ids.every((id, i) => id === next.ids[i])
  );
}

export function watchRepos(store: Store, ports: Ports, scan: typeof discover = discover) {
  let stopped = false;
  let active: Promise<void> | undefined;
  const pending: RecordRow[] = [];

  async function refresh(record: RecordRow) {
    const [repo] = projection.row(record);
    if (repo?.entity !== "repo") return;
    const changes = await scan(repo.path, repo.changes);
    if (stopped || same(repo.changes, changes)) return;
    const outcome = await store.commit(
      { actor, commandId: ports.ids.id("cmd"), name: "repos.refresh", args: { repoId: repo.id } },
      (ctx) => {
        // Confirmation may have changed the version while git was running.
        const current = ctx.record(REPO, repo.id);
        if (!current || current.fields["path"] !== repo.path) return { result: {} };
        return {
          result: {},
          records: [
            {
              kind: REPO,
              id: repo.id,
              op: "update",
              expectedVersion: current.version,
              decider: actor,
              fields: { changes },
            },
          ],
        };
      },
    );
    if (!outcome.ok) console.warn("Repository refresh rejected", repo.id, outcome.error.code);
  }

  async function drain() {
    while (pending.length) {
      const record = pending.shift();
      if (!record) break;
      try {
        await refresh(record);
      } catch {
        console.warn("Repository refresh failed", record.id);
      }
    }
    active = undefined;
  }
  function enqueue(records: readonly RecordRow[]) {
    pending.push(...records.filter((record) => record.kind === REPO));
    if (!active && pending.length) active = drain();
  }
  const unsubscribe = store.subscribe(["repos"], (event) => {
    if (event.kind === "record" && event.op === "insert") enqueue([event.record]);
  });
  function schedule(): () => void {
    return ports.scheduler.after(60000, () => {
      if (stopped) return;
      cancel = schedule();
      if (!active) enqueue(store.snapshot(["repos"]).records);
    });
  }
  let cancel = schedule();
  // Capture only pre-existing records. The insert subscription covers new repos
  // even if an owner registers one before the first scheduler turn.
  const initial = store.snapshot(["repos"]).records;
  const cancelStart = initial.length ? ports.scheduler.after(0, () => enqueue(initial)) : undefined;
  return {
    idle: () => active ?? Promise.resolve(),
    async stop() {
      stopped = true;
      cancelStart?.();
      cancel();
      unsubscribe();
      pending.length = 0;
      await active;
    },
  };
}
