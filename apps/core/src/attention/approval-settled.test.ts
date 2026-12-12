import { expect, test } from "bun:test";

import { readItem } from "./records.ts";
import { enter, move } from "./testing/observed.ts";
import { sharedRequest } from "./testing/shared-request.ts";

test.each(["allowed_once", "denied", "expired"])(
  "INV-ATTN-002: externally %s approval does not reopen its waiting task mirror",
  async (state) => {
    const { store, approvalId, taskId, fields } = await sharedRequest("same-commit");
    if (state !== "expired")
      expect(await move(store, "approval", approvalId, "sending", undefined, {}, "owner")).toMatchObject({ ok: true });
    const outcome = await move(
      store,
      "approval",
      approvalId,
      state,
      state === "expired" ? "timeout" : undefined,
      {},
      state === "expired" ? "rule:approval.expired" : "owner",
    );
    expect(outcome).toMatchObject({ ok: true });
    expect(store.snapshot(["tasks"]).rows[0]?.state).toBe("waiting_approval");
    expect(
      store
        .snapshot(["attention"])
        .records.map(readItem)
        .filter((item) => item.state === "open"),
    ).toHaveLength(0);
    expect(store.snapshot(["attention"]).records).toHaveLength(1);
    expect(store.snapshot(["notification_candidates"]).records).toHaveLength(1);
    expect(
      await enter(store, "approval", store.ports.ids.id("approval"), "pending", {
        ...fields,
        taskId,
        requestKey: `${store.ports.ids.id("lane")}/1/new`,
      }),
    ).toMatchObject({ ok: true });
    expect(
      store
        .snapshot(["attention"])
        .records.map(readItem)
        .filter((item) => item.state === "open"),
    ).toHaveLength(1);
    expect(store.snapshot(["attention"]).records).toHaveLength(2);
    store.close();
  },
);
