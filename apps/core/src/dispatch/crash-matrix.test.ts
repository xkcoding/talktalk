import { test, expect } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { listLaneRecords, hostAlive } from "../lanes/records.ts";
import { shortRoot } from "../lanes/testing/core.ts";
import { MATRIX_CORE } from "./matrix-core.ts";

test.each(["death", "complete"])(
  "INV-DISPATCH-007 restart matrix %s",
  async (mode) => {
    const root = shortRoot(),
      ctl = join(root, "ctl");
    let pid: number | null | undefined;
    try {
      const tail = mode === "death" ? ["death"] : ["sample", "candidate", "cancel", "finish"];
      for (const stage of ["dispatch", "host", "turn", ...tail]) {
        const child = Bun.spawn([process.execPath, MATRIX_CORE, root, stage], { stdout: "ignore", stderr: "pipe" });
        const [exit, errors] = await Promise.all([child.exited, new Response(child.stderr).text()]);
        if (errors) throw new Error(stage + ": " + errors);
        if (stage === "death" || stage === "finish") {
          expect(exit).toBe(0);
          console.info("confirmed", stage);
        } else {
          expect(child.signalCode).toBe("SIGKILL");
          console.info("writer SIGKILL", stage);
        }
        if (stage !== "dispatch") {
          const records = listLaneRecords(ctl);
          expect(records).toHaveLength(1);
          pid ??= records[0]?.hostPid;
          expect(pid).toBeGreaterThan(0);
          expect(records[0]?.hostPid).toBe(pid);
        }
      }
    } finally {
      for (const record of listLaneRecords(ctl))
        if (record.hostPid && hostAlive(record)) process.kill(record.hostPid, "SIGTERM");
      rmSync(root, { recursive: true, force: true });
    }
  },
  120_000,
);
