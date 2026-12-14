import { existsSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

// Stream lsregister -dump. Only retain paths for our exact helper identifier.
export async function registrations(
  lines: AsyncIterable<string> | Iterable<string>,
  nested: string,
  exists: (file: string) => boolean,
) {
  const report: string[] = [];
  let file = "";
  let helper = false;
  function finish() {
    if (helper) {
      if (!file) report.push("MISSING PATH");
      else {
        const flags = [!exists(file) && "MISSING", file !== nested && "UNEXPECTED"].filter(Boolean);
        report.push((flags.join(" ") || "OK") + " " + file);
      }
    }
    file = "";
    helper = false;
  }
  for await (const line of lines) {
    if (/^(?:bundle id:|-{5,})/.test(line)) finish();
    else if (line.startsWith("path:"))
      file = line
        .slice(5)
        .trim()
        .replace(/\s+\(0x[\da-f]+\)$/i, "");
    else if (line.startsWith("identifier:")) helper = line.slice(11).trim() === "dev.talktalk.shell.notifier";
  }
  finish();
  const ok = report.length === 1 && report[0] === "OK " + nested;
  if (!ok) report.push("Expected exactly one registration at " + nested);
  return { ok, report };
}

if (import.meta.main) {
  const nested = path.resolve(
    import.meta.dir,
    "../../target/release/bundle/macos/talktalk.app/Contents/Helpers/Notifier.app",
  );
  const result = await registrations(createInterface({ input: process.stdin }), nested, existsSync);
  for (const line of result.report) console.log(line);
  if (!result.ok) process.exitCode = 1;
}
