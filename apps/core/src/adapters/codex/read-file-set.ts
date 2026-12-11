import type { GeneratedFiles } from "./schema.ts";

/** Read every captured file with bounded I/O concurrency; byte comparison remains complete. */
export async function readFileSet(
  names: readonly string[],
  read: (name: string) => Promise<Uint8Array>,
  concurrency = 16,
): Promise<GeneratedFiles> {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 64 || new Set(names).size !== names.length)
    throw new Error("schema_read_plan_invalid");
  const result = new Map<string, Uint8Array>();
  let next = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const name = names[next++];
      if (name === undefined) return;
      result.set(name, await read(name));
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, names.length) }, worker));
  return result;
}
