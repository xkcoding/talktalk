// Helpers to patch builtin modules for the isolation guards.
import { mock } from "bun:test";

export type AnyFunction = (this: unknown, ...args: unknown[]) => unknown;

const isFunction = (value: unknown): value is AnyFunction => typeof value === "function";
export const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

/** Reads `value[key]` for any object, else undefined. */
export const field = (value: unknown, key: string): unknown => (isObject(value) ? Reflect.get(value, key) : undefined);

/**
 * Re-exports a (patched) builtin module object so that ESM named imports see the patched
 * functions too. Patching the module object alone only reaches `fs.x(...)` and require();
 * Bun snapshots named ESM bindings of builtins.
 */
export function replaceBuiltin(specifiers: readonly string[], moduleObject: object): void {
  for (const specifier of specifiers) {
    void mock.module(specifier, () => ({ ...moduleObject, default: moduleObject }));
  }
}

/** Replaces `target[name]` with `wrap(original)` if it is a function. */
export function patchFunction(target: object, name: string, wrap: (original: AnyFunction) => AnyFunction): void {
  const original: unknown = Reflect.get(target, name);
  if (!isFunction(original)) return;
  const replacement = wrap(original);
  const descriptor = Object.getOwnPropertyDescriptor(target, name);
  if (descriptor === undefined || descriptor.writable === true) {
    Reflect.set(target, name, replacement);
    return;
  }
  // Some builtins expose functions through lazy getters (e.g. os.tmpdir): redefine those.
  Object.defineProperty(target, name, { value: replacement, writable: true, enumerable: true, configurable: true });
}
