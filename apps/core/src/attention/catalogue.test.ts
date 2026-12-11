import { expect, test } from "bun:test";

import { attentionStates } from "./catalogue.ts";
import { printCatalogue } from "./print-catalogue.ts";

test("wording catalogue prints every notifying state once for owner review", () => {
  const lines: string[] = [];
  printCatalogue((line) => lines.push(line));
  const states = attentionStates.filter((entry) => entry.notify !== "never");
  expect(lines).toHaveLength(states.length + 1);
  for (const entry of states)
    expect(lines.filter((line) => line.startsWith(`| ${entry.entity}.${entry.state} |`))).toHaveLength(1);
  expect(lines.slice(1).every((line) => line.includes("打开躬行"))).toBe(true);
});
