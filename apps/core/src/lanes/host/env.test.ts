// The agent's explicit spawn environment and argv-only paths (task 3.2).
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { FAKE_AGENT_ENTRY } from "../testing/fake-agent.ts";
import { tempDir } from "../testing/support.ts";
import { spawnAgent } from "./agent.ts";
import { laneEnv, type LaneEnvInput } from "./env.ts";

const S4_KEYS = [
  "ALL_PROXY",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_NOSYSTEM",
  "HOME",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "PATH",
  "TMPDIR",
  "TT_ATTEMPT_ID",
  "TT_GENERATION",
  "TT_SOCKET",
  "TT_TASK_ID",
  "USER",
];

function input(root: string, overrides: Partial<LaneEnvInput> = {}): LaneEnvInput {
  return {
    home: path.join(root, "home"),
    user: "owner",
    developerDir: "/Library/Developer/CommandLineTools",
    laneTmp: path.join(root, "lt"),
    gitConfig: path.join(root, "gitconfig"),
    proxyPort: 18431,
    ttSocket: path.join(root, "Application Support", "lr", "tt.sock"),
    taskId: "task_01JF0000000000000000000001",
    attemptId: "attempt_01JF0000000000000000000001",
    generation: 2,
    secrets: { NPM_TOKEN: "fake-value" },
    ...overrides,
  };
}

async function envDump(env: Record<string, string>, cwd: string, args: readonly string[]) {
  const agent = spawnAgent({ argv: [process.execPath, FAKE_AGENT_ENTRY, ...args], env, cwd });
  agent.write('{"cmd":"env"}\n{"cmd":"exit","code":0}\n');
  const text = await new Response(agent.stdout).text();
  await agent.exited;
  const line = text.split("\n").find((entry) => entry.startsWith('{"env"'));
  const value: unknown = JSON.parse(line ?? "{}");
  const field = (key: string): unknown =>
    typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
  const seen = field("env");
  const argv = field("argv");
  const entries: [string, unknown][] = typeof seen === "object" && seen !== null ? Object.entries(seen) : [];
  return {
    env: Object.fromEntries(entries.map(([key, entry]) => [key, String(entry)])),
    argv: Array.isArray(argv) ? argv.map(String) : [],
    cwd: String(field("cwd")),
  };
}

describe("explicit env", () => {
  test("explicit env: the agent sees exactly the S4 lane environment plus the injected credential", async () => {
    const root = tempDir("env");
    process.env["TT_LANE_HOST_ONLY"] = "must-not-leak";
    const dump = await envDump(laneEnv(input(root)), root, []);
    delete process.env["TT_LANE_HOST_ONLY"];
    expect(Object.keys(dump.env).toSorted()).toEqual([...S4_KEYS, "NPM_TOKEN"].toSorted());
    expect(dump.env["TT_LANE_HOST_ONLY"]).toBeUndefined();
    expect(dump.env["PATH"]?.split(":")[0]).toBe("/Library/Developer/CommandLineTools/usr/bin");
    expect(dump.env["NO_PROXY"]).toBe("");
    expect(dump.env["HTTPS_PROXY"]).toBe("http://127.0.0.1:18431");
    expect(dump.env["TMPDIR"]).toBe(`${path.join(root, "lt")}/`);
    expect(dump.env["GIT_CONFIG_NOSYSTEM"]).toBe("1");
  });

  test("explicit env: a control dir path containing a space reaches the child intact", async () => {
    const root = tempDir("env");
    const spaced = path.join(root, "Application Support", "dev.talktalk");
    fs.mkdirSync(spaced, { recursive: true });
    const dump = await envDump(laneEnv(input(root)), spaced, ["--control", spaced]);
    expect(dump.cwd).toBe(spaced);
    expect(dump.argv).toEqual(["--control", spaced]);
    expect(dump.env["TT_SOCKET"]).toBe(path.join(root, "Application Support", "lr", "tt.sock"));
  });

  test("explicit env: an injected credential cannot replace a lane variable", () => {
    expect(() => laneEnv(input("/x", { secrets: { HTTPS_PROXY: "http://evil" } }))).toThrow(
      "may not replace HTTPS_PROXY",
    );
  });
});
