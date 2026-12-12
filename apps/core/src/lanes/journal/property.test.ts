// Property (task 1.3, INV-DISPATCH-007): for seeded random interleavings of agent records, core
// commits (some answered `store_busy` and retried on the fake scheduler), acknowledgements, core
// crashes, connection drops and reconnects, every journaled record is applied exactly once and the
// acknowledged offset ends at the journal head. The core side is the endpoint's RecordApplier.
import { expect, test } from "bun:test";
import path from "node:path";

import { drive, fakePorts, seededRandom } from "../../kernel/fakes.ts";
import { forEachSeed, seeds } from "../../kernel/interleave.ts";
import type { Store } from "../../store/store.ts";
import { RecordApplier } from "../endpoint/applier.ts";
import { applications, auditSink, injectStoreBusy, LANE_A, openLaneStore, range, tempDir } from "../testing/support.ts";
import { AckState, ackedOffsetFile } from "./acked.ts";
import { openJournalFile } from "./file.ts";
import { Journal } from "./journal.ts";
import type { JournalRecord } from "./record.ts";

const ACTIONS = ["record", "deliver", "ack", "crash", "drop", "reconnect", "tick"] as const;
const WEIGHTS = [5, 6, 4, 1, 1, 3, 3];
/** Share of `lane.record` commits answered `store_busy`. */
const BUSY = 0.25;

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
  const open = async () => {
    const store = await openLaneStore(dbPath, ports, true);
    injectStoreBusy(store, () => random.next() < BUSY);
    return store;
  };
  const state: { store: Store | undefined; connected: boolean; coreAcked: number; applier?: RecordApplier } = {
    store: await open(),
    connected: false,
    coreAcked: -1,
  };
  let toCore: JournalRecord[] = [];
  let toHost: number[] = [];

  const connect = async () => {
    const store = (state.store ??= await open());
    state.connected = true;
    toCore = ack.replay(journal, state.coreAcked);
    toHost = [];
    const sent = toHost;
    state.applier = new RecordApplier({
      store,
      laneId: LANE_A,
      sink: auditSink,
      scheduler: ports.scheduler,
      committed: (_record, outcome) => {
        state.coreAcked = Math.max(state.coreAcked, outcome.offset);
        sent.push(outcome.offset);
      },
    });
  };
  const deliver = async () => {
    const record = toCore.shift();
    if (record === undefined) return;
    state.applier?.submit(record);
    await state.applier?.settled();
  };
  const disconnect = (crash: boolean) => {
    state.connected = false;
    state.applier?.close();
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
    } else if (action === "deliver" && state.connected) await deliver();
    else if (action === "tick") {
      ports.time.advanceToNext();
      await state.applier?.settled();
    } else if (action === "ack" && state.connected) {
      const offset = toHost.shift();
      if (offset !== undefined) ack.ack(offset, journal.head);
    } else if (action === "crash" || action === "drop") disconnect(action === "crash");
    else if (action === "reconnect" && !state.connected) await connect();
  }
  // Quiesce: reconnect and drain both directions.
  if (!state.connected) await connect();
  const store = state.store;
  if (store === undefined || state.applier === undefined) throw new Error("store not open");
  for (let pending = toCore.length; pending > 0; pending = toCore.length) await deliver();
  await drive(ports.time, state.applier.idle);
  for (const offset of toHost.splice(0)) ack.ack(offset, journal.head);
  const offsets = range(0, journal.head);
  expect(applications(store, LANE_A, offsets)).toEqual(offsets.map(() => 1));
  expect(ack.acked).toBe(journal.head);
  store.close();
}

test("INV-DISPATCH-007 property: applied records equal journaled records across crashes and reconnects", async () => {
  expect(await forEachSeed(seeds(30), run)).toBeGreaterThan(0);
}, 60_000);
