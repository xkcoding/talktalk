import { expect, test } from "bun:test";
import path from "node:path";

import { failureChecks } from "./acceptance.ts";

// The signed product bundle is a prerequisite only for the live acceptance test.
if (process.env["TT_NOTIFIER_ACCEPTANCE"] === "1") {
  test("INV-CLOSED-003: process faults preserve the item and reap the timed-out child", async () => {
    const exe = path.resolve(
      import.meta.dir,
      "../../../../../target/release/bundle/macos/talktalk.app/Contents/MacOS/talktalk-core",
    );
    const rows = await failureChecks(exe);
    expect(rows).toMatchObject([
      { result: "permission_denied", code: 3, reaped: true },
      { result: "permission_not_determined", code: 4, reaped: true },
      { result: "poster_unavailable", spawned: false },
      { result: "poster_timeout", kills: 1, reaped: true },
    ]);
    for (const row of rows) expect(row).toMatchObject({ retries: 0, needsYou: 1 });
  });
}
