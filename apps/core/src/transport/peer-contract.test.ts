import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { inspectPeer } from "./peer.ts";

test("PID-based classification explicitly documents its process-reuse residual risk", () => {
  const design = readFileSync(
    new URL("../../../../openspec/changes/core-transport/design.md", import.meta.url),
    "utf8",
  );
  expect(design).toContain("Residual risk: PID reuse");
  expect(design).toContain("LOCAL_PEERTOKEN");
  expect(design).toContain("sandbox_check_by_audit_token");
  expect(design).toContain("variadic");
});

test("peer inspection refuses changing PID or UID but cannot equate repeated numbers with process identity", () => {
  for (const changed of ["pid", "uid"]) {
    let pidReads = 0,
      uidReads = 0;
    expect(
      inspectPeer(
        {
          pid: () => 80 + (changed === "pid" && pidReads++ > 0 ? 1 : 0),
          uid: () => 501 + (changed === "uid" && uidReads++ > 0 ? 1 : 0),
          sandbox: () => 0,
        },
        1,
      ),
    ).toBeUndefined();
  }
});
