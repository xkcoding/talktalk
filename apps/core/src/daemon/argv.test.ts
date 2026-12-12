import { expect, test } from "bun:test";

import { PROTOCOL_VERSION } from "@talktalk/protocol";

import { CORE_VERSION, dispatch } from "../main.ts";

function run(...args: string[]) {
  return Bun.spawnSync([process.execPath, import.meta.resolveSync("../main.ts"), ...args], {
    stdin: "ignore",
    env: { ...process.env, TALKTALK_CONTROL_DIR: process.env["HOME"] },
  });
}
test("--version emits exactly one JSON line", () => {
  const child = run("--version");
  expect(child.exitCode).toBe(0);
  expect(child.stdout.toString()).toBe(
    JSON.stringify({ coreVersion: CORE_VERSION, protocolMajor: PROTOCOL_VERSION.major }) + "\n",
  );
});
test("unknown or malformed subcommands exit non-zero", () => {
  for (const args of [[], ["unknown"], ["serve", "extra"], ["lanes", "stop"]]) expect(run(...args).exitCode).toBe(64);
});
test("routes C7 commands and returns their exit codes", () => {
  expect(run("lane-host").exitCode).toBe(64);
  expect(run("tt").exitCode).toBe(2);
  expect(run("lanes", "list").stdout.toString().trim()).toBe("[]");
  const child = run("lanes", "stop-all");
  expect(child.exitCode).toBe(0);
  expect(JSON.parse(child.stdout.toString())).toEqual({ stopped: [], incomplete: [] });
});
test("serve receives the empty module registry", async () => {
  expect(
    await dispatch(["serve"], async (dir, registered) => {
      expect(dir).toBeTruthy();
      expect(registered).toEqual([]);
      return 7;
    }),
  ).toBe(7);
});
