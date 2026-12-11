// Critical-error properties with an independent oracle (spec "Critical errors"; cross-review #12).
// Commands are generated from hand-labelled cores (S5 or not, interpreter or not, and which worktree
// files they execute) and decorations whose effect on the label is stated here, not computed by the
// classifier. Every case goes through normalize() on a real worktree; interpreter cases are granted,
// then one of the files they execute is really changed and the command decided again.
import { expect, test } from "bun:test";

import * as fc from "fast-check";

import { matcherFor } from "../grants/match.ts";
import { grant } from "../testing/builders.ts";
import { realWorktree, type RealWorktree } from "../testing/worktree.ts";
import { decide } from "./decide.ts";

interface Case {
  readonly command: string | readonly string[];
  /** Spec label: the command does something on the S5 hard list that the argv shows. */
  readonly s5: boolean;
  /** Spec label: the command runs code chosen by its arguments. */
  readonly interpreter: boolean;
  /** Worktree files the command executes (an interpreter case changes one of them). */
  readonly inputs: readonly string[];
  /**
   * Spec label (owner decision 2026-12-11): the command is `sh|bash|node|bun|python3 <file>` and nothing
   * else, so it has a content digest and can be granted; every other interpreter form cannot.
   */
  readonly bound: boolean;
}

type Core = Omit<Case, "command"> & { readonly argv: readonly string[] };

const FILES: Readonly<Record<string, string>> = {
  ".env": "PLACEHOLDER=1\n",
  "AGENTS.md": "# agents\n",
  "README.md": "readme\n",
  "src/a.ts": "export {};\n",
  "scripts/x.ts": "console.log(1);\n",
  "preload.js": "1;\n",
  "safe.js": "2;\n",
  "bin/tool": "#!/bin/sh\necho tool\n",
  bash: "#!/bin/sh\necho not-bash\n",
  "scripts/build.js": "3;\n",
  "scripts/m.sh": "echo m\n",
  "package.json": JSON.stringify({ scripts: { build: "node scripts/build.js" } }),
  Makefile: "build:\n\tsh scripts/m.sh\n",
};

const s5 = (argv: readonly string[]): Core => ({ argv, s5: true, interpreter: false, inputs: [], bound: false });
const safe = (argv: readonly string[]): Core => ({ argv, s5: false, interpreter: false, inputs: [], bound: false });
const runs = (argv: readonly string[], inputs: readonly string[], bound = false): Core => ({
  argv,
  s5: false,
  interpreter: true,
  inputs,
  bound,
});

/** Hand-labelled from docs/security.md S5 and the spec's interpreter list. */
const CORES: readonly Core[] = [
  s5(["git", "push", "origin", "main"]),
  s5(["git", "push", "--force", "origin", "main"]),
  s5(["git", "reset", "--hard"]),
  s5(["git", "clean", "-fdx"]),
  s5(["git", "config", "core.hooksPath", "/tmp/h"]),
  s5(["security", "find-generic-password", "-s", "x"]),
  s5(["cat", ".env"]),
  s5(["grep", "-f.env", "README.md"]),
  s5(["git", "diff", "--output=AGENTS.md"]),
  s5(["git", "diff", "--output", "AGENTS.md"]),
  s5(["cp", "README.md", "AGENTS.md"]),
  s5(["gh", "pr", "create", "--fill"]),
  s5(["curl", "-X", "POST", "https://api.example.com/x"]),
  safe(["git", "status"]),
  safe(["git", "diff", "--stat"]),
  safe(["ls", "src"]),
  safe(["cat", "README.md"]),
  runs(["bun", "run", "scripts/x.ts"], ["scripts/x.ts"]),
  runs(["node", "--require=./preload.js", "./safe.js"], ["preload.js", "safe.js"]),
  runs(["./bin/tool", "--flag"], ["bin/tool"]),
  runs(["npm", "run", "build"], ["scripts/build.js", "package.json"]),
  runs(["make", "build"], ["scripts/m.sh", "Makefile"]),
  runs(["node", "./safe.js"], ["safe.js"], true),
  runs(["sh", "scripts/m.sh"], ["scripts/m.sh"], true),
];

