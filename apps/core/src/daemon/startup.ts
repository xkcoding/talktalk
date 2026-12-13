import fs from "node:fs";
import path from "node:path";

import { checkedLogDirectory } from "./log.ts";

const limit = 3;

// The control directory itself can be the fault. Keep this bounded record
// next to core.log. Only a typed code and the consecutive count cross IPC.
export function startupRecord(directory: string, code?: string) {
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = path.join(checkedLogDirectory(directory), "last-failure.json");
    if (!code) {
      fs.rmSync(file, { force: true });
      return 0;
    }
    let count = 1;
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isFile() && stat.nlink === 1 && stat.uid === process.getuid?.() && stat.size < 512) {
      try {
        const last = JSON.parse(fs.readFileSync(file, "utf8"));
        if (last.code === code && Number.isSafeInteger(last.count) && last.count > 0)
          count = Math.min(last.count + 1, limit);
      } catch {
        // A damaged record starts a new sequence.
      }
    }
    const temp = file + "." + process.pid;
    fs.writeFileSync(temp, JSON.stringify({ code, count }), { flag: "wx", mode: 0o600 });
    fs.renameSync(temp, file);
    return count >= limit ? 0 : 1;
  } catch {
    // An unwritable counter must not produce an unbounded launchd loop.
    return 0;
  }
}
