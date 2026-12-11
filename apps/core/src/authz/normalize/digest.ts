// Content digests for interpreter actions (design.md D4). Until resolution is implemented every
// interpreter action carries `null`, which never matches a grant (fail closed).
import type { InterpreterTarget } from "../rules/interpreters.ts";
import type { NormalizeContext } from "./fs.ts";

export function contentDigest(_target: InterpreterTarget, _cwd: string, _ctx: NormalizeContext): string | null {
  return null;
}
