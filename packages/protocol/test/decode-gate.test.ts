// INV-PROTOCOL-005: every inbound frame is decoded against its schema before use; a frame that
// fails decoding yields an error and no value. Invalid frames are generated from the valid fixtures
// (a required field dropped, or replaced by a value of another JSON type) and from junk text.
import { describe, expect, test } from "bun:test";

import * as fc from "fast-check";

import {
  ClientFrame,
  CoreFrame,
  CoreToLaneFrame,
  LaneHostFrame,
  TtFrame,
  decodeCommand,
  decodeTtCall,
  encodeFrame,
  parseFrame,
  type Schema,
} from "../src/index.ts";
import { CLIENT_FRAMES, COMMAND_ARGS, CORE_FRAMES, requiredPaths, without } from "./support/fixtures.ts";
import { CORE_TO_LANE_FRAMES, LANE_HOST_FRAMES, TT_ARGS, TT_FRAMES } from "./support/lane-fixtures.ts";

type Key = string | number;

/** A value of another JSON type than `value` that no field accepting `value`'s type accepts. */
function otherType(value: unknown): unknown {
  if (value === null) return {};
  if (typeof value === "string") return 12345;
  if (typeof value === "number" || typeof value === "boolean") return "x";
  return Array.isArray(value) ? { a: 1 } : "x";
}

function replaced(value: unknown, path: readonly Key[]): unknown {
  const copy: unknown = structuredClone(value);
  let parent: unknown = copy;
  for (const key of path.slice(0, -1)) parent = Reflect.get(Object(parent), key);
  const last = path.at(-1);
  if (last !== undefined) Reflect.set(Object(parent), last, otherType(Reflect.get(Object(parent), last)));
  return copy;
}

const DECODERS: readonly [string, Schema<unknown>, Readonly<Record<string, unknown>>][] = [
  ["owner client -> core", ClientFrame, CLIENT_FRAMES],
  ["owner core -> client", CoreFrame, CORE_FRAMES],
  ["lane host -> core", LaneHostFrame, LANE_HOST_FRAMES],
  ["core -> lane host", CoreToLaneFrame, CORE_TO_LANE_FRAMES],
  ["tt", TtFrame, TT_FRAMES],
];

const mutation = (fixtures: Readonly<Record<string, unknown>>, schema: Schema<unknown>) =>
  fc
    .tuple(fc.constantFrom(...Object.values(fixtures)), fc.nat(), fc.boolean())
    .filter(([fixture]) => requiredPaths(schema.node, fixture).length > 0)
    .map(([fixture, index, drop]) => {
      const paths = requiredPaths(schema.node, fixture);
      const path = paths[index % paths.length] ?? [];
      return drop ? without(fixture, path) : replaced(fixture, path);
    });

describe("INV-PROTOCOL-005 no frame is applied without decoding", () => {
  test.each(DECODERS)("%s: generated invalid frames give an error and no value", (_name, schema, fixtures) => {
    fc.assert(
      fc.property(mutation(fixtures, schema), (frame) => {
        const parsed = parseFrame(schema, encodeFrame(frame).trimEnd());
        expect(parsed.ok).toBe(false);
        expect("frame" in parsed).toBe(false);
        expect(schema.decode(frame).ok).toBe(false);
      }),
      { seed: 5, numRuns: 400 },
    );
  });

  test.each(DECODERS)("%s: junk lines give an error and no value", (_name, schema) => {
    fc.assert(
      fc.property(fc.string({ unit: "binary", maxLength: 200 }), (line) => {
        const parsed = parseFrame(schema, line);
        expect(parsed.ok).toBe(false);
        expect("frame" in parsed).toBe(false);
      }),
      { seed: 6, numRuns: 300 },
    );
  });

  test("command and tt-op argument decoders reject generated invalid arguments", () => {
    const commandCases = Object.entries(COMMAND_ARGS).map(([name, args]) => ({ name, args, tt: false }));
    const ttCases = Object.entries(TT_ARGS).map(([name, args]) => ({ name, args, tt: true }));
    fc.assert(
      fc.property(fc.constantFrom(...commandCases, ...ttCases), fc.jsonValue(), ({ name, args, tt }, junk) => {
        const replacedAll = {
          ...args,
          ...Object.fromEntries(Object.keys(args).map((key) => [key, otherType(Reflect.get(args, key))])),
        };
        for (const input of [
          replacedAll,
          typeof junk === "object" && junk !== null && !Array.isArray(junk) ? junk : 7,
        ]) {
          const result = tt ? decodeTtCall(name, input) : decodeCommand(name, input);
          expect(result.ok).toBe(false);
          expect("command" in result || "call" in result).toBe(false);
        }
      }),
      { seed: 8, numRuns: 300 },
    );
  });
});
