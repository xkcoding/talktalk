import { expect, test } from "bun:test";

import { inspectPeer } from "./peer.ts";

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
