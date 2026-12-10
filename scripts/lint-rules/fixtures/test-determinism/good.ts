import { expect, test } from "bun:test";

const fakeClock = { now: () => 1_000 };

test("uses the injected clock", () => {
  expect(fakeClock.now()).toBe(1_000);
  expect(new Date(fakeClock.now()).getTime()).toBe(1_000);
  for (const value of [1, 2]) expect(value).toBeGreaterThan(0);
});

// quarantine: #12 waits for the fake ACP agent fixture
test.skip("quarantined with a note", () => {});
