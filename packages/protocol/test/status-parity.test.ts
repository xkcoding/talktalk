import { describe, expect, test } from "bun:test";
import path from "node:path";

import { checkStatusParity, formatParityProblem } from "../src/index.ts";

const STATUS_JSON = path.resolve(import.meta.dir, "../../../design/system/status.json");

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/** The object at `keys` below `root`; throws if the fixture does not have it. */
function at(root: unknown, ...keys: string[]): Json {
  let current = root;
  for (const key of keys) current = isJson(current) ? current[key] : undefined;
  if (!isJson(current)) throw new Error(`fixture: no object at ${keys.join(".")}`);
  return current;
}

const load = async (): Promise<unknown> => Bun.file(STATUS_JSON).json();
const lines = (registry: unknown) => checkStatusParity(registry).map(formatParityProblem);
const state = (root: unknown, entity: string, name: string) => at(root, "entities", entity, "states", name);

test("INV-PROTOCOL-001 status.json and protocol key sets are equal", async () => {
  expect(lines(await load())).toEqual([]);
});

const MUTATIONS: readonly [string, (r: unknown) => void, string][] = [
  [
    "extra entity",
    (r) => {
      at(r, "entities")["widget"] = { owner: "core", states: {} };
    },
    "widget missing in protocol",
  ],
  [
    "missing entity",
    (r) => {
      delete at(r, "entities")["source"];
    },
    "source missing in status.json",
  ],
  [
    "owner",
    (r) => {
      at(r, "entities", "task")["owner"] = "shell";
    },
    "task owner core missing in status.json",
  ],
  [
    "extra state",
    (r) => {
      at(r, "entities", "task", "states")["paused"] = { to: [], notify: false };
    },
    "task.paused missing in protocol",
  ],
  [
    "missing state",
    (r) => {
      delete at(r, "entities", "step", "states")["fixed"];
    },
    "step.fixed missing in status.json",
  ],
  [
    "missing transition",
    (r) => {
      state(r, "task", "verifying")["to"] = ["awaiting_review", "done", "failed", "outcome_unknown", "cancelled"];
    },
    "task.verifying->running missing in status.json",
  ],
  [
    "extra reason",
    (r) => {
      state(r, "approval", "superseded")["reasons"] = ["newer", "task_ended", "cleared", "timeout"];
    },
    "approval.superseded.timeout missing in protocol",
  ],
  [
    "notify",
    (r) => {
      state(r, "task", "done")["notify"] = false;
    },
    "task.done notify missing in status.json",
  ],
  [
    "notifyWhen",
    (r) => {
      delete state(r, "task", "awaiting_merge")["notifyWhen"];
    },
    "task.awaiting_merge notifyWhen missing in status.json",
  ],
  [
    "notifyWhen on an always state",
    (r) => {
      state(r, "task", "done")["notifyWhen"] = "sometimes";
    },
    "task.done notifyWhen missing in protocol",
  ],
  [
    "missing risk",
    (r) => {
      delete at(r, "risks")["trust_config"];
    },
    "risk.trust_config missing in status.json",
  ],
  [
    "tier",
    (r) => {
      at(r, "risks", "external")["tier"] = 3;
    },
    "risk.external tier 2 missing in status.json",
  ],
];

describe("one problem per mutated key", () => {
  test.each(MUTATIONS)("%s", async (_name, mutate, expected) => {
    const registry = await load();
    mutate(registry);
    expect(lines(registry)).toContain(`parity: ${expected}`);
  });
});

test("visual-only changes pass", async () => {
  const registry = await load();
  Object.assign(state(registry, "task", "finalizing"), {
    label: "合并中",
    glyph: "git-merge",
    kind: "queued",
    where: ["W"],
    showAfterMs: 500,
  });
  Object.assign(state(registry, "approval", "sending"), { after: { ms: 1, label: "等待" } });
  expect(lines(registry)).toEqual([]);
});

test("a non-object registry lacks every protocol key", () => {
  expect(lines(null)).toContain("parity: task missing in status.json");
});
