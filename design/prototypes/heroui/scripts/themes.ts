/* Writes src/themes.css (all palettes, for comparison) and ../../system/theme.css (the product theme only)
 * from src/palettes.ts. `bun run themes` (build), `bun run themes:check` (fails if either is stale). */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PRODUCT_PALETTE, themesCss } from "../src/palettes";

const targets = [
  { out: join(import.meta.dirname, "..", "src", "themes.css"), css: themesCss() },
  { out: join(import.meta.dirname, "..", "..", "..", "system", "theme.css"), css: themesCss([PRODUCT_PALETTE]) },
];
const check = process.argv.includes("--check");
let stale = false;
for (const { out, css } of targets) {
  if (check) {
    let current = "";
    try {
      current = readFileSync(out, "utf8");
    } catch {}
    if (current !== css) {
      console.error(`${out} is stale: run \`bun run themes\``);
      stale = true;
    } else console.log(`${out} is up to date`);
  } else {
    writeFileSync(out, css);
    console.log(`wrote ${out}`);
  }
}
if (stale) process.exit(1);
