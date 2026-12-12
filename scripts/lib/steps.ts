// Gate step model and runner: steps run concurrently (bounded), each captures its output;
// a summary table is printed at the end and the exit code is non-zero on any failure.
import os from "node:os";

import { run } from "./proc.ts";

export type Status = "pass" | "fail" | "skip";

export interface StepResult {
  readonly status: Status;
  readonly note?: string;
  readonly output?: string;
}

export interface Step {
  readonly name: string;
  readonly run: () => Promise<StepResult>;
}

/** A step that passes when the command exits 0. A missing tool fails (fail closed). */
export function command(
  name: string,
  argv: readonly string[],
  options: { cwd?: string; env?: Readonly<Record<string, string>>; note?: string } = {},
): Step {
  return {
    name,
    async run() {
      const result = await run(argv, options);
      if (result.missing) {
        return {
          status: "fail",
          note: `${argv[0]} not installed — run \`mise install\` (docs/dev/README.md)`,
          output: result.output,
        };
      }
      return {
        status: result.exitCode === 0 ? "pass" : "fail",
        output: result.output,
        ...(options.note === undefined ? {} : { note: options.note }),
      };
    },
  };
}

/** Steps that must run one after another (e.g. cargo commands sharing target/); stops at the first failure. */
export function sequence(name: string, steps: readonly Step[]): Step {
  return {
    name,
    async run() {
      const outputs: string[] = [];
      for (const step of steps) {
        const result = await step.run();
        if (result.output) outputs.push(`$ ${step.name}\n${result.output}`);
        if (result.status === "fail") {
          return {
            status: "fail",
            note: `${step.name} failed${result.note ? `: ${result.note}` : ""}`,
            output: outputs.join("\n\n"),
          };
        }
      }
      return { status: "pass", note: steps.map((step) => step.name).join(", "), output: outputs.join("\n\n") };
    },
  };
}

export const skip = (name: string, note: string): Step => ({ name, run: async () => ({ status: "skip", note }) });

const pad = (text: string, width: number) => text + " ".repeat(Math.max(0, width - text.length));
const MAX_OUTPUT_LINES = 120;

export async function runSteps(title: string, steps: readonly Step[]): Promise<number> {
  const limit = Math.max(2, Math.floor(os.availableParallelism() / 2));
  const results: ({ result: StepResult; seconds: number } | undefined)[] = steps.map(() => undefined);
  let next = 0;
  const worker = async () => {
    while (next < steps.length) {
      const index = next++;
      const step = steps[index];
      if (step === undefined) continue;
      const started = performance.now();
      let result: StepResult;
      try {
        result = await step.run();
      } catch (error) {
        result = { status: "fail", note: "step crashed", output: String(error) };
      }
      results[index] = { result, seconds: (performance.now() - started) / 1000 };
      console.error(`  ${result.status === "pass" ? "ok  " : result.status === "skip" ? "skip" : "FAIL"} ${step.name}`);
    }
  };
  console.error(`${title}: ${steps.length} step(s)`);
  await Promise.all(Array.from({ length: limit }, worker));

  steps.forEach((step, index) => {
    const entry = results[index];
    if (entry?.result.status !== "fail" || !entry.result.output) return;
    const lines = entry.result.output.split("\n");
    const shown =
      lines.length > MAX_OUTPUT_LINES
        ? [`… (${lines.length - MAX_OUTPUT_LINES} earlier lines omitted)`, ...lines.slice(-MAX_OUTPUT_LINES)]
        : lines;
    console.log(`\n──── ${step.name} (failed) ────\n${shown.join("\n")}`);
  });

  const width = Math.max(...steps.map((step) => step.name.length), 4);
  console.log(`\n${title}\n`);
  console.log(`| ${pad("step", width)} | status | time   | note`);
  console.log(`| ${"-".repeat(width)} | ------ | ------ | ----`);
  let failed = 0;
  steps.forEach((step, index) => {
    const entry = results[index];
    const status = entry?.result.status ?? "fail";
    if (status === "fail") failed++;
    const label = status === "pass" ? "PASS" : status === "skip" ? "SKIP" : "FAIL";
    const time = `${(entry?.seconds ?? 0).toFixed(1)}s`;
    console.log(`| ${pad(step.name, width)} | ${pad(label, 6)} | ${pad(time, 6)} | ${entry?.result.note ?? ""}`);
  });
  console.log(failed === 0 ? `\n${title}: all green` : `\n${title}: ${failed} step(s) failed`);
  return failed === 0 ? 0 : 1;
}
