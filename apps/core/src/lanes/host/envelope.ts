// What the core hands a new lane host (design D1, D7): written once to the lane host's stdin pipe
// and closed, never put in argv, a file or the lane host's environment. It carries the per-lane
// host token and, later, injected credential values; both stay in the lane host's memory only.
import { isIdOf, type AttemptId, type LaneId, type TaskId } from "@talktalk/protocol";

export interface AgentSpec {
  /** Agent executable (a real path) and its arguments, one argv element each. */
  readonly argv: readonly string[];
  /** Non-secret environment entries the core decided (proxy, TT_*, …); see host/env.ts. */
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
}

export interface LaneEnvelope {
  readonly laneId: LaneId;
  readonly taskId: TaskId;
  readonly attemptId: AttemptId;
  readonly generation: number;
  /** The per-lane host token presented in `lane.hello`. */
  readonly token: string;
  readonly controlDir: string;
  /** The core's lane-host socket (`<control dir>/run/lanes.sock`). */
  readonly coreSocket: string;
  readonly agent: AgentSpec;
  /** Injected credential values by environment name (mandate secrets); memory only. */
  readonly secrets: Readonly<Record<string, string>>;
  /** Free-form launch settings read by the composing entry (sandbox, proxy, tt). */
  readonly launch: Readonly<Record<string, unknown>>;
}

type Obj = Readonly<Record<string, unknown>>;
const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);
const isStringMap = (value: unknown): value is Readonly<Record<string, string>> =>
  isObj(value) && Object.values(value).every((entry) => typeof entry === "string");
const isAbsolute = (value: unknown): value is string => typeof value === "string" && value.startsWith("/");

function parseAgent(value: unknown): AgentSpec | undefined {
  if (!isObj(value)) return undefined;
  const { argv, env, cwd } = value;
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((entry) => typeof entry === "string")) return undefined;
  if (!isStringMap(env) || !isAbsolute(cwd)) return undefined;
  return { argv: argv.map(String), env, cwd };
}

/** Parses the envelope text; `undefined` when anything is missing or malformed (fail closed). */
export function parseEnvelope(text: string): LaneEnvelope | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObj(value)) return undefined;
  const { laneId, taskId, attemptId, generation, token, controlDir, coreSocket, agent, secrets, launch } = value;
  const parsedAgent = parseAgent(agent);
  if (
    !isIdOf("lane", laneId) ||
    !isIdOf("task", taskId) ||
    !isIdOf("attempt", attemptId) ||
    !Number.isSafeInteger(generation) ||
    Number(generation) < 1 ||
    typeof token !== "string" ||
    token.length < 32 ||
    !isAbsolute(controlDir) ||
    !isAbsolute(coreSocket) ||
    parsedAgent === undefined ||
    !isStringMap(secrets) ||
    !isObj(launch)
  )
    return undefined;
  return {
    laneId,
    taskId,
    attemptId,
    generation: Number(generation),
    token,
    controlDir,
    coreSocket,
    agent: parsedAgent,
    secrets,
    launch,
  };
}
