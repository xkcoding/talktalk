import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { automaticUpdates, harnessCandidates, plistWrites } from "./rust-fixture.ts";

test("only Cargo shell test output directories supply harness candidates", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "harness-"));
  const expected = ["deps", "build/talktalk-shell/abc/out"];
  try {
    for (const dir of [...expected, "incremental/other", "build/other/abc/out"]) {
      fs.mkdirSync(path.join(root, dir), { recursive: true });
      fs.writeFileSync(path.join(root, dir, "talktalk_shell-abc"), "");
    }
    expect(harnessCandidates(root).toSorted()).toEqual(
      expected.map((dir) => path.join(root, dir, "talktalk_shell-abc")).toSorted(),
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// The protocol registry indexes Bun titles. Run the corresponding native
// assertions on the supported platform, including their fake launchctl.
if (process.platform === "darwin") {
  test("INV-DAEMON-001 update and start never rewrite an unchanged plist", () => expect(plistWrites()).toBe(0));
  test("INV-DAEMON-005 an automatic restart cannot repeat after a failed attempt", () =>
    expect(automaticUpdates()).toBe(1));
}
