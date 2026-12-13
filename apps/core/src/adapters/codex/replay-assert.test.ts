import { expect } from "bun:test";

/** Fixtures are runtime JSON. Keep their comparison untyped without weakening production types. */
export function assertFixture(actual: unknown, expected: unknown): void {
  expect(expected).toBeDefined();
  expect(actual).toEqual(expected);
}
