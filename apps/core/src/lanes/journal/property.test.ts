// Property (task 1.3, INV-DISPATCH-007): for seeded random interleavings of agent records, core
// commits, acknowledgements, core crashes, connection drops and reconnects, every journaled record
// is applied exactly once and the acknowledged offset ends at the journal head.
import { expect, test } from "bun:test";
import path from "node:path";

import { fakePorts, seededRandom } from "../../kernel/fakes.ts";
import { forEachSeed, seeds } from "../../kernel/interleave.ts";
import type { Store } from "../../store/store.ts";
import { applyLaneRecord } from "../endpoint/apply.ts";
import { applications, auditSink, LANE_A, openLaneStore, range, tempDir } from "../testing/support.ts";
import { AckState, ackedOffsetFile } from "./acked.ts";
import { openJournalFile } from "./file.ts";
import { Journal } from "./journal.ts";
import type { JournalRecord } from "./record.ts";

const ACTIONS = ["record", "deliver", "ack", "crash", "drop", "reconnect"] as const;
const WEIGHTS = [5, 6, 4, 1, 1, 3];
const STEPS = 60;

async function run(seed: number): Promise<void> {
  const random = seededRandom(seed);
  const pick = () => {
    let roll = random.next() * WEIGHTS.reduce((sum, weight) => sum + weight, 0);
    for (const [index, weight] of WEIGHTS.entries()) {
      roll -= weight;
      if (roll < 0) return ACTIONS[index];
    }
    return ACTIONS[0];
  };
  const dir = tempDir("property");
  const ports = fakePorts(seed);
  const dbPath = path.join(dir, "core.db");
  const journal = Journal.open(openJournalFile(path.join(dir, "journal.ndjson")));
  const ack = new AckState(ackedOffsetFile(path.join(dir, "acked.json")));
  const state: { store: Store | undefined; connected: boolean; coreAcked: number } = {
    store: await openLaneStore(dbPath, ports, true),
    connected: false,
    coreAcked: -1,
  };
  let toCore: JournalRecord[] = [];
  let toHost: number[] = [];

  const connect = async () => {
    state.store ??= await openLaneStore(dbPath, ports, true);
    state.connected = true;
    toCore = ack.replay(journal, state.coreAcked);
  };
  const deliver = async (store: Store) => {
    const record = toCore.shift();
    if (record === undefined) return;
    const outcome = await applyLaneRecord(store, LANE_A, record, auditSink);
    if (outcome.kind === "applied" || outcome.kind === "duplicate") {
      state.coreAcked = Math.max(state.coreAcked, outcome.offset);
      toHost.push(outcome.offset);
    }
  };
  const disconnect = (crash: boolean) => {
    state.connected = false;
    toCore = [];
    toHost = [];
    if (!crash) return;
    state.store?.close();
    state.store = undefined;
    state.coreAcked = -1;
  };

  await connect();
  for (let step = 0; step < STEPS; step += 1) {
    const action = pick();
    if (action === "record") {
      const record = journal.append({ dir: "in", line: `{"step":${step}}` }, 1, { wallMs: step, monoMs: step });
      if (state.connected) toCore.push(record);
    } else if (action === "deliver" && state.connected && state.store !== undefined) await deliver(state.store);
    else if (action === "ack" && state.connected) {
      const offset = toHost.shift();
      if (offset !== undefined) ack.ack(offset, journal.head);
    } else if (action === "crash" || action === "drop") disconnect(action === "crash");
    else if (action === "reconnect" && !state.connected) await connect();
  }
  // Quiesce: reconnect and drain both directions.
  if (!state.connected) await connect();
  const store = state.store;
  if (store === undefined) throw new Error("store not open");
  for (let pending = toCore.length; pending > 0; pending = toCore.length) await deliver(store);
  for (const offset of toHost.splice(0)) ack.ack(offset, journal.head);
  const offsets = range(0, journal.head);
  expect(applications(store, LANE_A, offsets)).toEqual(offsets.map(() => 1));
  expect(ack.acked).toBe(journal.head);
  store.close();
}

test("INV-DISPATCH-007 property: applied records equal journaled records across crashes and reconnects", async () => {
  expect(await forEachSeed(seeds(30), run)).toBeGreaterThan(0);
}, 60_000);
