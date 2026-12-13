import fs from "node:fs";
import path from "node:path";

import { isIdOf, type Cancel } from "@talktalk/protocol";

import type { Ports } from "../../kernel/ports.ts";
import type { AgentLauncher } from "../../lanes/host/agent.ts";
import { Forwarder } from "../../lanes/host/forwarder.ts";
import { LaneHost } from "../../lanes/host/lane-host.ts";
import { LaneMembers } from "../../lanes/host/members.ts";
import { reap } from "../../lanes/host/reap.ts";
import { stopLane } from "../../lanes/host/stop.ts";
import { systemProcessTable, type ProcessTable } from "../../lanes/host/tree.ts";
import { AckState, ackedOffsetFile } from "../../lanes/journal/acked.ts";
import { DurableJournal } from "../../lanes/journal/durable.ts";
import { openJournalFile } from "../../lanes/journal/file.ts";
import { Journal } from "../../lanes/journal/journal.ts";
import { sandboxedLauncher } from "../../lanes/profile/launch.ts";
import { renderProfile } from "../../lanes/profile/render.ts";
import type { CodexLaunch } from "./launch.ts";
import { ContractChannel } from "./real-host-channel.ts";
import type { ContractLayout } from "./real-host-layout.ts";
import type { contractRedaction } from "./real-host-redaction.ts";
import { digest } from "./schema.ts";

export function containedLauncher(layout: ContractLayout, command: CodexLaunch): AgentLauncher {
  const rendered = renderProfile(layout.profile, (p) => fs.realpathSync(p));
  if (
    !rendered.ok ||
    digest(Buffer.from(rendered.profile)) !== layout.profileSha256 ||
    command.executable !== layout.profile.agentRealPath ||
    command.cwd !== layout.plan.cwd
  )
    throw new Error("contract_profile_validation_failed");
  return sandboxedLauncher(
    {
      profile: layout.profile,
      profilePath: path.join(layout.profile.controlDir, "profile.sb"),
      sandboxPolicy: "externalSandbox",
      agent: { argv: [command.executable, ...command.argv], env: command.env, cwd: command.cwd },
    },
    { realpath: (p) => fs.realpathSync(p) },
  );
}
/** Native inventory remains memory-only and bounded; descendants use C7 membership cleanup on every exit. */
export async function collectInventory(launcher: AgentLauncher, ports: Ports, table = systemProcessTable) {
  const members = new LaneMembers(table);
  const proc = launcher.launch(1);
  members.add(proc.pid);
  let sweep: Cancel | undefined;
  const scan = () => {
    members.sweep();
    sweep = ports.scheduler.after(100, scan);
  };
  scan();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const timeout = Promise.withResolvers<never>();
  const cancel = ports.scheduler.after(60_000, () => timeout.reject(new Error("contract_inventory_timeout")));
  const output = async () => {
    for await (const chunk of proc.stdout) {
      bytes += chunk.length;
      if (bytes > 8 * 1024 * 1024) throw new Error("contract_inventory_limit");
      chunks.push(chunk);
    }
  };
  const stderr = async () => {
    let count = 0;
    for await (const chunk of proc.stderr) {
      count += chunk.byteLength; // drain, never retain
      if (count > 8 * 1024 * 1024) throw new Error("contract_inventory_stderr_limit");
    }
  };
  try {
    const result = await Promise.race([Promise.all([proc.exited, output(), stderr()]), timeout.promise]);
    return { exitCode: result[0].code ?? 1, stdout: Buffer.concat(chunks).toString("utf8") };
  } finally {
    cancel();
    sweep?.();
    await reap({ members, processes: table, scheduler: ports.scheduler, boundMs: 1000 });
  }
}
/** The native and fake-process tests share this C7 journal/host/lease/cleanup composition. */
export async function startContractLane(
  layout: ContractLayout,
  launcher: AgentLauncher,
  ports: Ports,
  redaction: ReturnType<typeof contractRedaction>,
  epoch: number,
  processes: ProcessTable = systemProcessTable,
) {
  const dir = layout.profile.controlDir;
  const file = openJournalFile(path.join(dir, "journal.ndjson"));
  const journal = Journal.open(file);
  if (journal.lastConnEpoch + 1 !== epoch) {
    file.close();
    throw new Error("contract_epoch_refused");
  }
  const durable = new DurableJournal(journal, { ...ports, retryMs: 1000 });
  if (!isIdOf("lane", layout.profile.laneId)) {
    file.close();
    throw new Error("contract_lane_id_invalid");
  }
  const host = new LaneHost({
    laneId: layout.profile.laneId,
    token: "local-contract-channel",
    hostPid: process.pid,
    journal: durable,
    forwarder: new Forwarder(journal, new AckState(ackedOffsetFile(path.join(dir, "ack.json")))),
    launcher,
    clock: ports.clock,
    scheduler: ports.scheduler,
    redact: (line) => redaction.line(line),
    processes,
    members: new LaneMembers(processes, { file: path.join(dir, "members.json") }),
  });
  const welcomed = Promise.withResolvers<void>();
  host.onWelcome(() => welcomed.resolve());
  const channel = new ContractChannel(host);
  await welcomed.promise;
  let stopping: Promise<void> | undefined;
  const stop = () =>
    (stopping ??= (async () => {
      channel.close();
      try {
        await stopLane(host, "contract_close", { scheduler: ports.scheduler, exit: () => {} });
      } finally {
        durable.close();
        file.close();
      }
      if (host.members.sweep().length !== 0) throw new Error("contract_members_survived");
    })());
  try {
    await host.startAgent();
  } catch {
    await stop();
    throw new Error("contract_start_failed");
  }
  return { host, channel, stop };
}
