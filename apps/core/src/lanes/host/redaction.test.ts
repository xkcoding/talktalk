// Redaction before journaling and forwarding (task 3.1, INV-LANE-004).
import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import type { EffectId } from "@talktalk/protocol";

import { startLane } from "../start.ts";
import { fakeLaneStart, nextEvent, shortRoot, startTestCore } from "../testing/core.ts";
import { fakeAgentLauncher, hostRig } from "../testing/host.ts";
import { LANE_A, reportMetric } from "../testing/support.ts";
import { lineRedactor } from "./redact.ts";

// Fabricated at run time so no literal secret-looking value sits in the repository.
const INJECTED = ["fake", "injected", crypto.randomUUID()].join("-");
const roots: string[] = [];
const pids: number[] = [];
afterAll(() => {
  for (const pid of pids) Bun.spawnSync(["/bin/kill", "-9", String(pid)]);
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

/** Every file under `dir` whose bytes contain `value`. */
function filesContaining(dir: string, value: string): string[] {
  const hits: string[] = [];
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(file);
    } catch {
      continue; // a temp file renamed away while scanning
    }
    if (bytes.includes(value)) hits.push(file);
  }
  return hits;
}

describe("INV-LANE-004 injected secrets are redacted before the journal", () => {
  test("lineRedactor masks exact injected values and secret patterns in string values and raw text", () => {
    const redact = lineRedactor({ NPM_TOKEN: INJECTED });
    expect(redact(JSON.stringify({ method: "item", params: { text: `token ${INJECTED} end` } }))).toBe(
      JSON.stringify({ method: "item", params: { text: "token [redacted] end" } }),
    );
    expect(redact(`not json ${INJECTED}`)).toBe("not json [redacted]");
    expect(redact(JSON.stringify({ text: "ghp_synthetic123456789" }))).toBe(JSON.stringify({ text: "[redacted]" }));
    expect(redact(JSON.stringify({ id: INJECTED }))).not.toContain(INJECTED);
  });

  test("an agent echoing an injected token: the journal and the forwarded record carry the marker", async () => {
    const rig = await hostRig({
      redact: lineRedactor({ NPM_TOKEN: INJECTED }),
      launcher: (dir) => fakeAgentLauncher(dir, [], { NPM_TOKEN: INJECTED }),
    });
    const agent = await rig.host.startAgent();
    const ready = nextEvent(rig.endpoint, (event) => event.kind === "connected");
    rig.connect();
    await ready;
    const echoed = nextEvent(
      rig.endpoint,
      (event) => event.kind === "applied" && event.record.dir === "in" && event.record.line.includes('"env"'),
    );
    agent.write('{"cmd":"env"}\n');
    const event = await echoed;
    const forwarded = event.kind === "applied" && event.record.dir === "in" ? event.record.line : "";
    expect(JSON.parse(forwarded).env.NPM_TOKEN).toBe("[redacted]");
    const out = nextEvent(rig.endpoint, (e) => e.kind === "applied" && e.record.dir === "out");
    const outboxId: EffectId = "effect_01JF00000000000000000000W1";
    await rig.endpoint.write(LANE_A, { outboxId, claimEpoch: 1, line: `{"text":"${INJECTED}"}` });
    await out;
    expect(filesContaining(rig.controlDir, INJECTED)).toEqual([]);
  });

  test("a full lane run with one injected credential leaves zero exact-value hits on disk", async () => {
    const root = shortRoot();
    roots.push(root);
    const core = await startTestCore({ root });
    const exited = nextEvent(
      core.endpoint,
      (event) => event.kind === "applied" && event.record.dir === "meta" && event.record.event === "process.exited",
    );
    const echoed = nextEvent(
      core.endpoint,
      (event) => event.kind === "applied" && event.record.dir === "in" && event.record.line.includes("[redacted]"),
    );
    const connected = nextEvent(core.endpoint, (event) => event.kind === "connected");
    const start = fakeLaneStart(root, LANE_A, ["--emit", "2"], { secrets: { NPM_TOKEN: INJECTED } });
    const started = await startLane(start);
    pids.push(started.hostPid);
    await connected;
    // The agent prints its environment, token included; then the lane is stopped.
    const outboxId: EffectId = "effect_01JF00000000000000000000W2";
    expect(await core.endpoint.write(LANE_A, { outboxId, claimEpoch: 1, line: '{"cmd":"env"}' })).toEqual({
      written: true,
    });
    await echoed;
    expect(core.endpoint.send(LANE_A, { type: "lane.stop", reason: "task_ended" })).toBe(true);
    await exited;
    const hits = filesContaining(root, INJECTED);
    reportMetric("exact-value secret hits on disk", hits.length, 0);
    expect(hits).toEqual([]);
    core.stop();
  });
});
