// The schema DSL (design.md D4): descriptors with an inferred TypeScript type, a decoder that is
// the only way a frame enters core or shell code, and a walkable node tree so tests can enumerate
// fields, generate invalid fixtures and find every secret-typed field (D11). No dependencies.
// Unknown object fields are dropped on decode (minor-version compatibility).
import { isIdOf, type Id, type IdPrefix } from "./ids.ts";
import { isTimestamp, type Timestamp } from "./time.ts";

/** A refinement's verdict: undefined = valid; a string or `{reason, slug}` = invalid. */
export type Problem = undefined | string | { readonly reason: string; readonly slug: string };

export type Node =
  | { readonly kind: "string"; readonly min: number; readonly max: number; readonly pattern?: RegExp }
  | { readonly kind: "secret"; readonly max: number }
  | { readonly kind: "int"; readonly min: number; readonly max: number }
  | { readonly kind: "boolean" }
  | { readonly kind: "literal"; readonly value: string | number | boolean | null }
  | { readonly kind: "enum"; readonly values: readonly string[] }
  | { readonly kind: "id"; readonly prefix: IdPrefix }
  | { readonly kind: "timestamp" }
  | { readonly kind: "unknown" }
  | { readonly kind: "array"; readonly item: Node; readonly min: number; readonly max: number }
  | { readonly kind: "object"; readonly fields: Readonly<Record<string, Node>>; readonly forbid: readonly string[] }
  | { readonly kind: "optional"; readonly inner: Node }
  | { readonly kind: "nullable"; readonly inner: Node }
  | { readonly kind: "tagged"; readonly tag: string; readonly variants: Readonly<Record<string, Node>> }
  | { readonly kind: "oneOf"; readonly variants: readonly Node[] }
  | { readonly kind: "refine"; readonly inner: Node; readonly check: (value: unknown) => Problem }
  /**
   * Decodes as `inner`; for redaction, `select` picks the real schema of the value from its parent
   * object (a command frame's `args` by its `name`), which is decoded later by that schema.
   */
  | { readonly kind: "dynamic"; readonly inner: Node; readonly select: (parent: Json) => Node | undefined };

export interface DecodeFailure {
  readonly ok: false;
  /** Dotted path of the offending value (`args.taskId`, `topics[0]`); "" is the root. */
  readonly path: string;
  readonly reason: string;
  /** Registered detail slug when a refinement names one (e.g. `kind_not_available`). */
  readonly slug?: string;
}
export type Decoded<T> = { readonly ok: true; readonly value: T } | DecodeFailure;

export interface Schema<T> {
  readonly node: Node;
  decode(input: unknown): Decoded<T>;
}
export interface OptionalSchema<T> extends Schema<T | undefined> {
  readonly optional: true;
}
export type Infer<S> = S extends Schema<infer T> ? T : never;

type Shape = Readonly<Record<string, Schema<unknown>>>;
type OptionalKeys<S extends Shape> = { [K in keyof S]: S[K] extends OptionalSchema<unknown> ? K : never }[keyof S];
type Simplify<T> = { [K in keyof T]: T[K] } & {};
export type ObjectOf<S extends Shape> = Simplify<
  { readonly [K in Exclude<keyof S, OptionalKeys<S>>]: Infer<S[K]> } & {
    readonly [K in OptionalKeys<S>]?: Exclude<Infer<S[K]>, undefined>;
  }
>;

export type Json = Readonly<Record<string, unknown>>;
export const isPlainObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The one place where a decoded value meets its static type: `decodeNode` built `value` from the
 * node that the `s.*` constructors built together with `T`, so the value has type `T` by construction.
 */
function built<T>(_value: unknown, _witness: Schema<T>): _value is T {
  return true;
}

const fail = (path: string, reason: string, slug?: string): DecodeFailure =>
  slug === undefined ? { ok: false, path, reason } : { ok: false, path, reason, slug };
const join = (path: string, key: string) => (path === "" ? key : `${path}.${key}`);

