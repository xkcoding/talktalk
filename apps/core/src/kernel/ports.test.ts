import { describe, expect, test } from "bun:test";

import { isIdOf } from "@talktalk/protocol";

import { createFakeTime, fakePorts, seededIdGen, seededRandom } from "./fakes.ts";

describe("fake time", () => {
  test("a timer fires exactly at the advanced time, not before", () => {
    const time = createFakeTime();
    const fired: number[] = [];
    time.scheduler.after(30_000, () => fired.push(time.clock.monotonicMs()));
    time.advance(29_999);
    expect(fired).toEqual([]);
    time.advance(1);
    expect(fired).toEqual([30_000]);
    time.advance(60_000);
    expect(fired).toEqual([30_000]);
  });

  test("timers fire in due order, ties in scheduling order, with the clock at their due time", () => {
    const time = createFakeTime(1_000);
    const seen: string[] = [];
    time.scheduler.after(20, () => seen.push(`b@${time.clock.wallMs()}`));
    time.scheduler.after(10, () => {
      seen.push(`a@${time.clock.wallMs()}`);
      time.scheduler.after(5, () => seen.push(`c@${time.clock.wallMs()}`));
    });
    time.scheduler.after(20, () => seen.push(`d@${time.clock.wallMs()}`));
    time.advance(100);
    expect(seen).toEqual(["a@1010", "c@1015", "b@1020", "d@1020"]);
    expect(time.clock.wallMs()).toBe(1_100);
  });

  test("a cancelled timer never fires; a wall jump fires nothing", () => {
    const time = createFakeTime();
    let fired = 0;
    const cancel = time.scheduler.after(10, () => (fired += 1));
    cancel();
    time.jumpWall(3_600_000);
    time.advance(10);
    expect(fired).toBe(0);
    expect(time.pending()).toBe(0);
  });
});

function idRun(seed: number): unknown[] {
  const ports = fakePorts(seed);
  return [ports.ids.id("cmd"), ports.ids.id("effect"), ports.ids.next(), ports.random.next()];
}

describe("seeded randomness and ids", () => {
  test("the same seed gives identical ids; a different seed does not", () => {
    expect(idRun(7)).toEqual(idRun(7));
    expect(idRun(7)).not.toEqual(idRun(8));
  });

  test("generated ids are protocol ids", () => {
    const ids = seededIdGen(3, { wallMs: () => 1_700_000_000_000 });
    for (const prefix of ["cmd", "effect", "boot"] as const) expect(isIdOf(prefix, ids.id(prefix))).toBe(true);
  });

  test("random values stay in range", () => {
    const random = seededRandom(42);
    const values = Array.from({ length: 1_000 }, () => random.next());
    expect(values.every((value) => value >= 0 && value < 1)).toBe(true);
    expect(random.bytes(10)).toHaveLength(10);
  });
});
