// Fake agent scripts: the agent side of a conversation, run by ScriptEngine in-process or inside
// the stdio fake child. Script controls are documented in README.md ("Script controls").
export type Frame = Readonly<Record<string, unknown>>;

export type Step =
  /** Agent → client: one frame (one line, one journal offset). */
  | { readonly ordinal: number; readonly op: "emit"; readonly frame: Frame }
  /** Client → agent: the next line the client writes must equal `frame`; anything else fails. */
  | { readonly ordinal: number; readonly op: "expect"; readonly frame: Frame }
  /** Wait `ms` of virtual time on the caller's scheduler. */
  | { readonly ordinal: number; readonly op: "delay"; readonly ms: number }
  /** Agent → client: a raw line (malformed input); occupies a journal offset. */
  | { readonly ordinal: number; readonly op: "raw"; readonly text: string }
  /** Re-deliver the line of an earlier emit/raw step with its original source identity. */
  | { readonly ordinal: number; readonly op: "redeliver"; readonly of: number }
  /** End the agent's stream and exit; must be the last step. */
  | { readonly ordinal: number; readonly op: "exit"; readonly code: number | null; readonly signal?: string };

export interface Script {
  readonly scriptId: string;
  readonly steps: readonly Step[];
}

/** Why a run failed on the agent side (reported to the harness, never as a normalized event). */
export type ScriptFailure =
  | { readonly kind: "outbound_mismatch"; readonly ordinal: number; readonly expected: Frame; readonly actual: string }
  | { readonly kind: "unexpected_outbound"; readonly actual: string }
  | { readonly kind: "not_exhausted"; readonly ordinal: number };

export const isObj = (value: unknown): value is Frame =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A step from untyped JSON (the stdio handshake, fixtures); `undefined` when malformed. */
export function parseStep(value: unknown): Step | undefined {
  if (!isObj(value) || typeof value["ordinal"] !== "number") return undefined;
  const ordinal = value["ordinal"];
  const { op, frame, ms, text, of, code, signal } = value;
  if ((op === "emit" || op === "expect") && isObj(frame)) return { ordinal, op, frame };
  if (op === "delay" && typeof ms === "number") return { ordinal, op, ms };
  if (op === "raw" && typeof text === "string") return { ordinal, op, text };
  if (op === "redeliver" && typeof of === "number") return { ordinal, op, of };
  if (op === "exit" && (code === null || typeof code === "number"))
    return typeof signal === "string" ? { ordinal, op, code, signal } : { ordinal, op, code };
  return undefined;
}

export function parseScript(value: unknown): Script | undefined {
  if (!isObj(value) || typeof value["scriptId"] !== "string" || !Array.isArray(value["steps"])) return undefined;
  const steps = value["steps"].map(parseStep);
  const valid = steps.filter((step): step is Step => step !== undefined);
  return valid.length === steps.length ? { scriptId: value["scriptId"], steps: valid } : undefined;
}

export function parseFailure(value: unknown): ScriptFailure | undefined {
  if (!isObj(value)) return undefined;
  const { kind, ordinal, expected, actual } = value;
  if (kind === "outbound_mismatch" && typeof ordinal === "number" && isObj(expected) && typeof actual === "string")
    return { kind, ordinal, expected, actual };
  if (kind === "unexpected_outbound" && typeof actual === "string") return { kind, actual };
  if (kind === "not_exhausted" && typeof ordinal === "number") return { kind, ordinal };
  return undefined;
}

/** Prefix of harness control frames between the stdio fake and its parent; frames may not use it. */
export const CONTROL_KEY = "$fake";

/** Problems with a script, empty when valid. */
export function validateScript(agent: Script): string[] {
  const problems: string[] = [];
  const lines = new Set<number>();
  let last = 0;
  agent.steps.forEach((step, index) => {
    if (!Number.isSafeInteger(step.ordinal) || step.ordinal <= last)
      problems.push(`step ${index}: ordinal ${step.ordinal} is not strictly increasing`);
    last = step.ordinal;
    if ((step.op === "emit" || step.op === "expect") && Object.hasOwn(step.frame, CONTROL_KEY))
      problems.push(`ordinal ${step.ordinal}: frames may not carry "${CONTROL_KEY}"`);
    if (step.op === "delay" && !(Number.isSafeInteger(step.ms) && step.ms >= 0))
      problems.push(`ordinal ${step.ordinal}: delay must be a non-negative integer`);
    if (step.op === "redeliver" && !lines.has(step.of))
      problems.push(`ordinal ${step.ordinal}: redeliver must name an earlier emit or raw step`);
    if (step.op === "exit" && index !== agent.steps.length - 1)
      problems.push(`ordinal ${step.ordinal}: exit must be the last step`);
    if (step.op === "emit" || step.op === "raw") lines.add(step.ordinal);
  });
  return problems;
}

/** Journal offset of every line-producing step (emit, raw), counted from 0. */
export function lineOffsets(agent: Script): Map<number, number> {
  const offsets = new Map<number, number>();
  for (const step of agent.steps) if (step.op === "emit" || step.op === "raw") offsets.set(step.ordinal, offsets.size);
  return offsets;
}

type StepBody = Step extends infer S ? (S extends Step ? Omit<S, "ordinal"> : never) : never;

/** Numbers steps 1, 2, 3, … and validates the script. */
export function script(scriptId: string, steps: readonly StepBody[]): Script {
  const built: Script = { scriptId, steps: steps.map((step, index): Step => ({ ...step, ordinal: index + 1 })) };
  const problems = validateScript(built);
  if (problems.length > 0) throw new Error(`invalid script ${scriptId}:\n${problems.join("\n")}`);
  return built;
}

// ─── Fake dialect frames (README.md "Fake dialect") ───────────────────────────────────────────

export const emit = (method: string, params: Frame = {}): StepBody => ({ op: "emit", frame: { method, params } });
export const emitRequest = (id: number | string, method: string, params: Frame): StepBody => ({
  op: "emit",
  frame: { id, method, params },
});
export const emitResult = (id: number, result: Frame = {}): StepBody => ({ op: "emit", frame: { id, result } });
export const expectFrame = (frame: Frame): StepBody => ({ op: "expect", frame });
export const expectTurnStart = (id: number, text: string): StepBody =>
  expectFrame({ id, method: "turn/start", params: { input: { text } } });
export const expectInterrupt = (id: number, turnId: string): StepBody =>
  expectFrame({ id, method: "turn/interrupt", params: { turnId } });
export const expectDecision = (id: number | string, decision: "accept" | "decline"): StepBody =>
  expectFrame({ id, result: { decision } });
export const expectResume = (id: number, threadId: string): StepBody =>
  expectFrame({ id, method: "session/resume", params: { threadId } });
export const delay = (ms: number): StepBody => ({ op: "delay", ms });
export const raw = (text: string): StepBody => ({ op: "raw", text });
export const redeliver = (of: number): StepBody => ({ op: "redeliver", of });
export const exit = (code: number | null, signal?: string): StepBody =>
  signal === undefined ? { op: "exit", code } : { op: "exit", code, signal };
