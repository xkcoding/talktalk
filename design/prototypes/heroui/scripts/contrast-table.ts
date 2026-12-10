/* Prints the README contrast table from baseline/palettes/<id>/contrast-<scheme>.json (written by tests/contrast.spec.ts). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PALETTES } from "../src/palettes";

type Result = {
  hex: Record<string, string>;
  checked: number;
  worstText: { ratio: number; label: string };
  worstNonText: { ratio: number; label: string };
  failing: unknown[];
  distinct: { label: string; deltaE: number; min: number }[];
};
const read = (id: string, scheme: string): Result => JSON.parse(readFileSync(join(import.meta.dirname, "..", "baseline", "palettes", id, `contrast-${scheme}.json`), "utf8"));
const short = (l: string) => l.replace(/\s*<.*$/, "").replace(/^icon\s*/, "icon ");

console.log("| Theme | Primary L / D | Owner bubble L / D | Worst text L / D | Worst non-text L / D | Min ΔE (floor 0.10) | Checks · failing |");
console.log("|---|---|---|---|---|---|---|");
for (const p of PALETTES) {
  const [l, d] = [read(p.id, "light"), read(p.id, "dark")];
  const minDE = Math.min(...[...l.distinct, ...d.distinct].filter((x) => x.min >= 0.1).map((x) => x.deltaE));
  console.log(
    `| \`${p.id}\` | \`${l.hex.primary}\` / \`${d.hex.primary}\` | \`${l.hex.bubble}\` / \`${d.hex.bubble}\` | ${l.worstText.ratio} (${short(l.worstText.label)}) / ${d.worstText.ratio} (${short(d.worstText.label)}) | ${l.worstNonText.ratio} / ${d.worstNonText.ratio} | ${minDE.toFixed(3)} | ${l.checked + d.checked} · ${l.failing.length + d.failing.length} |`,
  );
}
