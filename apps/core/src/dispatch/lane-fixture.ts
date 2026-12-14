import { readdirSync, readFileSync, lstatSync } from "node:fs";
import { join } from "node:path";

import { shortRoot } from "../lanes/testing/core.ts";
import { HOST_ENTRY } from "../lanes/testing/host-entry.ts";
import type { LaneStarts } from "./lane-start.ts";

// The Unix socket name is limited to 104 bytes on macOS.
export function socketRoot() {
  return shortRoot();
}
export function hostSettings(root: string, argv: readonly string[]): LaneStarts["ports"]["settings"] {
  return () => ({
    hostArgv: [process.execPath, HOST_ENTRY],
    argv,
    coreSocket: join(root, "ctl/run/lanes.sock"),
    user: "fixture",
    profile: {
      controlDir: join(root, "ctl"),
      laneTmp: root,
      gitCommonDir: root,
      worktreeAdminDir: root,
      laneRuntimeDir: root,
      gitConfig: root,
      ownerHome: root,
      developerDir: root,
      agentKind: "codex",
      agentHome: root,
      agentRealPath: process.execPath,
      execPaths: [],
      otherLanes: [],
    },
  });
}
export function exactHits(path: string, value: string): number {
  const info = lstatSync(path);
  if (info.isDirectory()) return readdirSync(path).reduce((n, child) => n + exactHits(join(path, child), value), 0);
  return Number(info.isFile() && readFileSync(path).includes(value));
}
