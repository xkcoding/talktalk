// INV-PROTOCOL-006: secret-typed fields exist only in credential.set.args.value, hello.token and
// lane.hello.laneToken; no core -> client frame, result, row, error, tt frame or logged frame
// carries a secret value.
import { describe, expect, test } from "bun:test";

import * as fc from "fast-check";

import {
  COMMANDS,
  COMMAND_NAMES,
  ClientFrame,
  CoreFrame,
  CoreToLaneFrame,
  ErrorSchema,
  LaneHostFrame,
  Row,
  SendPreconditions,
  TT_OPS,
  TtFrame,
  encodeFrame,
  errorFrom,
  isPlainObject,
  logFrame,
  secretPaths,
  ttOpAllowed,
  type Node,
} from "../src/index.ts";
import { CLIENT_FRAMES, CORE_FRAMES, ROWS, id } from "./support/fixtures.ts";
import { LANE_HOST_FRAMES } from "./support/lane-fixtures.ts";

const MARKER = "SECRET-MARKER-7f3a";

/** Every schema of the protocol with the path prefix its fields are reported under. */
const SCHEMA_SET: readonly [string, Node][] = [
  ["", ClientFrame.node],
  ["", CoreFrame.node],
  ["", LaneHostFrame.node],
  ["", CoreToLaneFrame.node],
  ["", TtFrame.node],
  ["row", Row.node],
  ["error", ErrorSchema.node],
  ["preconditions", SendPreconditions.node],
  ...COMMAND_NAMES.flatMap((name): [string, Node][] => [
    [`${name}.args`, COMMANDS[name].args.node],
    [`${name}.value`, COMMANDS[name].value.node],
  ]),
  ...Object.keys(TT_OPS).flatMap((op): [string, Node][] =>
    ttOpAllowed(op)
      ? [
          [`tt.${op}.args`, TT_OPS[op].args.node],
          [`tt.${op}.value`, TT_OPS[op].value.node],
        ]
      : [],
  ),
];

describe("INV-PROTOCOL-006 secret fields only where allowlisted", () => {
  test("the secret path set is exactly the allowlist", () => {
    const paths = SCHEMA_SET.flatMap(([prefix, node]) => secretPaths(node, prefix));
    expect(new Set(paths)).toEqual(new Set(["credential.set.args.value", "hello.token", "lane.hello.laneToken"]));
  });

  test("core -> client, row, result, error and tt schemas carry no secret field", () => {
    const outbound: Node[] = [CoreFrame.node, Row.node, ErrorSchema.node, TtFrame.node, CoreToLaneFrame.node];
    for (const name of COMMAND_NAMES) outbound.push(COMMANDS[name].value.node);
    expect(outbound.flatMap((node) => secretPaths(node))).toEqual([]);
  });

  test("logFrame replaces every secret value with [redacted]", () => {
    const credentialSet = {
      ...CLIENT_FRAMES.command,
      name: "credential.set",
      args: { service: "npm", account: "me", kind: "token", value: MARKER },
    };
    const laneHello = { ...LANE_HOST_FRAMES["lane.hello"], laneToken: MARKER };
    const ownerHello = { ...CLIENT_FRAMES.hello, token: MARKER };
    const logged = [
      logFrame(ClientFrame, credentialSet),
      logFrame(ClientFrame, ownerHello),
      logFrame(LaneHostFrame, laneHello),
    ];
    for (const text of logged) {
      expect(text).toContain("[redacted]");
      expect(text).not.toContain(MARKER);
    }
    expect(credentialSet.args.value).toBe(MARKER);
    expect(JSON.parse(logFrame(ClientFrame, CLIENT_FRAMES.hello))).toMatchObject({ token: null });
  });

  test("generated core -> client frames seeded with a secret marker never contain it", () => {
    /** Inject the marker as an undeclared field at a random object depth. */
    const seed = (value: unknown, depth: number, key: string): unknown => {
      if (!isPlainObject(value)) return value;
      const entries = Object.entries(value);
      const nested = entries.find(([, child]) => isPlainObject(child));
      if (depth > 0 && nested !== undefined) return { ...value, [nested[0]]: seed(nested[1], depth - 1, key) };
      return { ...value, [key]: MARKER };
    };
    const frames = [...Object.values(CORE_FRAMES), { ...CORE_FRAMES.changed, row: ROWS.credential }];
    fc.assert(
      fc.property(
        fc.constantFrom(...frames),
        fc.nat({ max: 3 }),
        fc.string({ minLength: 1, maxLength: 8 }),
        (frame, depth, key) => {
          const decoded = CoreFrame.decode(seed(frame, depth, `x_${key}`));
          if (decoded.ok) expect(encodeFrame(decoded.value)).not.toContain(MARKER);
        },
      ),
      { seed: 11, numRuns: 400 },
    );
  });

  test("an error built from a failure that echoes a secret carries none", () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (before, after) => {
        const error = errorFrom("internal", `${before}${MARKER}${after}`, {
          details: { echo: [MARKER], nested: { text: `x${MARKER}` } },
          secrets: [MARKER],
        });
        const frame = { type: "error", error, fatal: false };
        expect(CoreFrame.decode(frame).ok).toBe(true);
        expect(encodeFrame(frame)).not.toContain(MARKER);
      }),
      { seed: 12, numRuns: 200 },
    );
  });

  test("credential.set's result carries the ref only", () => {
    const value = COMMANDS["credential.set"].value.decode({ credentialId: id("cred"), value: MARKER });
    expect(value).toEqual({ ok: true, value: { credentialId: id("cred") } });
  });
});
