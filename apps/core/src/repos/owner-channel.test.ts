import { expect, test, spyOn } from "bun:test";

import { CoreFrame, type Row } from "@talktalk/protocol";

import { template, tid } from "../authz/testing/builders.ts";
import { repository } from "../dispatch/testing.ts";
import { SnapshotStream, projection } from "../transport/snapshot.ts";
import { graph, project } from "./testing.ts";

type Graph = Awaited<ReturnType<typeof graph>>;
function subscribe(owner: Graph) {
  const frames: CoreFrame[] = [];
  const ready = Promise.withResolvers<void>();
  const stream = new SnapshotStream({
    store: owner.store,
    projection: projection(owner.service.projection),
    topics: ["repos", "templates"],
    subscriptionId: tid("sub", 1),
    safe: () => true,
    sink: {
      offer(frame) {
        frames.push(frame);
        if (frame.type === "changed" && frame.row?.entity === "repo" && frame.row.changes) ready.resolve();
        return true;
      },
      fail(frame) {
        frames.push(frame);
        ready.reject(Error("subscription failed"));
      },
    },
  });
  stream.start();
  return { frames, stream, ready: ready.promise };
}
function checkFrames(frames: CoreFrame[], refs: Extract<Row, { entity: "template" }>["scope"]["secrets"]) {
  for (const frame of frames) {
    expect(CoreFrame.decode(frame)).toEqual({ ok: true, value: frame });
    expect(frame.type).not.toBe("error");
    const rows = frame.type === "snapshot" ? frame.rows : frame.type === "changed" ? [frame.row] : [];
    for (const row of rows) if (row?.entity === "template") expect(row.scope.secrets).toEqual(refs);
  }
}

test("owner receipts order the rows, replays are silent and the snapshot survives restart", async () => {
  const owner = await graph();
  const { store, run, ports } = owner;
  const { frames, stream, ready } = subscribe(owner);
  const { repo, baseSha } = await repository();
  const marker = "untrusted-extra-value";
  const refs = [{ credentialId: tid("cred", 2), envName: "DEMO_REF" }];
  const results: CoreFrame[] = [];
  async function apply(name: string, args: unknown, entity: Row["entity"]) {
    const start = frames.length,
      id = ports.ids.id("cmd");
    const result = await run(name, args, id);
    results.push(result);
    expect(result).toMatchObject({ ok: true, receipt: { duplicate: false } });
    const change = frames[start];
    if (change?.type !== "changed" || change.row?.entity !== entity || !result.receipt)
      throw Error("missing command row");
    expect(change.seq).toBeLessThanOrEqual(result.receipt.seq);
    if (name === "repo.add" && change.row.entity === "repo" && change.row.path === repo) await ready;
    const count = frames.length;
    const replay = await run(name, args, id);
    results.push(replay);
    expect(replay).toEqual({ ...result, receipt: { ...result.receipt, duplicate: true } });
    expect(frames).toHaveLength(count);
    return change.row;
  }
  const added = await apply("repo.add", { path: repo }, "repo");
  if (added.entity !== "repo") throw Error("missing repo");
  expect(added.checksConfirmed).toBe(false);
  expect(added.defaultChecks).toMatchObject([
    { source: "detected", argv: ["openspec", "validate", "<id>", "--strict"] },
  ]);
  const repoId = added.id;
  const confirmed = await apply("repo.confirmChecks", { repoId, checks: added.defaultChecks }, "repo");
  expect(confirmed).toMatchObject({
    id: repoId,
    checksConfirmed: true,
    changes: { ids: ["example"], commitSha: baseSha, truncated: false },
  });
  const draft = template({ repoId });
  const log = spyOn(console, "warn");
  try {
    const saved = await apply(
      "template.save",
      {
        template: { ...draft, scope: { ...draft.scope, secrets: refs.map((ref) => ({ ...ref, value: marker })) } },
        credentialConfirmation: { tier: 3, credentialIds: refs.map((ref) => ref.credentialId) },
      },
      "template",
    );
    expect(saved).toMatchObject({ repoId, version: 1 });
    const second = await apply("repo.add", { path: project(owner.path) }, "repo");
    const records = store.snapshot(["repos", "templates", "authz.templates", "verification"]).records;
    const audits = records.flatMap((r) => store.auditTrail(r.kind, r.id));
    expect(audits.length).toBeGreaterThan(0);
    expect(JSON.stringify([records, audits, log.mock.calls, frames, results])).not.toContain(marker);
    checkFrames([...frames, ...results], refs);
    stream.close();
    await owner.close();
    const reopened = await graph(undefined, store.path);
    const next = subscribe(reopened);
    checkFrames(next.frames, refs);
    const rows = next.frames.flatMap((frame) => (frame.type === "snapshot" ? frame.rows : []));
    expect(rows).toHaveLength(3);
    for (const row of [confirmed, second, saved]) expect(rows).toContainEqual(row);
    next.stream.close();
    await reopened.close();
  } finally {
    log[Symbol.dispose]();
  }
}, 30000);
