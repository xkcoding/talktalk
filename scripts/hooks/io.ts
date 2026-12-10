// Shared I/O for the agent hook adapters.
export type Agent = "claude" | "codex" | "agy" | "omp";

export function agentFromArgs(argv: readonly string[]): Agent {
  const value = argv.find((arg) => arg.startsWith("--agent="))?.slice("--agent=".length);
  if (value === "claude" || value === "codex" || value === "agy" || value === "omp") return value;
  throw new Error(`usage: --agent=claude|codex|agy|omp (got ${value ?? "nothing"})`);
}

/** A string field, or "" when absent or not a string. */
export const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The hook payload on stdin (empty object when there is none, e.g. omp passes arguments). */
export async function readPayload(): Promise<Record<string, unknown>> {
  if (process.stdin.isTTY) return {};
  const input = await Bun.stdin.text();
  if (input.trim().length === 0) return {};
  const parsed: unknown = JSON.parse(input);
  return typeof parsed === "object" && parsed !== null ? Object.fromEntries(Object.entries(parsed)) : {};
}

/** Reads a nested field: get(payload, "tool_input", "file_path"). */
export function get(value: unknown, ...keys: string[]): unknown {
  let current = value;
  for (const key of keys) {
    if (typeof current !== "object" || current === null) return undefined;
    current = Reflect.get(current, key);
  }
  return current;
}

export const emit = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value)}\n`);
};
