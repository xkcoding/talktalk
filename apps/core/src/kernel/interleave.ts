// Seeded interleaving scheduler (design.md D10): holds a ready set of steps; at each turn a seeded
// random picks the next step, awaits it, and records its label. Steps may spawn further steps
// (continuations). The same seed gives the same order, so a failing interleaving is replayed by
// re-running with the seed its failure printed.
import { seededRandom } from "./fakes.ts";

export type StepFn = () => void | Promise<void>;

interface Ready {
  readonly label: string;
  readonly run: StepFn;
}

export class Interleaver {
  readonly seed: number;
  readonly trace: string[] = [];
  readonly #random;
  readonly #ready: Ready[] = [];

  constructor(seed: number) {
    this.seed = seed;
    this.#random = seededRandom(seed);
  }

  /** Add a step to the ready set. */
  spawn(label: string, run: StepFn): void {
    this.#ready.push({ label, run });
  }

  get readyCount(): number {
    return this.#ready.length;
  }

  /** Run one seeded-chosen ready step; false when nothing is ready. */
  async step(): Promise<boolean> {
    if (this.#ready.length === 0) return false;
    const index = Math.floor(this.#random.next() * this.#ready.length);
    const [chosen] = this.#ready.splice(index, 1);
    if (chosen === undefined) return false;
    this.trace.push(chosen.label);
    await chosen.run();
    return true;
  }

  /** Run until the ready set is empty; throws after `maxSteps` (a step that keeps respawning). */
  async runAll(maxSteps = 100_000): Promise<readonly string[]> {
    for (let count = 0; await this.step(); count += 1) {
      if (count >= maxSteps)
        throw new Error(`interleaving did not finish within ${maxSteps} steps (seed ${this.seed})`);
    }
    return this.trace;
  }
}

/** Seeds to explore: `TT_SEED=<n>` replays exactly one seed; otherwise `count` seeds from `base`. */
export function seeds(
  count: number,
  base = 1,
  env: Readonly<Record<string, string | undefined>> = process.env,
): number[] {
  const pinned = env["TT_SEED"];
  if (pinned !== undefined && /^\d+$/.test(pinned)) return [Number(pinned)];
  return Array.from({ length: count }, (_, i) => base + i);
}

export class SeedFailure extends Error {
  readonly seed: number;
  constructor(seed: number, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`failed for seed ${seed} (replay: TT_SEED=${seed}): ${detail}`, { cause });
    this.name = "SeedFailure";
    this.seed = seed;
  }
}

/** Run `body` once per seed; the first failure is rethrown as a `SeedFailure` naming its seed. */
export async function forEachSeed(
  list: Iterable<number>,
  body: (seed: number) => void | Promise<void>,
): Promise<number> {
  let runs = 0;
  for (const seed of list) {
    try {
      await body(seed);
    } catch (error) {
      throw new SeedFailure(seed, error);
    }
    runs += 1;
  }
  return runs;
}
