import { expect, test } from "bun:test";

import { fakePorts } from "../../../kernel/fakes.ts";
import { decodeRecord } from "../../../lanes/journal/record.ts";
import { startStore } from "../../../store/recovery.ts";
import { tempDb } from "../../../store/testing/fixture.ts";
import { observe, written } from "../ack/journal.ts";
import { effects } from "../testing/actions.ts";
import { origin, setupRelay } from "../testing/fixture.ts";
import { resolved } from "../testing/journal.ts";
import { registerRecovery } from "./recover.ts";
test.each(["none", "out", "ack"])(
  "INV-OUTBOX-002: recover SQLite after SIGKILL at %s without another send",
  async (step) => {
    const path = tempDb();
    const child = Bun.spawn({
      cmd: [process.execPath, import.meta.dir + "/../testing/crash.ts", path, step],
      env: { ...process.env },
      stdout: "ignore",
      stderr: "pipe",
    });
    await child.exited;
    expect({ signal: child.signalCode, stderr: await new Response(child.stderr).text() }).toEqual({
      signal: "SIGKILL",
      stderr: "",
    });
    const { registry } = setupRelay(),
      ports = fakePorts(51);
    registry.registerRecoveryHook("fake_lane", 10, async (recovery) => {
      const file = Bun.file(path + ".ndjson");
      if (!(await file.exists())) return;
      for (const line of (await file.text()).trim().split("\n")) {
        const r = decodeRecord(line);
        if (!r || r.dir === "meta") throw Error();
        if (r.dir === "in")
          expect(JSON.parse(r.line)).toMatchObject({ method: "serverRequest/resolved", params: { requestId: 41 } });
        const applied = await recovery.commit(
          { commandId: ports.ids.id("cmd"), name: "journal.replay", actor: "module:lane", args: {} },
          (ctx) => ({
            result: null,
            ...(r.dir === "out" ? written(ctx, origin, r) : observe(ctx, resolved(41, r.offset))),
          }),
        );
        expect(applied.ok).toBe(true);
      }
    });
    registerRecovery(registry, () => ports.ids.id("cmd"));
    for (let boot = 0; boot < 2; boot++) {
      const store = await startStore({ registry, path, ports });
      expect(store.snapshot(["approvals"]).rows).toMatchObject([
        { state: step === "none" ? "delivery_failed" : step === "out" ? "sending" : "denied" },
      ]);
      expect(effects({ store, path })).toMatchObject([{ status: step === "none" ? "failed" : "done", attempts: 1 }]);
      store.close();
    }
  },
);
