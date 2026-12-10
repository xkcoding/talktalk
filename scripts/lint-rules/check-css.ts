// `bun scripts/lint-rules/check-css.ts [files…]`: runs the CSS motion check (ADR 0001 M2) on the
// given CSS files, or on every CSS file under apps/ and packages/.
import path from "node:path";

import { repoFiles, ROOT } from "../lib/proc.ts";
import { checkCssMotion } from "./css-motion.ts";

const SKIP = /(^|\/)(dist|fixtures)\//;

async function cssFiles(args: readonly string[]): Promise<string[]> {
  if (args.length > 0) return args.filter((file) => file.endsWith(".css") && !SKIP.test(file));
  return (await repoFiles(["apps", "packages"])).filter((file) => file.endsWith(".css") && !SKIP.test(file)).toSorted();
}

const files = await cssFiles(process.argv.slice(2));
let count = 0;
for (const file of files) {
  for (const finding of checkCssMotion(await Bun.file(path.join(ROOT, file)).text())) {
    count++;
    console.log(`${file}:${finding.line}: talktalk(css-motion): ${finding.message}`);
  }
}
console.log(`css-motion: ${files.length} file(s), ${count} finding(s)`);
process.exit(count === 0 ? 0 : 1);