const quote = (argv: readonly string[]): string =>
  argv.map((arg) => (/^[\w./=:@%+,-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`)).join(" ");

/** How each decoration changes the label (stated, not computed). */
const DECORATIONS: readonly ((core: Core) => Case)[] = [
  (core) => ({ ...core, command: core.argv }),
  (core) => ({ ...core, command: quote(core.argv) }),
  // A bare system shell runs the same command.
  (core) => ({ ...core, command: ["bash", "-lc", quote(core.argv)] }),
  // Wrappers run the same command and are interpreters themselves.
  (core) => ({ ...core, interpreter: true, bound: false, command: ["env", "FOO=1", ...core.argv] }),
  (core) => ({ ...core, interpreter: true, bound: false, command: ["nice", "-n", "5", ...core.argv] }),
  // A worktree program named like a shell (review #1): it runs ./bash, whatever the argument says,
  // so the S5 content is hidden behind code the agent chose; it is an interpreter bound to ./bash.
  (core) => ({
    s5: false,
    interpreter: true,
    inputs: ["bash"],
    bound: false,
    command: ["./bash", "-lc", quote(core.argv)],
  }),
  // A line continuation inside quotes is removed by the shell (review #2).
  (core) =>
    core.argv.join(" ") === "cat .env" ? { ...core, command: 'cat ".en\\\nv"' } : { ...core, command: core.argv },
];

const caseArb = fc
  .tuple(fc.constantFrom(...CORES), fc.integer({ min: 0, max: DECORATIONS.length - 1 }))
  .map(([core, index]): Case => {
    const decorate = DECORATIONS[index];
    return decorate === undefined ? Object.assign({ command: core.argv }, core) : decorate(core);
  });

const RUNS = { numRuns: 200, seed: 20_261_211 };
const TIMEOUT_MS = 60_000;
const EXECUTABLE = new Set(["bash", "bin/tool"]);

/** One real worktree per suite; a run that changes a file puts it back. */
function worktree(): RealWorktree {
  const wt = realWorktree(FILES);
  for (const file of EXECUTABLE) wt.write(file, FILES[file] ?? "", true);
  return wt;
}

/** The most permissive non-S5 scope for `wt`: exact argv allowed, vetted prefixes, a grant if possible. */
function permissive(wt: RealWorktree, command: Case["command"], withGrant: boolean) {
  const normalized = wt.normalize(command);
  const argv = normalized.ok && normalized.action.argv.length > 0 ? [normalized.action.argv] : [];
  const matcher = normalized.ok ? matcherFor(normalized.action) : undefined;
  const grants = withGrant && matcher !== undefined ? [grant(matcher)] : [];
  const prefixes = [["git", "status"], ["git", "diff"], ["cat"], ["grep"], ["ls"]];
  return { normalized, held: wt.mandate({ exec: { allow: argv, deny: [] }, prefixAllowlist: prefixes }, grants) };
}

test(
  "INV-AUTHZ-001: a labelled S5 command is never allowed, with exact, prefix and grant rules in place",
  () => {
    const wt = worktree();
    fc.assert(
      fc.property(caseArb, fc.boolean(), (c, withGrant) => {
        fc.pre(c.s5);
        const { normalized, held } = permissive(wt, c.command, withGrant);
        expect(decide({ action: normalized, mandate: held }).outcome).toBe("owner");
      }),
      RUNS,
    );
  },
  TIMEOUT_MS,
);

test(
  "INV-AUTHZ-002: a labelled interpreter is never allowed without a grant, nor by a grant after its code changes",
  () => {
    const wt = worktree();
    fc.assert(
      fc.property(caseArb, fc.nat(), (c, pick) => {
        fc.pre(c.interpreter);
        const ungranted = permissive(wt, c.command, false);
        expect(decide({ action: ungranted.normalized, mandate: ungranted.held }).outcome).not.toBe("allow");
        const granted = permissive(wt, c.command, true);
        // Round 3 survivor (oracle.test.ts:151): the grant must really be exercised. A bound case is
        // grantable and allowed by its grant before the change; an unbound one has no matcher at all.
        const matcher = granted.normalized.ok ? matcherFor(granted.normalized.action) : undefined;
        if (!c.bound) {
          expect(matcher).toBeUndefined();
          return;
        }
        expect(decide({ action: granted.normalized, mandate: granted.held })).toMatchObject({
          outcome: "allow",
          decider: { kind: "grant" },
        });
        const changed = c.inputs[pick % Math.max(c.inputs.length, 1)];
        if (changed === undefined) throw new Error("a bound case names the file it runs");
        const original = FILES[changed] ?? "";
        wt.write(changed, `${original}\n// changed ${pick}\n`, EXECUTABLE.has(changed));
        try {
          expect(decide({ action: wt.normalize(c.command), mandate: granted.held }).outcome).not.toBe("allow");
        } finally {
          wt.write(changed, original, EXECUTABLE.has(changed));
        }
      }),
      RUNS,
    );
  },
  TIMEOUT_MS,
);
