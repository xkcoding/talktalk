// Field schemas shared by rows, commands and channel messages (design.md D7, D13).
import { isRequestKey } from "./ids.ts";
import { s } from "./schema.ts";

const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;

/** Absolute path, at most 1 024 UTF-8 bytes, no NUL. */
export const absPath = s.refine(s.string({ min: 1, max: 1024 }), (path) => {
  if (!path.startsWith("/")) return "must be an absolute path";
  if (path.includes("\0")) return "must not contain NUL";
  return utf8Bytes(path) > 1024 ? "must be at most 1024 bytes" : undefined;
});
/** OpenSpec change id. */
export const changeId = s.string({ min: 1, max: 64, pattern: /^[a-z0-9][a-z0-9-]{0,63}$/ });
/** Git commit SHA: 40 lowercase hex. */
export const sha = s.string({ min: 40, max: 40, pattern: /^[0-9a-f]{40}$/ });
/** `sha256:` + 64 lowercase hex (dirty digest, content digests). */
export const digest = s.string({ min: 71, max: 71, pattern: /^sha256:[0-9a-f]{64}$/ });
export const requestKey = s.guard(s.string({ max: 512 }), isRequestKey, "expected <laneId>/<connEpoch>/<n|s><rpc>");
export const protocolVersion = s.object({ major: s.int({ min: 0 }), minor: s.int({ min: 0 }) });
export const note = s.string({ max: 4000 });
export const label = s.string({ max: 200 });
export const shortText = s.string({ max: 256 });
export const generation = s.int({ min: 1 });
export const version = s.int({ min: 0 });
export const seq = s.int({ min: 1 });
export const option = s.object({ id: s.string({ min: 1, max: 64 }), label });
export const options = s.array(option, { max: 8 });
export const answerValue = s.oneOf([
  s.object({ optionId: s.string({ min: 1, max: 64 }) }),
  s.object({ text: s.string({ max: 4000 }) }),
]);
export const candidate = s.object({ candidateSha: sha, headSha: sha, dirtyDigest: digest, targetSha: sha });
