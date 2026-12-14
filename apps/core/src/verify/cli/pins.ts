import { lstatSync, realpathSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { importInventory } from "../../adapters/codex/run-plan.ts";
import { digest } from "../../adapters/codex/schema.ts";
import { supervisor } from "./checkout.ts";

export class Refusal extends Error {}

const adapter = "apps/core/src/adapters/codex/";
const generator = adapter + "generator-manifest.json";
const version = adapter + "CODEX_VERSION";
export function manifestDigest(root: string) {
  const closure = importInventory(root, [supervisor, "apps/core/src/main.ts", generator, version, "bun.lock"]);
  return digest(Buffer.from(JSON.stringify(closure)));
}
export function checkPins(root: string, expected: string, executable = "/opt/homebrew/bin/codex") {
  try {
    if (manifestDigest(root) !== expected) throw Error();
  } catch {
    throw new Refusal("import manifest mismatch");
  }
  try {
    const pin: { version: string; binarySha256: string; source: { executable: string; realpath: string } } = JSON.parse(
      readFileSync(join(root, generator), "utf8"),
    );
    const actual = realpathSync(executable);
    if (
      pin.source.executable !== executable ||
      pin.source.realpath !== actual ||
      readFileSync(join(root, version), "utf8").trim() !== pin.version ||
      !lstatSync(actual).isFile() ||
      digest(readFileSync(actual)) !== pin.binarySha256
    )
      throw Error();
  } catch {
    throw new Refusal("Codex binary mismatch");
  }
}

export function freshRoot(root: string, id: string) {
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) throw new Refusal("invalid run ID");
  for (const path of [root, join(root, "target"), join(root, "target/u1")]) {
    const s = lstatSync(path, { throwIfNoEntry: false });
    if (
      s &&
      (!s.isDirectory() || realpathSync(path) !== path || s.uid !== process.getuid?.() || (s.mode & 0o022) !== 0)
    )
      throw new Refusal("noncanonical or unsafe state");
  }
  const run = join(root, "target/u1", id);
  if (lstatSync(run, { throwIfNoEntry: false })) throw new Refusal("reused run ID");
  return run;
}
export function checkSockets(run: string) {
  for (const attempt of ["a", "b"])
    for (const path of ["c/run/core.sock", "c/run/lanes.sock", "r/tt.sock"])
      if (Buffer.byteLength(join(run, attempt, path)) >= 104) throw new Refusal("socket path too long");
}