function decodeObject(node: Extract<Node, { kind: "object" }>, input: unknown, path: string): Decoded<unknown> {
  if (!isPlainObject(input)) return fail(path, "expected an object");
  for (const key of node.forbid) if (Object.hasOwn(input, key)) return fail(join(path, key), "field not allowed");
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(node.fields)) {
    const value = Object.hasOwn(input, key) ? input[key] : undefined;
    if (value === undefined) {
      if (child.kind === "optional") continue;
      return fail(join(path, key), "required");
    }
    const result = decodeNode(child, value, join(path, key));
    if (!result.ok) return result;
    out[key] = result.value;
  }
  return { ok: true, value: out };
}

const ok = (value: unknown): Decoded<unknown> => ({ ok: true, value });

export function decodeNode(node: Node, input: unknown, path = ""): Decoded<unknown> {
  switch (node.kind) {
    case "string":
    case "secret": {
      if (typeof input !== "string") return fail(path, "expected a string");
      const min = node.kind === "string" ? node.min : 0;
      if (input.length < min || input.length > node.max) return fail(path, `length must be ${min}..${node.max}`);
      if (node.kind === "string" && node.pattern !== undefined && !node.pattern.test(input)) {
        return fail(path, `does not match ${node.pattern.source}`);
      }
      return ok(input);
    }
    case "int":
      if (typeof input !== "number" || !Number.isSafeInteger(input)) return fail(path, "expected a safe integer");
      return input < node.min || input > node.max ? fail(path, `must be ${node.min}..${node.max}`) : ok(input);
    case "boolean":
      return typeof input === "boolean" ? ok(input) : fail(path, "expected a boolean");
    case "literal":
      return input === node.value ? ok(input) : fail(path, `expected ${JSON.stringify(node.value)}`);
    case "enum":
      return typeof input === "string" && node.values.includes(input)
        ? ok(input)
        : fail(path, `expected one of ${node.values.join(", ")}`);
    case "id":
      return isIdOf(node.prefix, input) ? ok(input) : fail(path, `expected a ${node.prefix}_<ULID> id`);
    case "timestamp":
      return isTimestamp(input) ? ok(input) : fail(path, "expected an RFC 3339 UTC timestamp with milliseconds");
    case "unknown":
      return ok(input);
    case "array": {
      if (!Array.isArray(input)) return fail(path, "expected an array");
      if (input.length < node.min || input.length > node.max)
        return fail(path, `length must be ${node.min}..${node.max}`);
      const out: unknown[] = [];
      for (const [index, item] of input.entries()) {
        const result = decodeNode(node.item, item, `${path}[${index}]`);
        if (!result.ok) return result;
        out.push(result.value);
      }
      return ok(out);
    }
    case "object":
      return decodeObject(node, input, path);
    case "optional":
    case "dynamic":
      return decodeNode(node.inner, input, path);
    case "nullable":
      return input === null ? ok(null) : decodeNode(node.inner, input, path);
    case "tagged": {
      if (!isPlainObject(input)) return fail(path, "expected an object");
      const tag = input[node.tag];
      if (typeof tag !== "string" || !Object.hasOwn(node.variants, tag))
        return fail(join(path, node.tag), "unknown variant");
      const variant = node.variants[tag];
      return variant === undefined ? fail(join(path, node.tag), "unknown variant") : decodeNode(variant, input, path);
    }
    case "oneOf": {
      const matches = node.variants.map((variant) => decodeNode(variant, input, path)).filter((result) => result.ok);
      if (matches.length === 1 && matches[0] !== undefined) return matches[0];
      return fail(path, matches.length === 0 ? "matches none of the allowed shapes" : "matches more than one shape");
    }
    case "refine": {
      const result = decodeNode(node.inner, input, path);
      if (!result.ok) return result;
      const problem = node.check(result.value);
      if (problem === undefined) return result;
      return typeof problem === "string" ? fail(path, problem) : fail(path, problem.reason, problem.slug);
    }
    default:
      return fail(path, "unsupported schema node");
  }
}

