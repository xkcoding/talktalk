import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { PROTOCOL_VERSION } from "@talktalk/protocol";

import { systemPorts } from "../kernel/ports.ts";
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
test("serve receives only a directory and the empty production builder", async () => {
  expect(
    await dispatch(["serve"], async (...args) => {
      expect(args).toHaveLength(2);
      const [dir, build] = args;
      expect(dir).toBeTruthy();
      expect(typeof build).toBe("function");
      const graph = build(systemPorts());
      expect(graph.modules).toEqual([]);
      expect("ownerSurface" in graph).toBe(false);
      return 7;
    }),
  ).toBe(7);
});

test("production entry calls serve with exactly three arguments", async () => {
  const outdir = fs.mkdtempSync(path.join(os.tmpdir(), "entry-"));
  try {
    await Bun.build({
      entrypoints: [import.meta.resolveSync("../main.ts")],
      target: "bun",
      outdir,
      plugins: [
        {
          name: "observe-serve",
          setup(build) {
            build.onLoad({ filter: /\/daemon\/serve\.ts$/ }, () => ({
              loader: "js",
              contents: "export function serve(...args) { console.log(args.length); return 0; }",
            }));
          },
        },
      ],
    });
    const child = Bun.spawnSync([process.execPath, path.join(outdir, "main.js"), "serve"], {
      env: { ...process.env, TALKTALK_CONTROL_DIR: outdir },
    });
    expect(child.exitCode).toBe(0);
    expect(child.stdout.toString().trim()).toBe("3");
  } finally {
    fs.rmSync(outdir, { recursive: true, force: true });
  }
});
