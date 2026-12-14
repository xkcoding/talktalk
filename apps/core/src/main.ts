import os from "node:os";
import path from "node:path";

import { PROTOCOL_VERSION } from "@talktalk/protocol";

import type { BuildModules } from "./daemon/module.ts";
import { serve } from "./daemon/serve.ts";
import { laneHostMain } from "./lanes/host/entry.ts";
import { LaneMembers } from "./lanes/host/members.ts";
import { systemProcessTable } from "./lanes/host/tree.ts";
import { hostAlive, listLaneRecords, membersPath } from "./lanes/records.ts";
import { stopAllLaneHosts } from "./lanes/stop-all.ts";
import { buildModules } from "./modules.ts";
import { ttCommand } from "./tt/main.ts";

/** Core build version; replaced by the release pipeline (step 09). */
declare const TALKTALK_BUILD_VERSION: string;
export const CORE_VERSION = typeof TALKTALK_BUILD_VERSION === "string" ? TALKTALK_BUILD_VERSION : "0.0.0";

function controlDir() {
  return process.env["TALKTALK_CONTROL_DIR"] || path.join(os.homedir(), "Library", "Application Support", "talktalk");
}

type Serve = (dir: string, build: BuildModules) => Promise<number>;

export async function dispatch(argv: readonly string[], runServe: Serve): Promise<number> {
  const [op, ...args] = argv;
  if (op === "tt") return ttCommand(args);
  if (op === "lanes" && args.length === 1 && args[0] === "list") {
    const root = controlDir();
    const live = listLaneRecords(root).filter(
      (record) =>
        hostAlive(record) ||
        new LaneMembers(systemProcessTable, { file: membersPath(root, record.laneId), readOnly: true }).sweep().length >
          0,
    );
    console.log(JSON.stringify(live.map((record) => record.laneId)));
    return 0;
  }
  if (op === "lanes" && args.length === 1 && args[0] === "stop-all") {
    const result = await stopAllLaneHosts(controlDir());
    console.log(JSON.stringify(result));
    return result.incomplete.length === 0 ? 0 : 1;
  }
  if (args.length === 0) {
    switch (op) {
      case "--version":
        console.log(JSON.stringify({ coreVersion: CORE_VERSION, protocolMajor: PROTOCOL_VERSION.major }));
        return 0;
      case "serve":
        return runServe(controlDir(), buildModules);
      case "lane-host":
        await laneHostMain();
        return 0;
    }
  }
  console.error("usage: talktalk-core serve | --version | lane-host | tt … | lanes list | lanes stop-all");
  return 64;
}

if (import.meta.main) {
  try {
    process.exitCode = await dispatch(process.argv.slice(2), (dir, build) => serve(dir, build, CORE_VERSION));
  } catch {
    console.error("core_command_failed");
    process.exitCode = 1;
  }
}