function make<T>(node: Node): Schema<T> {
  const schema: Schema<T> = {
    node,
    decode(input: unknown): Decoded<T> {
      const result = decodeNode(node, input, "");
      if (!result.ok) return result;
      const value = result.value;
      return built(value, schema) ? { ok: true, value } : fail("", "unreachable");
    },
  };
  return schema;
}

/** The object node under refinements, or undefined. */
function objectNode(node: Node): Extract<Node, { kind: "object" }> | undefined {
  if (node.kind === "object") return node;
  return node.kind === "refine" ? objectNode(node.inner) : undefined;
}

function taggedVariants(tag: string, variants: readonly Schema<unknown>[]): Record<string, Node> {
  const byTag: Record<string, Node> = {};
  for (const variant of variants) {
    const field = objectNode(variant.node)?.fields[tag];
    if (field?.kind !== "literal" || typeof field.value !== "string" || Object.hasOwn(byTag, field.value)) {
      throw new TypeError(`union variant without a unique string literal "${tag}"`);
    }
    byTag[field.value] = variant.node;
  }
  return byTag;
}

export const s = {
  string: (options: { readonly max: number; readonly min?: number; readonly pattern?: RegExp }): Schema<string> =>
    make(
      options.pattern === undefined
        ? { kind: "string", min: options.min ?? 0, max: options.max }
        : { kind: "string", min: options.min ?? 0, max: options.max, pattern: options.pattern },
    ),
  /** A string whose value is a secret (D11): redacted in logs and errors; allowlisted fields only. */
  secret: (options: { readonly max: number }): Schema<string> => make({ kind: "secret", max: options.max }),
  /** Safe integers only. */
  int: (options: { readonly min?: number; readonly max?: number } = {}): Schema<number> =>
    make({
      kind: "int",
      min: options.min ?? Number.MIN_SAFE_INTEGER,
      max: options.max ?? Number.MAX_SAFE_INTEGER,
    }),
  boolean: (): Schema<boolean> => make({ kind: "boolean" }),
  literal: <const V extends string | number | boolean | null>(value: V): Schema<V> => make({ kind: "literal", value }),
  enum: <const V extends readonly string[]>(values: V): Schema<V[number]> => make({ kind: "enum", values }),
  id: <P extends IdPrefix>(prefix: P): Schema<Id<P>> => make({ kind: "id", prefix }),
  timestamp: (): Schema<Timestamp> => make({ kind: "timestamp" }),
  /** Any JSON value, passed through (decoded later by a schema chosen at run time). */
  unknown: (): Schema<unknown> => make({ kind: "unknown" }),
  array: <T>(item: Schema<T>, options: { readonly max: number; readonly min?: number }): Schema<readonly T[]> =>
    make({ kind: "array", item: item.node, min: options.min ?? 0, max: options.max }),
  /** `forbid`: fields whose presence fails decoding (instead of being dropped as unknown). */
  object: <S extends Shape>(shape: S, options: { readonly forbid?: readonly string[] } = {}): Schema<ObjectOf<S>> =>
    make({
      kind: "object",
      fields: Object.fromEntries(Object.entries(shape).map(([key, schema]) => [key, schema.node])),
      forbid: options.forbid ?? [],
    }),
  optional: <T>(inner: Schema<T>): OptionalSchema<T> => ({
    ...make<T | undefined>({ kind: "optional", inner: inner.node }),
    optional: true,
  }),
  nullable: <T>(inner: Schema<T>): Schema<T | null> => make({ kind: "nullable", inner: inner.node }),
  /** Discriminated union: every variant is an object with a distinct string literal at `tag`. */
  union: <const V extends readonly Schema<unknown>[]>(tag: string, variants: V): Schema<Infer<V[number]>> =>
    make({ kind: "tagged", tag, variants: taggedVariants(tag, variants) }),
  /** Exactly one variant must decode (ambiguous input is rejected). */
  oneOf: <const V extends readonly Schema<unknown>[]>(variants: V): Schema<Infer<V[number]>> =>
    make({ kind: "oneOf", variants: variants.map((variant) => variant.node) }),
  refine: <T>(inner: Schema<T>, check: (value: T) => Problem): Schema<T> =>
    make({ kind: "refine", inner: inner.node, check: (value) => (built(value, inner) ? check(value) : "unreachable") }),
  /** Narrow a decoded value with a type guard (e.g. a string that parses as a request key). */
  guard: <T>(inner: Schema<unknown>, isT: (value: unknown) => value is T, reason: string): Schema<T> =>
    make({ kind: "refine", inner: inner.node, check: (value) => (isT(value) ? undefined : reason) }),
  dynamic: <T>(inner: Schema<T>, select: (parent: Json) => Node | undefined): Schema<T> =>
    make({ kind: "dynamic", inner: inner.node, select }),
};

