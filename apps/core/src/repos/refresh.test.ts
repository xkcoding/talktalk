import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { tid } from "../authz/testing/builders.ts";
import { git } from "../dispatch/git.ts";
import { repository } from "../dispatch/testing.ts";
import { SnapshotStream, projection as projectRows } from "../transport/snapshot.ts";
import { confirmChecks } from "./confirm-checks.ts";
import { discover, type ChangeList } from "./discover.ts";
import { readGit } from "./git.ts";
import { projection } from "./projection.ts";
import { watchRepos } from "./refresh.ts";
import { setup, project } from "./testing.ts";

test("insert, unchanged ticks, new commit and restart", async () => {
  const { store, add, ports, rows } = setup();
  const reads: string[] = [];
  const watch = watchRepos(store, ports, (repo, previous) =>
    discover(repo, previous, (root, args, ...rest) => {
      reads.push(args[0] ?? "");
      return readGit(root, args, ...rest);
    }),
  );
  const { repo, baseSha } = await repository();
  const { id } = await add(repo);
  await watch.idle();
  expect(rows()).toMatchObject([{ changes: { commitSha: baseSha, ids: ["example"] } }]);
  expect(store.auditTrail("repos.repo", id).at(-1)?.actor).toBe("module:repos");
  const frames: unknown[] = [];
  const stream = new SnapshotStream({
    store,
    subscriptionId: tid("sub", 1),
    projection: projectRows(projection),
    topics: ["repos"],
    safe: () => true,
    sink: {
      offer(frame) {
        if (frame.type === "changed") frames.push(frame);
        return true;
      },
      fail(frame) {
        throw Error(JSON.stringify(frame));
      },
    },
  });
  stream.start();
  const seq = store.snapshot(["repos"]).seq;
  for (let i = 0; i < 3; i++) {
    ports.time.advance(60000);
    await watch.idle();
  }
  expect(reads).toEqual(["rev-parse", "ls-tree", "rev-parse", "rev-parse", "rev-parse"]);
  expect(store.snapshot(["repos"]).seq).toBe(seq);
  expect(frames).toEqual([]);
  async function commit(name: string) {
    const dir = join(repo, "openspec/changes", name);
    mkdirSync(dir);
    writeFileSync(join(dir, "tasks.md"), "");
    await git(repo, ["add", "--", "openspec"]);
    await git(repo, ["commit", "-m", "test: change"]);
  }
  await commit("added");
  ports.time.advance(59999);
  expect(frames).toEqual([]);
  ports.time.advance(1);
  await watch.idle();
  expect(frames).toMatchObject([{ row: { changes: { ids: ["added", "example"] } } }]);
  await watch.stop();
  await commit("later");
  const restart = watchRepos(store, ports);
  ports.time.advance(0);
  await restart.idle();
  expect(rows()).toMatchObject([{ changes: { ids: ["added", "example", "later"] } }]);
  await restart.stop();
  stream.close();
  store.close();
}, 30000);

test("confirmation during discovery survives, inserts queue, busy ticks skip and stop detaches", async () => {
  const { store, add, ports, rows, commands, run, home } = setup();
  commands.register("repo.confirmChecks", confirmChecks);
  const gate = Promise.withResolvers<ChangeList | null>();
  const calls: string[] = [];
  const watch = watchRepos(store, ports, (path) => {
    calls.push(path);
    return gate.promise;
  });
  const first = await add();
  await add(project(join(home, "another")));
  ports.time.advance(60000);
  expect(calls).toEqual([first.path]);
  expect(await run("repo.confirmChecks", { repoId: first.id, checks: [] })).toMatchObject({ ok: true });
  const changes = { ids: ["one"], commitSha: "b".repeat(40), truncated: false };
  gate.resolve(changes);
  await watch.idle();
  expect(rows().find((r) => r.id === first.id)).toMatchObject({ checksConfirmed: true, defaultChecks: [], changes });
  expect(calls).toHaveLength(2);
  await watch.stop();
  expect(ports.time.pending()).toBe(0);
  await add(project(join(home, "after")));
  ports.time.advance(60000);
  expect(calls).toHaveLength(2);
  store.close();
});
test("failed discovery removes stale changes once and keeps serving other repos", async () => {
  const { store, ports, add, rows, home } = setup();
  const first = await add();
  await add(project(join(home, "second")));
  let failed = false;
  const watch = watchRepos(store, ports, async (path) =>
    failed && path === first.path ? null : { ids: [], commitSha: "a".repeat(40), truncated: false },
  );
  ports.time.advance(0);
  await watch.idle();
  expect(rows().every((row) => "changes" in row)).toBe(true);
  failed = true;
  ports.time.advance(60000);
  await watch.idle();
  expect(rows().find((row) => row.id === first.id)).not.toHaveProperty("changes");
  expect(rows().find((row) => row.id !== first.id)).toHaveProperty("changes");
  const seq = store.snapshot(["repos"]).seq;
  ports.time.advance(60000);
  await watch.idle();
  expect(store.snapshot(["repos"]).seq).toBe(seq);
  await watch.stop();
  store.close();
});
