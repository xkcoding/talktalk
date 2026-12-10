import { expect, test } from "bun:test";

import { forEachSeed, Interleaver, SeedFailure, seeds } from "./interleave.ts";

/** Two "workers" increment a shared counter with a read and a write step each (a lost update). */
async function racyCounter(seed: number): Promise<{ total: number; trace: readonly string[] }> {
  const sched = new Interleaver(seed);
  let counter = 0;
  for (const worker of ["A", "B"]) {
    sched.spawn(`${worker}.read`, () => {
      const seen = counter;
      sched.spawn(`${worker}.write`, () => {
        counter = seen + 1;
      });
    });
  }
  const trace = await sched.runAll();
  return { total: counter, trace };
}

test("the same seed runs the same interleaving", async () => {
  for (const seed of seeds(20)) {
    expect((await racyCounter(seed)).trace).toEqual((await racyCounter(seed)).trace);
  }
});

async function assertNoLostUpdate(seed: number): Promise<void> {
  const { total } = await racyCounter(seed);
  if (total !== 2) throw new Error(`lost update: counter is ${total}`);
}

async function failureOf(list: number[]): Promise<unknown> {
  try {
    await forEachSeed(list, assertNoLostUpdate);
  } catch (error) {
    return error;
  }
  return undefined;
}

test("a planted failing interleaving reproduces with its printed seed", async () => {
  const failure = await failureOf(seeds(200));
  expect(failure).toBeInstanceOf(SeedFailure);
  const printed = failure instanceof SeedFailure ? failure.message : "";
  const seed = Number(/TT_SEED=(\d+)/.exec(printed)?.[1]);
  expect(printed).toContain("lost update: counter is 1");
  // Re-running exactly the printed seed fails the same way, with the same step order.
  const replays = seeds(200, 1, { TT_SEED: String(seed) });
  expect(replays).toEqual([seed]);
  const replayed = await failureOf(replays);
  expect(replayed instanceof SeedFailure ? replayed.message : "").toBe(printed);
});

test("explored seeds cover more than one order", async () => {
  const orders = new Set<string>();
  await forEachSeed(seeds(50), async (seed) => {
    orders.add((await racyCounter(seed)).trace.join(","));
  });
  expect(orders.size).toBeGreaterThan(1);
});