// ─── Walking ────────────────────────────────────────────────────────────────

/** Visit every node with its path; tagged variants add their tag value, arrays add `[]`. */
export function walk(node: Node, visit: (node: Node, path: string) => void, path = ""): void {
  visit(node, path);
  switch (node.kind) {
    case "array":
      walk(node.item, visit, `${path}[]`);
      break;
    case "object":
      for (const [key, child] of Object.entries(node.fields)) walk(child, visit, join(path, key));
      break;
    case "tagged":
      for (const [tag, variant] of Object.entries(node.variants)) walk(variant, visit, join(path, tag));
      break;
    case "oneOf":
      for (const variant of node.variants) walk(variant, visit, path);
      break;
    case "optional":
    case "nullable":
    case "refine":
    case "dynamic":
      walk(node.inner, visit, path);
      break;
    default:
      break;
  }
}

/** Paths of every secret-typed field under `node`. */
export function secretPaths(node: Node, prefix = ""): string[] {
  const paths: string[] = [];
  walk(
    node,
    (child, path) => {
      if (child.kind === "secret") paths.push(path);
    },
    prefix,
  );
  return paths;
}

const REDACTED = "[redacted]";

/** Apply `onSecret` to every secret-typed value in `value` (which need not be valid). */
function mapSecrets(node: Node, value: unknown, onSecret: (secret: string) => unknown): unknown {
  switch (node.kind) {
    case "secret":
      return typeof value === "string" ? onSecret(value) : value;
    case "array":
      return Array.isArray(value) ? value.map((item) => mapSecrets(node.item, item, onSecret)) : value;
    case "object": {
      if (!isPlainObject(value)) return value;
      const out: Record<string, unknown> = { ...value };
      for (const [key, child] of Object.entries(node.fields)) {
        if (!Object.hasOwn(value, key)) continue;
        const actual = child.kind === "dynamic" ? (child.select(value) ?? child.inner) : child;
        out[key] = mapSecrets(actual, value[key], onSecret);
      }
      return out;
    }
    case "tagged": {
      const tag = isPlainObject(value) ? value[node.tag] : undefined;
      const variant = typeof tag === "string" && Object.hasOwn(node.variants, tag) ? node.variants[tag] : undefined;
      return variant === undefined ? value : mapSecrets(variant, value, onSecret);
    }
    case "oneOf":
      return node.variants.reduce((current, variant) => mapSecrets(variant, current, onSecret), value);
    case "optional":
    case "nullable":
    case "refine":
    case "dynamic":
      return mapSecrets(node.inner, value, onSecret);
    default:
      return value;
  }
}

/** A copy of `value` with every secret-typed value replaced by `[redacted]`. */
export function redactSecrets(node: Node, value: unknown): unknown {
  return mapSecrets(node, value, () => REDACTED);
}

/** The secret-typed values present in `value` (for redacting free text built from it). */
export function secretValues(node: Node, value: unknown): string[] {
  const found: string[] = [];
  mapSecrets(node, value, (secret) => {
    found.push(secret);
    return secret;
  });
  return found;
}
