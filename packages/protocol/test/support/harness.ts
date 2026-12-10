// A client wired to fakes, plus the core frames the tests deliver.
import { createCoreClient, type Auth } from "../../src/index.ts";
import { FakePort, FakeScheduler, counterIds, fakeClock, flush } from "./fakes.ts";
import { AT, CORE_FRAMES } from "./fixtures.ts";

export function harness(auth: Auth = { kind: "bridged" }) {
  const port = new FakePort();
  const scheduler = new FakeScheduler();
  const client = createCoreClient({
    port,
    auth,
    clock: fakeClock(scheduler),
    scheduler,
    ids: counterIds(),
    client: { kind: "shell", version: "0.1.0" },
  });
  /** Complete the pending open and answer `hello` with `welcome`. */
  const connect = async () => {
    await flush();
    port.deliver(CORE_FRAMES.welcome);
  };
  return { port, scheduler, client, connect };
}

export const snapshot = (subscriptionId: string, rows: readonly unknown[], seq = 40, index = 0, last = true) => ({
  type: "snapshot",
  subscriptionId,
  asOf: AT,
  seq,
  chunk: { index, last },
  rows,
});

export const changed = (
  subscriptionId: string,
  seq: number,
  row: { entity: string; id: string } | null,
  ref?: { entity: string; id: string },
) => ({
  type: "changed",
  subscriptionId,
  seq,
  entity: row?.entity ?? ref?.entity,
  id: row?.id ?? ref?.id,
  row,
});
