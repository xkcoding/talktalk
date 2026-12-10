// Shared paths for spike S4. Everything the spike writes lives under ROOT (mock repos, lane dirs)
// or under CTL (a stand-in for the core's control directory, removed by scripts/cleanup.sh).
import { homedir } from "node:os";
import { realpathSync } from "node:fs";

export const HOME = homedir();
export const ROOT = "/private/tmp/tts4"; // short: unix socket paths must stay < 104 bytes
export const CTL = `${HOME}/Library/Application Support/dev.talktalk.spike.s4`; // control dir stand-in (has a space, like the real one)
export const CTL_RUN = `${CTL}/run`;
export const OWNER_SOCK = `${CTL_RUN}/core.sock`;
export const OWNER_TOKEN = `${CTL_RUN}/owner.token`;
export const LANES_SOCK = `${CTL_RUN}/lanes.sock`;
export const DB = `${CTL}/talktalk.db`;

export const REPO = `${ROOT}/repo`;
export const COMMON_DIR = `${REPO}/.git`;
export const WT_ROOT = `${ROOT}/repo.worktrees`;

export type Lane = {
  id: string;
  change: string;
  worktree: string;
  branch: string;
  adminDir: string; // <common>/worktrees/<name>
  runtime: string; // <laneRuntime>/<laneId>, holds tt.sock
  tmp: string;
  proxyPort: number;
};

export function lane(id: string, change: string, proxyPort: number): Lane {
  const name = `${change}-g1`;
  return {
    id,
    change,
    worktree: `${WT_ROOT}/${name}`,
    branch: `change/${change}`,
    adminDir: `${COMMON_DIR}/worktrees/${name}`,
    runtime: `${ROOT}/lr/${id}`,
    tmp: `${ROOT}/lt/${id}`,
    proxyPort,
  };
}

export const L1 = lane("L1", "chg", 18431);
export const L2 = lane("L2", "other", 18432);

export const CODEX_HOME = `${HOME}/.codex`;
export const CODEX_LINK = "/opt/homebrew/bin/codex";
export const codexBin = () => realpathSync(CODEX_LINK); // process-path filters need the real path
export const GIT_DIR_BIN = "/Library/Developer/CommandLineTools/usr/bin"; // avoid the /usr/bin/git xcrun shim
export const UPSTREAM_PROXY = { host: "127.0.0.1", port: 10080 }; // owner's system proxy (scutil --proxy)
export const EVIDENCE = new URL("../evidence/", import.meta.url).pathname;
