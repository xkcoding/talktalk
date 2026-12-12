import { parseFrame, PROTOCOL_VERSION, type EffectId } from "@talktalk/protocol";

import { framePair, type FramePort } from "../../lanes/frames.ts";
import type { LaneHost } from "../../lanes/host/lane-host.ts";
import type { JournalRecord } from "../../lanes/journal/record.ts";
import { HostFrame } from "../../lanes/wire.ts";

/** Same-process C7 host composition; actual C7 framing, lease and write handler remain authoritative. */
export class ContractChannel {
  readonly port: FramePort;
  readonly written = new Map<EffectId, JournalRecord>();
  readonly #pending = new Map<string, ReturnType<typeof Promise.withResolvers<boolean>>>();
  readonly #records: JournalRecord[] = [];
  #listener: ((record: JournalRecord) => void) | undefined;
  #closed = false;
  constructor(host: LaneHost) {
    const [core, lane] = framePair();
    this.port = core;
    core.onLine((line) => {
      const parsed = parseFrame(HostFrame, line);
      if (!parsed.ok) {
        this.close();
        return;
      }
      const frame = parsed.frame;
      if (frame.type === "lane.hello")
        core.send({ type: "lane.welcome", coreVersion: "0.0.0", protocolVersion: PROTOCOL_VERSION, ackedOffset: -1 });
      else if (frame.type === "lane.record") {
        const record = frame.record;
        if (record.dir === "out") this.written.set(record.outboxId, record);
        if (this.#listener) this.#listener(record);
        else this.#records.push(record);
      } else if (frame.type === "lane.writeResult") {
        const key = `${frame.outboxId}:${frame.claimEpoch}`;
        this.#pending.get(key)?.resolve(frame.written);
        this.#pending.delete(key);
      }
    });
    core.onClose(() => {
      this.#closed = true;
      for (const wait of this.#pending.values()) wait.reject(new Error("contract_write_unknown"));
      this.#pending.clear();
    });
    host.attach(lane);
  }
  subscribe(listener: (record: JournalRecord) => void): () => void {
    this.#listener = listener;
    for (const record of this.#records.splice(0)) listener(record);
    return () => {
      this.#listener = undefined;
    };
  }
  async write(outboxId: EffectId, claimEpoch: number, line: string): Promise<boolean> {
    if (this.#closed) return false;
    const key = `${outboxId}:${claimEpoch}`;
    if (this.#pending.has(key)) throw new Error("contract_duplicate_write");
    const done = Promise.withResolvers<boolean>();
    this.#pending.set(key, done);
    this.port.send({ type: "lane.write", outboxId, claimEpoch, line });
    return done.promise;
  }
  close(): void {
    this.port.close();
  }
}
