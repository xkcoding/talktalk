import { expect, test } from "bun:test";

import { isPlainObject } from "@talktalk/protocol";

import { effectContext, testIdentity } from "../../../../../packages/testkit/src/agents/ports.ts";
import { loadFixture } from "../../../../../packages/testkit/src/agents/replay.ts";
import { recoveryFixture } from "./recovery-fixture.test.ts";

test.each(["restored", "other thread", "duplicate", "invalid", "after send", "before response"])(
  "resume usage %s",
  async (variant) => {
    const identity = testIdentity({ connEpoch: 2 });
    const h = await recoveryFixture(identity);
    const pending = h.session.resume(
      { threadId: "thread", by: "owner", previousConnEpoch: 1 },
      effectContext(identity),
    );
    await h.waitWrites(3);
    const usage = {
      method: "thread/tokenUsage/updated",
      params: {
        threadId: variant === "other thread" ? "other" : "thread",
        turnId: "old",
        tokenUsage: { last: { inputTokens: variant === "invalid" ? -1 : 20 } },
      },
    };
    if (variant !== "before response") {
      const fixture = loadFixture(`${import.meta.dir}/fixtures/codex-recovery-resume-0.177.3.ndjson`);
      await h.receive(fixture.records[1]?.frame);
      expect((await pending).ok).toBe(true);
    }
    if (variant === "after send")
      expect((await h.session.send({ text: "new" }, effectContext(identity))).ok).toBe(true);
    await h.receive(usage);
    if (variant === "duplicate") await h.receive(usage);
    expect(h.events.some((e) => e.type === "usage")).toBe(false);
    expect(h.events.some((e) => e.type === "session.error")).toBe(variant !== "restored");
    if (variant === "restored") {
      expect((await h.session.send({ text: "new" }, effectContext(identity))).ok).toBe(true);
      const turn = { id: "new", status: "inProgress", items: [] };
      const sent = h.write.frames()[3];
      if (!isPlainObject(sent) || sent["method"] !== "turn/start") throw new Error("missing turn");
      await h.receive({ id: sent["id"], result: { turn } });
      await h.receive({ method: "turn/started", params: { threadId: "thread", turn } });
      await h.receive({ ...usage, params: { ...usage.params, turnId: "new" } });
      await h.receive({
        method: "account/rateLimits/updated",
        params: { rateLimits: { primary: null, secondary: null } },
      });
      expect(h.events.filter((e) => e.type === "usage")).toMatchObject([
        { turnId: "new", counters: { inputTokens: 20 } },
      ]);
      expect(h.events.some((e) => e.type === "session.error")).toBe(false);
    }
  },
);
