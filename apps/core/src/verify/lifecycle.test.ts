import { test, expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { journey } from "./journey.ts";
test("accepted task runs actual work, archive, target, push and PR once", async () => {
  const r = await journey();
  try {
    await r.start();
    await r.drain();
    expect(r.read().a.state).toBe("awaiting_merge");
    expect(r.read().row.fields["pushedSha"]).toBe(await r.git.remoteTip());
    r.service.recover();
    await r.service.idle();
    expect(r.fake.calls.filter((args) => args[1] === "create")).toHaveLength(1);
    expect(
      r.store.outbox
        .rows()
        .filter((row) => row.type === "verification.final")
        .map((row) => row.status),
    ).toEqual(Array(5).fill("done"));
  } finally {
    r.close();
  }
}, 30000);
test("new work between accept and finalize triggers re-verification", async () => {
  const r = await journey();
  try {
    await r.start();
    writeFileSync(join(r.read().place.worktreePath, "later"), "new work");
    await r.drain();
    expect(r.read().a.state).toBe("verifying");
    expect(await r.git.remoteTip()).toBeUndefined();
    expect(r.fake.calls).toHaveLength(0);
  } finally {
    r.close();
  }
}, 30000);
