import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import type { EffectId } from "@talktalk/protocol";

import { openJournalFile } from "../journal/file.ts";
import { Journal } from "../journal/journal.ts";
import { journalPath } from "../records.ts";
import { startLane } from "../start.ts";
import { fakeLaneStart, nextEvent, shortRoot, startTestCore } from "../testing/core.ts";
import { FAKE_AGENT_ENTRY } from "../testing/fake-agent.ts";
import { LANE_A, tempDir } from "../testing/support.ts";

const EOF_MARKER = '{"eof":true}\n';

test("INV-OUTBOX-002 --recv-log records stdin lines in order through EOF", async () => {
  const log = path.join(tempDir("receipts"), "received");
  fs.writeFileSync(log, "");
  const agent = Bun.spawn([process.execPath, FAKE_AGENT_ENTRY, "--recv-log", log], {
    stdio: ["pipe", "ignore", "ignore"],
    env: {},
  });
  const input = 'first\n{"cmd":"env"}\n';
  void agent.stdin.write(input);
  await agent.stdin.end();
  expect(await agent.exited).toBe(0);
  expect(fs.readFileSync(log, "utf8")).toBe(input + EOF_MARKER);
});

const R: EffectId = "effect_01JF00000000000000000000R1";
const ids = { outboxId: R, claimEpoch: 1 };
// Do not echo to the dead host's stdout pipe.
const line = '{"cmd":"emit","lines":[]}';

function outbound(controlDir: string) {
  const file = openJournalFile(journalPath(controlDir, LANE_A));
  try {
    return Journal.open(file)
      .after(-1)
      .filter((record) => record.dir === "out");
  } finally {
    file.close();
  }
}

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

test.each(["before", "after"] as const)(
  "INV-OUTBOX-002 abort %s forward preserves receipts across restart",
  async (forwardFault) => {
    const root = shortRoot();
    roots.push(root);
    const log = path.join(root, "received");
    fs.writeFileSync(log, "");
    const receipts = () => fs.readFileSync(log, "utf8");
    const request = fakeLaneStart(root, LANE_A, ["--recv-log", log], { launch: { forwardFault } });
    const check = () => {
      expect(receipts()).toBe((forwardFault === "before" ? "" : line + "\n") + EOF_MARKER);
      expect(outbound(request.envelope.controlDir)).toEqual([expect.objectContaining({ ...ids, line })]);
    };
    const first = await startTestCore({ root });
    try {
      const ready = nextEvent(first.endpoint, (e) => e.kind === "applied" && e.record.dir === "in");
      const closed = nextEvent(first.endpoint, (e) => e.kind === "closed" && e.laneId === LANE_A);
      await startLane(request);
      await ready;
      const eof = Promise.withResolvers<void>();
      const watcher = fs.watch(log, () => {
        if (receipts().endsWith(EOF_MARKER)) eof.resolve();
      });
      try {
        expect(await first.endpoint.write(LANE_A, { ...ids, line })).toEqual({ written: false, code: "no_lane_host" });
        await closed;
        if (!receipts().endsWith(EOF_MARKER)) await eof.promise;
        check();
      } finally {
        watcher.close();
        if (first.endpoint.send(LANE_A, { type: "lane.stop", reason: "task_ended" })) await closed;
      }
    } finally {
      first.stop();
    }
    const second = await startTestCore({ root });
    try {
      expect(await second.endpoint.probe(LANE_A, 100)).toBeUndefined();
      check();
    } finally {
      second.stop();
    }
  },
  30_000,
);
