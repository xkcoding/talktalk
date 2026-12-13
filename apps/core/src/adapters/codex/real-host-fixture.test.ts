import fs from "node:fs";
import path from "node:path";

import { fakePorts, drive } from "../../kernel/fakes.ts";
import type { AgentLauncher, ExitStatus } from "../../lanes/host/agent.ts";
import type { ProcessRow, ProcessTable } from "../../lanes/host/tree.ts";
import { Registry } from "../../store/registry.ts";
import { Store } from "../../store/store.ts";
import { contractScratch } from "./contract-scratch.test.ts";
import { contractConnection } from "./real-host-connection.ts";
import { CONTRACT_IDENTITY, contractLayout, prepareContractLayout } from "./real-host-layout.ts";
import { startContractLane } from "./real-host-process.ts";
import { contractRedaction } from "./real-host-redaction.ts";
import { registerContractStore } from "./real-host-store.ts";

export async function realBridgeFixture() {
  const root = contractScratch(".bridge-test-");
  const layout = contractLayout(root, "/owner", "/approved/codex");
  prepareContractLayout(layout);
  const ports = fakePorts(81),
    writes: string[] = [];
  const registry = new Registry();
  registerContractStore(registry);
  const store = Store.open({ path: path.join(layout.profile.controlDir, "core.db"), registry, ports });
  const rows: ProcessRow[] = [{ pid: 333, ppid: process.pid, pgid: 333, start: "synthetic-agent" }];
  const exit = Promise.withResolvers<ExitStatus>();
  const firstWrite = Promise.withResolvers<string>();
  let stdout: ReadableStreamDefaultController<Uint8Array> | undefined;
  const processTable: ProcessTable = {
    list: () => rows,
    kill(pid, signal) {
      if (signal === "SIGTERM" || signal === "SIGKILL") {
        const index = rows.findIndex((row) => row.pid === pid);
        if (index >= 0) rows.splice(index, 1);
        if (pid === 333 && stdout) {
          stdout.close();
          stdout = undefined;
          exit.resolve({ code: 0, signal: null });
        }
      }
      return true;
    },
  };
  const launcher: AgentLauncher = {
    launch: () => ({
      pid: 333,
      stdout: new ReadableStream({
        start(controller) {
          stdout = controller;
        },
      }),
      stderr: new ReadableStream({
        start(controller) {
          controller.close();
        },
      }),
      exited: exit.promise,
      write: (text) => {
        writes.push(text);
        firstWrite.resolve(text);
      },
    }),
  };
  const redact = contractRedaction(["synthetic-contract-canary"], layout.plan.cwd);
  const lane = await startContractLane(layout, launcher, ports, redact, 1, processTable);
  const connection = contractConnection({
    identity: CONTRACT_IDENTITY,
    ports,
    host: lane.host,
    channel: lane.channel,
    store,
    redact,
    agentRealPath: layout.profile.agentRealPath,
    profileSha256: layout.profileSha256,
    stop: lane.stop,
  });
  return {
    connection,
    lane,
    layout,
    ports,
    writes,
    firstWrite: firstWrite.promise,
    exited: exit.promise,
    rows,
    store,
    processTable,
    emit: (frame: object) => stdout?.enqueue(Buffer.from(`${JSON.stringify(frame)}\n`)),
    async close() {
      await drive(ports.time, connection.stop());
      store.close();
      fs.rmSync(root, { recursive: true });
    },
  };
}
