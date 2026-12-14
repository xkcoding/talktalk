import { expect, test } from "bun:test";

import { CoreRegistry, RegistryError } from "./registry.ts";

const type = "x.send";
const run = async () => ({ kind: "completed" }) as const;
function declared(name = type) {
  const registry = new CoreRegistry();
  registry.registerEffect({ type: name, class: "once", deadlineMs: 1 });
  return registry;
}

test("generic and owner-driven verification.final have exactly one driver each", () => {
  const registry = declared("verification.final");
  registry.registerDedicated("verification.final");
  registry.registerExecutor(type, run);
  registry.registerEffect({ type, class: "once", deadlineMs: 1 });
  registry.check();
  expect(registry.executor(type)).toBe(run);
  expect(registry.executor("verification.final")).toBeUndefined();
  registry.registerUnknownFallback(() => {});
});

test("executor errors name the offending type", () => {
  const registry = declared();
  expect(() => registry.check()).toThrow(new RegistryError("missing_executor", type));
  const both = declared();
  both.registerDedicated(type);
  both.registerExecutor(type, run);
  expect(() => both.check()).toThrow(new RegistryError("duplicate_executor", type));
  for (const dedicated of [true, false]) {
    const other = new CoreRegistry();
    const add = () => (dedicated ? other.registerDedicated(type) : other.registerExecutor(type, run));
    add();
    expect(add).toThrow(new RegistryError("duplicate_executor", type));
    expect(() => other.check()).toThrow(new RegistryError("undeclared_effect", type));
  }
});

test("check seals effect, executor, dedicated and recovery registrations", () => {
  const registry = new CoreRegistry();
  registry.check();
  for (const late of [
    () => registry.registerEffect({ type, class: "once", deadlineMs: 1 }),
    () => registry.registerExecutor(type, run),
    () => registry.registerDedicated(type),
    () => registry.registerRecoveryHook(type, 0, () => {}),
  ])
    expect(late).toThrow(new RegistryError("invalid_phase", type));
});
