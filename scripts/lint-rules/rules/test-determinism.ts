// ADR 0003 §2.4 determinism: tests use injected Clock/Scheduler/Random, never the wall clock,
// sleeps, polling loops, module mocks or retries. Enabled for test files only.
import { child, children, dottedName, propertyKey, type AstNode, type Rule } from "../types.ts";

const CLOCK_CALLS = new Map([
  ["Date.now", "Date.now()"],
  ["performance.now", "performance.now()"],
  ["process.hrtime", "process.hrtime()"],
  ["process.hrtime.bigint", "process.hrtime.bigint()"],
  ["Bun.nanoseconds", "Bun.nanoseconds()"],
]);
const SLEEP_CALLS = new Set([
  "setTimeout",
  "setInterval",
  "setImmediate",
  "Bun.sleep",
  "Bun.sleepSync",
  "globalThis.setTimeout",
]);
const MODULE_MOCKS = new Set(["mock.module", "jest.mock", "vi.mock", "vi.doMock"]);
const TEST_FUNCTIONS = /^(test|it|describe)$/;
const QUARANTINE = /^\s*quarantine:\s*#\d+\s+\S/;

const MSG = {
  clock: (call: string) =>
    `${call} reads the wall clock (ADR 0003 §2.4). Inject a Clock into the code under test and use a fake clock in the test.`,
  sleep: (call: string) =>
    `${call} makes the test wait on real time (ADR 0003 §2.4). Inject a Scheduler and advance the fake scheduler, or await the event the code exposes.`,
  mock: (call: string) =>
    `${call} is banned (ADR 0003 §2.4). Inject the dependency (port/adapter) and pass a fake instead of mocking modules.`,
  poll: "Polling loops are banned in tests (ADR 0003 §2.4). Await the promise/event the code exposes, or drive the fake scheduler step by step.",
  retry: "Retries hide flakiness (retry: 0, ADR 0003 §2.4). Find and remove the nondeterminism instead.",
  only: "Focused tests (.only) must not be committed; remove .only.",
  skip: (modifier: string) =>
    `.${modifier} needs a quarantine note on the line above: \`// quarantine: #<issue> <reason>\` (ADR 0003 §2.4).`,
};

export const testDeterminism: Rule = {
  meta: {
    type: "problem",
    docs: { description: "Bans wall clock, sleeps, polling, module mocks and retries in tests (ADR 0003 §2.4)." },
  },
  create(context) {
    const comments = context.sourceCode.getAllComments();
    const hasQuarantineAbove = (node: AstNode): boolean => {
      const line = node.loc?.start.line ?? 0;
      return comments.some((comment) => comment.loc.end.line === line - 1 && QUARANTINE.test(comment.value));
    };
    return {
      CallExpression(node) {
        const callee = child(node, "callee");
        const name = dottedName(callee) ?? "";
        const clock = CLOCK_CALLS.get(name);
        if (clock !== undefined) context.report({ node, message: MSG.clock(clock) });
        if (SLEEP_CALLS.has(name)) context.report({ node, message: MSG.sleep(`${name}()`) });
        if (MODULE_MOCKS.has(name)) context.report({ node, message: MSG.mock(`${name}()`) });
        if (/^(jest\.retryTimes|test\.retry|it\.retry)$/.test(name)) context.report({ node, message: MSG.retry });

        // test.only / it.skip / describe.todo / test.skipIf(...)(...) / test.each(...).only
        const parts = name.split(".");
        const base = parts[0] ?? "";
        if (TEST_FUNCTIONS.test(base)) {
          for (const modifier of parts.slice(1)) {
            if (modifier === "only") context.report({ node, message: MSG.only });
            if (["skip", "todo", "skipIf", "todoIf", "if"].includes(modifier) && !hasQuarantineAbove(node)) {
              context.report({ node, message: MSG.skip(modifier) });
            }
          }
          // test("name", fn, { retry: 3 }) / test("name", { retry: 3 }, fn)
          for (const arg of children(node, "arguments")) {
            if (arg.type !== "ObjectExpression") continue;
            for (const property of children(arg, "properties")) {
              if (["retry", "repeats"].includes(propertyKey(property) ?? ""))
                context.report({ node: property, message: MSG.retry });
            }
          }
        }
      },
      NewExpression(node) {
        if (dottedName(child(node, "callee")) === "Date" && children(node, "arguments").length === 0) {
          context.report({ node, message: MSG.clock("new Date()") });
        }
      },
      WhileStatement: (node) => context.report({ node, message: MSG.poll }),
      DoWhileStatement: (node) => context.report({ node, message: MSG.poll }),
      ForStatement(node) {
        if (node["test"] === null || node["test"] === undefined) context.report({ node, message: MSG.poll });
      },
    };
  },
};
