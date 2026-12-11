import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import { ENTITY_IDS, RISK_IDS, statesOf } from "@talktalk/protocol";

import { STATUS } from "../src/status/registry.ts";
import { buildCatalogueEntries, CATALOGUE_PLACEMENTS, CATALOGUE_RISK_IDS } from "../src/status/StateCatalogue.tsx";

const STATUS_JSON_PATH = path.resolve(import.meta.dir, "../../../design/system/status.json");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStatusJsonKeys(): {
  readonly statusKeys: string[];
  readonly riskIds: string[];
  readonly expectedPlacements: Map<string, readonly string[]>;
} {
  const parsed: unknown = JSON.parse(readFileSync(STATUS_JSON_PATH, "utf8"));
  if (!isRecord(parsed)) throw new Error("status.json is not an object");
  const entities = isRecord(parsed["entities"]) ? parsed["entities"] : {};
  const kinds = isRecord(parsed["kinds"]) ? parsed["kinds"] : {};
  const risks = isRecord(parsed["risks"]) ? parsed["risks"] : {};

  const statusKeys: string[] = [];
  const expectedPlacements = new Map<string, readonly string[]>();

  for (const [entityId, entityVal] of Object.entries(entities)) {
    if (entityId.startsWith("$") || !isRecord(entityVal)) continue;
    const states = isRecord(entityVal["states"]) ? entityVal["states"] : {};
    for (const [stateId, stateVal] of Object.entries(states)) {
      if (stateId.startsWith("$") || !isRecord(stateVal)) continue;
      const key = `${entityId}.${stateId}`;
      statusKeys.push(key);
      const label = stateVal["label"];
      const kindName = typeof stateVal["kind"] === "string" ? stateVal["kind"] : "";
      const kindObj = isRecord(kinds[kindName]) ? kinds[kindName] : undefined;
      const glyph = Object.hasOwn(stateVal, "glyph") ? stateVal["glyph"] : kindObj?.["glyph"];
      const placements =
        label === null || label === undefined
          ? []
          : typeof glyph !== "string"
            ? ["label", "row"]
            : [...CATALOGUE_PLACEMENTS];
      expectedPlacements.set(key, placements);
    }
  }

  const riskIds = Object.keys(risks).filter((k) => !k.startsWith("$"));
  return { statusKeys, riskIds, expectedPlacements };
}

describe("INV-SHELL-005 state catalogue coverage", () => {
  test("INV-SHELL-005: catalogue renders every StatusKey in status.json and matches @talktalk/protocol", () => {
    const fromJson = readStatusJsonKeys();
    const entries = buildCatalogueEntries();

    const catalogueKeys: string[] = entries.map((e) => e.key).toSorted();
    const jsonKeys: string[] = [...fromJson.statusKeys].toSorted();
    const protocolKeys: string[] = ENTITY_IDS.flatMap((entity) =>
      statesOf(entity).map((s) => `${entity}.${s}`),
    ).toSorted();
    const generatedKeys: string[] = Object.keys(STATUS).toSorted();

    expect(catalogueKeys).toEqual(jsonKeys);
    expect(catalogueKeys).toEqual(protocolKeys);
    expect(generatedKeys).toEqual(protocolKeys);

    // Every state covers every placement its registry entry allows.
    for (const entry of entries) {
      const actualPlacements: readonly string[] = entry.placements;
      expect(actualPlacements).toEqual(fromJson.expectedPlacements.get(entry.key) ?? []);
    }

    // Risk tiers match both status.json and @talktalk/protocol.
    const catalogueRisks: string[] = [...CATALOGUE_RISK_IDS].toSorted();
    const protocolRisks: string[] = [...RISK_IDS].toSorted();
    expect(catalogueRisks).toEqual([...fromJson.riskIds].toSorted());
    expect(catalogueRisks).toEqual(protocolRisks);
  });
});
