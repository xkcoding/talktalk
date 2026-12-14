import { appendFileSync } from "node:fs";

import { encodeRecord } from "../../../lanes/journal/record.ts";
import { ask, effects } from "./actions.ts";
import { fixture } from "./fixture.ts";
import { flight } from "./journal.ts";
import { choose } from "./owner.ts";
export function spawnCrash(path: string, step: string) {
  return Bun.spawn({
    cmd: [process.execPath, import.meta.path, path, step],
    env: { ...process.env },
    stdout: "ignore",
    stderr: "pipe",
  });
}
if (import.meta.main) {
  const [, , path, step] = process.argv;
  if (!path) throw Error();
  const h = await fixture(undefined, path);
  await ask(h.store);
  await choose(h.store);
  const sent = await flight(h.store, effects(h)[0]);
  if (!sent.ok) throw Error();
  const at = { wallMs: h.ports.clock.wallMs(), monoMs: 0 };
  const file = path + ".ndjson";
  if (step !== "none")
    appendFileSync(
      file,
      encodeRecord({
        dir: "out",
        connEpoch: 1,
        offset: 3,
        at,
        outboxId: sent.row.id,
        claimEpoch: sent.row.claimEpoch,
        line: JSON.stringify({ id: 41, result: { decision: "decline" } }),
      }),
    );
  if (step === "ack")
    appendFileSync(
      file,
      encodeRecord({
        dir: "in",
        connEpoch: 1,
        offset: 4,
        at,
        line: JSON.stringify({ method: "serverRequest/resolved", params: { threadId: "thread", requestId: 41 } }),
      }),
    );
  process.kill(process.pid, "SIGKILL");
}
