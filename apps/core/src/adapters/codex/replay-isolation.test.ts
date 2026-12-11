import { expect } from "bun:test";

import { VirtualScheduler } from "../../../../../packages/testkit/src/agents/ports.ts";
import type { Fixture } from "../../../../../packages/testkit/src/agents/replay.ts";
import type { OpResult } from "../contract.ts";
import { decodeEnvelope } from "./envelope.ts";
import { IsolationGate } from "./isolation-gate.ts";
import { accountReady, checkIsolation } from "./isolation.ts";
import { isolationArguments } from "./launch.ts";
import { assertFixture } from "./replay-assert.test.ts";

export const isolationVariants = [
  "isolation-user",
  "isolation-project",
  "isolation-plugin",
  "isolation-hooks",
  "isolation-pages",
  "isolation-tools",
  "isolation-info",
  "isolation-stdio",
  "isolation-http",
  "isolation-unknown",
  "isolation-query-error",
  "isolation-hook-started",
  "isolation-elicitation",
  "isolation-login",
] as const;

export async function replayIsolation(fixture: Fixture): Promise<readonly unknown[]> {
  const variant = fixture.manifest.scenario.replace("matrix-", "");
  const frames = fixture.records.map((record) => decodeEnvelope(JSON.stringify(record.frame)));
  if (frames.some((frame) => frame === undefined)) throw new Error("fixture_frame_invalid");
  const calls: unknown[] = [],
    declines: unknown[] = [],
    stopped: string[] = [];
  const rpc = {
    request: (method: string, params: unknown): Promise<OpResult<unknown>> => {
      calls.push({ method, params });
      const frame = frames.shift();
      return Promise.resolve(
        frame?.kind === "response"
          ? { ok: true, value: frame.result }
          : { ok: false, refusal: { code: "protocol_error", reason: "synthetic_remote_error" } },
      );
    },
  };
  if (
    [
      "isolation-user",
      "isolation-project",
      "isolation-plugin",
      "isolation-stdio",
      "isolation-http",
      "isolation-unknown",
    ].includes(variant)
  ) {
    const frame = frames[0];
    if (frame?.kind !== "response") throw new Error("inventory_fixture_invalid");
    const launch = isolationArguments(frame.result);
    assertFixture(launch, fixture.expected[0]);
    if (launch.ok) {
      expect(JSON.stringify(launch.value)).not.toContain("sentinel-command");
      expect(launch.value).toContain("features.hooks=false");
      expect(launch.value).toContain("plugins._default.enabled=false");
    }
  } else if (variant === "isolation-hook-started" || variant === "isolation-elicitation") {
    const gate = new IsolationGate(
      {
        scheduler: new VirtualScheduler(),
        rpc,
        stop: (reason) => {
          stopped.push(reason);
        },
        decline: (id, result) => {
          declines.push({ id, result });
          return Promise.resolve({ ok: true, value: undefined });
        },
      },
      "/lane",
    );
    const frame = frames[0];
    if (frame === undefined) throw new Error("runtime_fixture_missing");
    await gate.observe(frame);
    assertFixture({ ready: gate.ready, stopped, declines }, fixture.expected[0]);
  } else {
    const result =
      variant === "isolation-login" ? await accountReady(rpc) : await checkIsolation(rpc, "/lane", "thread");
    assertFixture({ result, calls }, fixture.expected[0]);
    expect(frames).toEqual([]);
  }
  return [...calls, ...declines];
}
