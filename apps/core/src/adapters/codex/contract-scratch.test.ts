import fs from "node:fs";
import path from "node:path";

export function contractScratch(prefix: string, adapterDir = import.meta.dir): string {
  const parent = path.join(adapterDir, "node_modules");
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  return fs.realpathSync(fs.mkdtempSync(path.join(parent, prefix)));
}
