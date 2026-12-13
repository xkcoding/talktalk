import { expect, test } from "bun:test";

import { mandateOf } from "../../../authz/mandate/persist.ts";
import { effects } from "../testing/actions.ts";
import { fixture, opened } from "../testing/fixture.ts";
import { choose, items, network } from "../testing/owner.ts";
test.each(["allow_for_task", "allow_once"] as const)(
  "INV-APPROVAL-004: %s grant scope and exact audit identity",
  async (decision) => {
    const h = await fixture(),
      s = h.store;
    await network(s);
    expect((await choose(s, decision)).ok).toBe(true);
    await network(s, 42);
    await network(s, 43, "other.example.com");
    const grant = mandateOf(s.snapshot(["tasks"]).rows[0])?.grants[0];
    if (decision === "allow_for_task") {
      expect(grant).toBeDefined();
      expect(s.auditTrail("authz_decision", opened(42).requestKey)).toMatchObject([
        { decider: "grant:" + grant?.id, to: "allow" },
      ]);
      expect(effects(h)[1]?.payload).toMatchObject({
        answer: { requestKey: opened(42).requestKey, decision: "accept" },
      });
      expect(items(s)).toHaveLength(2);
    } else {
      expect(grant).toBeUndefined();
      expect(effects(h)).toHaveLength(1);
      expect(items(s)).toHaveLength(3);
    }
    expect(s.auditTrail("authz_decision", opened(43).requestKey)[0]?.to).toBe("owner");
    s.close();
  },
);

test("INV-APPROVAL-002: existing network peer stays pending and the owner sees the destination release risk", async () => {
  const h = await fixture(),
    s = h.store;
  try {
    await network(s);
    await network(s, 42);
    const first = items(s)[0];
    expect(first?.context.text).toContain("https://api.example.com:443");
    expect(first?.context.text).toContain("仅允许一次也可能放行同一目标的其他请求");
    expect((await choose(s, "allow_for_task")).ok).toBe(true);
    expect(
      items(s).find((i) => "requestKey" in i.origin && i.origin.requestKey === opened(42).requestKey),
    ).toMatchObject({ state: "open", displayState: "pending" });
    expect(effects(h)).toHaveLength(1);
    await network(s, 43);
    expect(items(s)).toHaveLength(2);
    expect(effects(h)[1]?.payload).toMatchObject({ answer: { requestKey: opened(43).requestKey, decision: "accept" } });
  } finally {
    s.close();
  }
});
