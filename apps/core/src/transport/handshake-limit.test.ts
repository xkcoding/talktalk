import { expect, test } from "bun:test";

import { harness } from "./testing/harness.ts";

test.each(["owner", "helper"] as const)("%s pre-hello buffering stops at 64 KiB", async (endpoint) => {
  const h = harness(endpoint);
  await h.connection.receive(new Uint8Array(64 * 1024).fill(32));
  expect(h.connection.closed).toBe(false);
  await h.connection.receive(Buffer.from(" "));
  expect(h.connection.closed).toBe(true);
  expect(h.sent.at(-1)).toMatchObject({ type: "error", error: { code: "frame_too_large" } });
});

test("coalesced helper hello switches the limit before decoding its large journal", async () => {
  const h = harness("helper");
  const journal = {
    type: "lane.journal",
    connEpoch: 1,
    offset: 0,
    at: h.ports.clock.now(),
    line: "x".repeat(2 * 1024 * 1024),
  };
  await h.connection.receive(Buffer.from(JSON.stringify(h.laneHello) + "\n" + JSON.stringify(journal) + "\n"));
  expect(h.connection.closed).toBe(false);
  expect(h.lanes).toHaveLength(1);
  h.connection.close();
});
