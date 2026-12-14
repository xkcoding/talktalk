import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import type { EffectId } from "@talktalk/protocol";

import { framePair } from "../frames.ts";
import { openJournalFile } from "../journal/file.ts";
import { Journal } from "../journal/journal.ts";
import { journalPath } from "../records.ts";
import { startLane } from "../start.ts";
import { fakeLaneStart, nextEvent, shortRoot, startTestCore } from "../testing/core.ts";
import { FAKE_AGENT_ENTRY } from "../testing/fake-agent.ts";
import { hostRig } from "../testing/host.ts";
import { LANE_A, tempDir } from "../testing/support.ts";
import { LaneHost } from "./lane-host.ts";
import { lineRedactor } from "./redact.ts";
import { runLaneHost } from "./run.ts";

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
const closeStores: (() => void)[] = [];
afterAll(() => {
  for (const close of closeStores) close();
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

const injected = "synthetic-answer-value";

async function recordingRig(failStdin = false) {
  const events: unknown[] = [];
  let full = false;
  const rig = await hostRig({
    redact: lineRedactor({ answer: injected }),
    file: (real) => ({
      ...real,
      append(bytes) {
        if (full) throw new Error("disk full");
        real.append(bytes);
      },
    }),
    launcher: () => ({
      launch: () => ({
        pid: 424242,
        stdout: new ReadableStream<Uint8Array>(),
        stderr: new ReadableStream<Uint8Array>(),
        exited: new Promise<never>(() => undefined),
        write(text) {
          events.push(["stdin", text]);
          if (failStdin) throw new Error("closed");
        },
      }),
    }),
  });
  const forwardHooks = {
    beforeForward(...args: unknown[]) {
      events.push(["before", args, outbound(rig.controlDir)]);
    },
    afterForward(...args: unknown[]) {
      events.push(["after", args]);
    },
  };
  closeStores.push(() => rig.store.close());
  const options = { ...rig.host.options, forwardHooks, processes: { list: () => [], kill: () => false } };
  const host = new LaneHost(options);
  await host.startAgent();
  const connected = nextEvent(rig.endpoint, (event) => event.kind === "connected");
  const [lane, core] = framePair();
  rig.endpoint.accept(core);
  host.attach(lane);
  await connected;
  return {
    events,
    fillDisk: () => {
      full = true;
    },
    write: (claimEpoch = 1) => rig.endpoint.write(LANE_A, { outboxId: R, claimEpoch, line: injected }),
  };
}

const before = ["before", [ids], [expect.objectContaining({ ...ids, line: "[redacted]" })]];
const stdin = ["stdin", injected + "\n"];

test("INV-LANE-001 durable before stdin, only write ids reach each hook", async () => {
  const rig = await recordingRig();
  expect(await rig.write()).toEqual({ written: true });
  expect(rig.events).toStrictEqual([before, stdin, ["after", [ids]]]);
});

test("INV-LANE-002 stale and unavailable writes reach neither hooks nor stdin", async () => {
  const rig = await recordingRig();
  expect(await rig.write(2)).toEqual({ written: true });
  expect(rig.events).toHaveLength(3);
  rig.events.length = 0;
  expect(await rig.write()).toEqual({ written: false, code: "stale_epoch" });
  rig.fillDisk();
  expect(await rig.write(3)).toEqual({ written: false, code: "unavailable" });
  expect(rig.events).toEqual([]);
});

test("INV-LANE-002 a throwing stdin reports failure and skips afterForward", async () => {
  const rig = await recordingRig(true);
  expect(await rig.write()).toEqual({ written: false, code: "lane_closed" });
  expect(rig.events).toStrictEqual([before, stdin]);
});

test("INV-SLICE1-004 LaneHost and runLaneHost share the frozen no-op", async () => {
  const rig = await hostRig();
  closeStores.push(() => rig.store.close());
  expect(rig.host.forwardHooks).toBeDefined();
  const { NO_FORWARD_HOOKS } = await import("./forward-hooks.ts");
  expect(Object.isFrozen(NO_FORWARD_HOOKS)).toBe(true);
  expect(rig.host.forwardHooks).toBe(NO_FORWARD_HOOKS);
  const root = shortRoot();
  roots.push(root);
  const running = await runLaneHost({
    ...rig.host.options,
    envelope: { ...fakeLaneStart(root, LANE_A).envelope, token: rig.host.options.token },
    launcher: {
      launch: () => {
        throw new Error("no agent needed");
      },
    },
    exit: () => undefined,
  });
  try {
    expect(running.host.forwardHooks).toBe(NO_FORWARD_HOOKS);
  } finally {
    await running.stop("shutdown");
  }
});

const coreSrc = path.resolve(import.meta.dir, "../..");

function forwardNames(read: (name: string) => string) {
  const sources = fs
    .readdirSync(coreSrc, { recursive: true })
    .filter(
      (name) =>
        /\.(?:[cm]?[jt]sx?|sb|sql|sh)$/.test(name) &&
        !name.split(path.sep).includes("testing") &&
        !/(?:\.test|(?:^|[./-])test-entry)\.[cm]?[jt]sx?$/.test(name),
    );
  return sources.filter((name) => /lane\.(before|after)_forward/.test(read(name)));
}

test("INV-SLICE1-004 production source scan catches a planted name outside host", () => {
  expect(forwardNames((name) => (name === "lanes/start.ts" ? "lane.before_forward" : ""))).toEqual(["lanes/start.ts"]);
  expect(forwardNames((name) => (name === "main.ts" ? "lane.after_forward" : ""))).toEqual(["main.ts"]);
});

test("INV-SLICE1-004 production sources contain no failpoint names", () => {
  expect(forwardNames((name) => fs.readFileSync(path.join(coreSrc, name), "utf8"))).toEqual([]);
});
