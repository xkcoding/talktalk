import { describe, expect, test } from "bun:test";

import { redactSecrets, s, secretPaths, secretValues, walk, type Infer } from "../src/index.ts";

const ID = "task_01JF3Q5Z8X9T2W4V6R7S8M0N1P";
const Item = s.object({ name: s.string({ max: 4 }), count: s.optional(s.int({ min: 0, max: 9 })) });
const Shape = s.union("type", [
  s.object({ type: s.literal("a"), item: Item, tags: s.array(s.enum(["x", "y"]), { max: 2 }) }),
  s.object({ type: s.literal("b"), id: s.id("task"), at: s.timestamp(), note: s.nullable(s.string({ max: 3 })) }),
]);

test("decode success keeps known fields and drops unknown ones", () => {
  const value: Infer<typeof Shape> = { type: "a", item: { name: "ab" }, tags: ["x"] };
  expect(Shape.decode({ ...value, extra: 1, item: { name: "ab", other: true } })).toEqual({ ok: true, value });
  expect(Shape.decode({ type: "b", id: ID, at: "2026-12-10T09:04:00.000Z", note: null })).toEqual({
    ok: true,
    value: { type: "b", id: ID, at: "2026-12-10T09:04:00.000Z", note: null },
  });
});

describe("each failure path names the offending field", () => {
  test.each([
    ["not an object", 7, ""],
    ["unknown variant", { type: "c" }, "type"],
    ["missing required", { type: "a", tags: [] }, "item"],
    ["nested missing", { type: "a", item: {}, tags: [] }, "item.name"],
    ["wrong type", { type: "a", item: { name: 1 }, tags: [] }, "item.name"],
    ["string too long", { type: "a", item: { name: "abcde" }, tags: [] }, "item.name"],
    ["int out of range", { type: "a", item: { name: "a", count: 10 }, tags: [] }, "item.count"],
    ["non-integer", { type: "a", item: { name: "a", count: 1.5 }, tags: [] }, "item.count"],
    ["enum", { type: "a", item: { name: "a" }, tags: ["z"] }, "tags[0]"],
    ["array too long", { type: "a", item: { name: "a" }, tags: ["x", "y", "x"] }, "tags"],
    ["not an array", { type: "a", item: { name: "a" }, tags: "x" }, "tags"],
    [
      "wrong id prefix",
      { type: "b", id: "lane_01JF3Q5Z8X9T2W4V6R7S8M0N1P", at: "2026-12-10T09:04:00.000Z", note: null },
      "id",
    ],
    ["bad timestamp", { type: "b", id: ID, at: "2026-12-10T09:04:00Z", note: null }, "at"],
    ["impossible date", { type: "b", id: ID, at: "2026-02-30T09:04:00.000Z", note: null }, "at"],
    ["nullable wrong type", { type: "b", id: ID, at: "2026-12-10T09:04:00.000Z", note: 3 }, "note"],
  ] as const)("%s", (_name, input, path) => {
    const result = Shape.decode(input);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.path).toBe(path);
  });
});

test.each([
  [Number.MAX_SAFE_INTEGER, true],
  [Number.MAX_SAFE_INTEGER + 2, false],
  [-Number.MAX_SAFE_INTEGER, true],
  [Number.NaN, false],
  [Infinity, false],
])("safe integers only: %p", (input, ok) => {
  expect(s.int().decode(input).ok).toBe(ok);
});

test.each([
  ["", { min: 1, max: 3 }, false],
  ["abc", { min: 1, max: 3 }, true],
  ["abcd", { min: 1, max: 3 }, false],
  ["ab1", { max: 3, pattern: /^[a-z]+$/ }, false],
] as const)("string limits: %p", (input, options, ok) => {
  expect(s.string(options).decode(input).ok).toBe(ok);
});

test("literal, boolean, unknown", () => {
  expect(s.literal(true).decode(false).ok).toBe(false);
  expect(s.boolean().decode("true").ok).toBe(false);
  expect(s.unknown().decode({ any: [1] })).toEqual({ ok: true, value: { any: [1] } });
});

test("oneOf requires exactly one match", () => {
  const Answer = s.oneOf([s.object({ optionId: s.string({ max: 8 }) }), s.object({ text: s.string({ max: 8 }) })]);
  expect(Answer.decode({ text: "hi" })).toEqual({ ok: true, value: { text: "hi" } });
  expect(Answer.decode({ text: "hi", optionId: "a" }).ok).toBe(false);
  expect(Answer.decode({}).ok).toBe(false);
});

test("refinements fail with a reason and an optional slug", () => {
  const Even = s.refine(s.int(), (n) => (n % 2 === 0 ? undefined : { reason: "odd", slug: "not_even" }));
  expect(Even.decode(3)).toEqual({ ok: false, path: "", reason: "odd", slug: "not_even" });
  expect(Even.decode(4)).toEqual({ ok: true, value: 4 });
});

test("forbidden fields fail instead of being dropped", () => {
  const Patch = s.object({ a: s.optional(s.int()) }, { forbid: ["b"] });
  expect(Patch.decode({ a: 1, c: 2 })).toEqual({ ok: true, value: { a: 1 } });
  expect(Patch.decode({ b: 1 })).toMatchObject({ ok: false, path: "b" });
});

test("union variants need a distinct string literal tag", () => {
  expect(() => s.union("type", [s.object({ type: s.string({ max: 1 }) })])).toThrow(TypeError);
});

test("walker visits fields, variants and arrays; secrets are found and redacted", () => {
  const Frame = s.union("type", [
    s.object({ type: s.literal("set"), args: s.object({ value: s.secret({ max: 99 }), keep: s.string({ max: 9 }) }) }),
    s.object({ type: s.literal("list"), items: s.array(s.object({ token: s.secret({ max: 9 }) }), { max: 3 }) }),
  ]);
  const paths: string[] = [];
  walk(Frame.node, (_node, path) => paths.push(path));
  expect(paths).toContain("list.items[].token");
  expect(secretPaths(Frame.node)).toEqual(["set.args.value", "list.items[].token"]);
  const frame = { type: "set", args: { value: "hunter2", keep: "k" } };
  expect(redactSecrets(Frame.node, frame)).toEqual({ type: "set", args: { value: "[redacted]", keep: "k" } });
  expect(secretValues(Frame.node, { type: "list", items: [{ token: "t1" }, { token: "t2" }] })).toEqual(["t1", "t2"]);
  expect(frame.args.value).toBe("hunter2");
});
