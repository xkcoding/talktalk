import { expect, test } from "bun:test";

import { Store } from "../store/store.ts";
import { RejectionLog } from "./rejections.ts";
import { transportStore } from "./testing/store.ts";

test("rejection audit survives ring eviction and store reopen without client payloads", async () => {
  const h = transportStore();
  const log = new RejectionLog(h.store);
  const record = {
    type: "transport.rejected" as const,
    at: h.ports.clock.now(),
    connectionId: h.ports.ids.next(),
    endpoint: "helper" as const,
    code: "unauthorized" as const,
    token: "private-fixture",
    args: { secret: "private-fixture" },
  };
  log.record(record);
  await h.store.transact("test.barrier", "code:test", () => ({ value: null }));
  expect(h.store.auditTrail("transport.rejected", "helper")).toMatchObject([{ reason: "unauthorized" }]);
  for (let i = 0; i < 140; i += 1) log.record({ ...record, code: "not_permitted" });
  h.ports.time.advance(1000);
  await h.store.transact("test.barrier", "code:test", () => ({ value: null }));
  await log.flush();
  expect(log.auditFailed).toBe(false);
  expect(log.snapshot()).toHaveLength(128);
  const trail = h.store.auditTrail("transport.rejected", "helper");
  expect(trail.length).toBeLessThanOrEqual(3);
  expect(trail[0]).toMatchObject({ reason: "unauthorized" });
  expect(trail.reduce((sum, row) => sum + Number(row.refs["count"]), 0)).toBe(141);
  expect(JSON.stringify(trail)).not.toContain("private-fixture");
  h.store.close();
  const reopened = Store.open({ path: h.path, registry: h.registry, ports: h.ports });
  expect(reopened.auditTrail("transport.rejected", "helper")).toEqual(trail);
  reopened.close();
});

test("audit write failures are exposed without granting authority or leaking errors", async () => {
  const h = transportStore();
  const log = new RejectionLog(h.store);
  h.store.close();
  log.record({
    type: "transport.rejected",
    at: h.ports.clock.now(),
    connectionId: h.ports.ids.next(),
    endpoint: "owner",
    code: "unauthorized",
  });
  await log.flush();
  expect(log.auditFailed).toBe(true);
  expect(log.snapshot()[0]).toMatchObject({ code: "unauthorized" });
});
