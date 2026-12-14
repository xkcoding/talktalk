// Gate commands (ADR 0003 §2.6):
//   scripts/gate  (bun run check:fast)  changed files + affected packages
//   scripts/check (bun run check)       everything; CI runs this
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";

import { changedFiles } from "./changes.ts";
import { gateEnv, repoFiles, ROOT, run } from "./proc.ts";
import { probeSccache, sccacheDecision } from "./sccache.ts";
import { command, runSteps, sequence, skip, type Step } from "./steps.ts";
import { typecheck } from "./typecheck.ts";
import { affectedPackages, loadWorkspace, type Pkg } from "./workspace.ts";

const BIN = (name: string) => `node_modules/.bin/${name}`;
const LINTABLE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const LINT_CONFIG = /^(\.oxlintrc\.json|scripts\/lint-rules\/)/;
const RUST =
  /^(apps\/shell\/src-tauri\/|Cargo\.(toml|lock)$|rust-toolchain\.toml$|deny\.toml$|\.config\/nextest\.toml$)/;
const WORKFLOWS = ".github/workflows";

const typecheckStep = (tsconfigs: readonly string[]): Step => ({
  name: "typecheck",
  async run() {
    if (tsconfigs.length === 0) return { status: "skip", note: "no affected TypeScript project" };
    const { ok, output } = await typecheck(tsconfigs);
    return { status: ok ? "pass" : "fail", note: `${tsconfigs.length} project(s)`, output };
  },
});

async function testDirs(packages: readonly Pkg[]): Promise<string[]> {
  const tests = (await repoFiles(["*.test.ts", "*.test.tsx"])).filter((file) => !file.includes("/fixtures/"));
  return packages
    .map((pkg) => (pkg.dir === "." ? "scripts" : pkg.dir))
    .filter((dir) => tests.some((file) => file.startsWith(`${dir}/`)));
}

const cargoSteps = (env: Readonly<Record<string, string>>): Step[] => [
  command("cargo fmt --check", ["cargo", "fmt", "--all", "--check"]),
  command("cargo clippy", ["cargo", "clippy", "--workspace", "--all-targets", "--locked", "--", "-D", "warnings"], {
    env,
  }),
  // --no-tests=warn: the shell crate has no Rust tests yet; drop it with the first test.
  command("cargo nextest", ["cargo", "nextest", "run", "--workspace", "--profile", "ci", "--no-tests=warn"], { env }),
  command("cargo deny", ["cargo", "deny", "check"]),
  command("cargo shear", ["cargo", "shear"]),
];

/** The Rust gates, with sccache when it is usable here (ADR 0004); decided when the step runs. */
const rustSteps = (): Step => ({
  name: "rust",
  async run() {
    const sccache = sccacheDecision(gateEnv(), realpathSync(ROOT), {
      which: (name) => Bun.which(name, { PATH: gateEnv()["PATH"] ?? "" }),
      probe: probeSccache(ROOT),
    });
    const result = await sequence("rust", cargoSteps(sccache.env)).run();
    return { ...result, note: `${result.note ?? ""}; ${sccache.note}` };
  },
});

async function designSteps(scripts: readonly string[]): Promise<Step[]> {
  const manifest = path.join(ROOT, "design/package.json");
  if (!existsSync(manifest)) return [skip("design", "design/ not present")];
  const pkg: { scripts?: Record<string, string> } = await Bun.file(manifest).json();
  if (!existsSync(path.join(ROOT, "design/node_modules"))) {
    return [skip("design", "design/node_modules missing — run `bun install --cwd=design` to enable design gates")];
  }
  return scripts.map((script) =>
    pkg.scripts?.[script] === undefined
      ? skip(`design:${script}`, `design/package.json has no "${script}" script`)
      : command(`design:${script}`, ["bun", "run", script], { cwd: path.join(ROOT, "design") }),
  );
}

async function workflowSteps(): Promise<Step[]> {
  if (!existsSync(path.join(ROOT, WORKFLOWS))) return [skip("workflows", "no .github/workflows")];
  return [
    command("actionlint", ["actionlint"]),
    command("zizmor", ["zizmor", "--offline", "--min-severity", "low", WORKFLOWS]),
  ];
}

async function fastSteps(quick: boolean, filesFrom: string | undefined): Promise<Step[]> {
  const files =
    filesFrom === undefined
      ? await changedFiles()
      : (await Bun.file(filesFrom).text())
          .split("\n")
          .filter((file) => file.length > 0 && existsSync(path.join(ROOT, file)));
  if (files.length === 0) return [skip("changes", "no changed files vs. the merge base with main")];
  const packages = await loadWorkspace();
  const affected = affectedPackages(files, packages);
  const lintTargets = files.some((file) => LINT_CONFIG.test(file)) ? [] : files.filter((file) => LINTABLE.test(file));
  const lintAll = files.some((file) => LINT_CONFIG.test(file));
  const css = files.filter((file) => file.endsWith(".css"));
  const changedTests = files.filter((file) => /\.test\.tsx?$/.test(file) && !file.includes("/fixtures/"));
  const dirs = await testDirs(affected);

  const steps: Step[] = [
    command("format", [BIN("oxfmt"), "--check", "--no-error-on-unmatched-pattern", ...files], {
      note: `${files.length} changed file(s)`,
    }),
    lintAll
      ? command("lint", [BIN("oxlint")], { note: "lint config changed: whole repo" })
      : lintTargets.length === 0
        ? skip("lint", "no changed JS/TS files")
        : command("lint", [BIN("oxlint"), "--no-error-on-unmatched-pattern", ...lintTargets], {
            note: `${lintTargets.length} file(s)`,
          }),
    css.length === 0
      ? skip("css-motion", "no changed CSS")
      : command("css-motion", ["bun", "scripts/lint-rules/check-css.ts", ...css]),
    typecheckStep(affected.flatMap((pkg) => pkg.tsconfigs)),
    dirs.length === 0
      ? skip("tests", "no tests in affected packages")
      : command("tests", ["bun", "test", ...dirs], { note: affected.map((pkg) => pkg.name).join(", ") }),
    quick
      ? skip("tests --rerun-each 10", "--quick: left to pre-push and CI")
      : changedTests.length === 0
        ? skip("tests --rerun-each 10", "no new or changed test files")
        : command(
            "tests --rerun-each 10",
            ["bun", "test", "--rerun-each", "10", ...changedTests.map((file) => `./${file}`)],
            {
              note: `${changedTests.length} new/changed test file(s)`,
            },
          ),
  ];
  if (quick) {
    steps.push(skip("rust, design", "--quick: left to pre-push and CI"));
    return steps;
  }
  if (files.some((file) => RUST.test(file))) steps.push(rustSteps());
  if (files.some((file) => file.startsWith("design/"))) steps.push(...(await designSteps(["status:check"])));
  return steps;
}

/** Conventional-commit subjects of this branch (origin/main..HEAD). CI checks the PR range in its own
 * step (BASE_SHA..HEAD_SHA), so the gate skips there; locally it catches what CI would reject. */
function commitMessagesStep(): Step {
  return {
    name: "commit messages",
    async run() {
      if (process.env["CI"] === "true") return { status: "skip", note: "checked by the CI commit-messages step" };
      const base = await run(["git", "merge-base", "origin/main", "HEAD"], {});
      if (base.exitCode !== 0) return { status: "skip", note: "no origin/main to compare against" };
      const range = `${base.output.trim()}..HEAD`;
      const result = await run(["committed", "--config", "committed.toml", range], {});
      if (result.missing)
        return { status: "fail", note: "committed not installed — run `mise install`", output: result.output };
      return { status: result.exitCode === 0 ? "pass" : "fail", note: range, output: result.output };
    },
  };
}

type Group = "ts" | "rust" | "shell" | "workflows" | "design";
const GROUPS: readonly Group[] = ["ts", "rust", "shell", "workflows", "design"];

async function fullSteps(visual: boolean, groups: ReadonlySet<Group>): Promise<Step[]> {
  const packages = await loadWorkspace();
  const playwright = [BIN("playwright"), "test", "-c", "apps/shell/playwright.config.ts"];
  const scrollBudget = "@scroll-budget";
  const all: [Group, Step][] = [
    ["ts", command("format", [BIN("oxfmt"), "--check"])],
    ["ts", command("lint", [BIN("oxlint")])],
    ["ts", command("css-motion", ["bun", "scripts/lint-rules/check-css.ts"])],
    ["ts", typecheckStep(packages.flatMap((pkg) => pkg.tsconfigs))],
    ["ts", command("tests", ["bun", "test"])],
    [
      "ts",
      command("knip", ["bun", "scripts/ratchet/run.ts", "--metric", "knip"], {
        note: "ratchet, baseline in scripts/ratchet",
      }),
    ],
    [
      "ts",
      sequence("ratchets", [
        command("suppressions", ["bun", "scripts/ratchet/run.ts", "--metric", "suppressions"]),
        command("max file lines", ["bun", "scripts/ratchet/run.ts", "--metric", "lines"]),
      ]),
    ],
    ["ts", command("typos", ["typos"])],
    ["ts", commitMessagesStep()],
    [
      "ts",
      sequence("gitleaks", [
        // Current branch history only: lane worktrees share one object store, so a plain `gitleaks git .`
        // also scans sibling branches and one lane's fixtures would fail every other lane's gate.
        command("gitleaks git", [
          "gitleaks",
          "git",
          "--redact",
          "--no-banner",
          "-c",
          ".gitleaks.toml",
          "--log-opts=HEAD",
          ".",
        ]),
        command("gitleaks dir", ["gitleaks", "dir", "--redact", "--no-banner", "-c", ".gitleaks.toml", "."]),
      ]),
    ],
    ["ts", command("boundaries", [BIN("depcruise"), "--config", ".dependency-cruiser.cjs", "apps", "packages"])],
    ["ts", command("openspec", ["openspec", "validate", "--all", "--strict"])],
    // A step's cwd, never `bun --cwd dir run …`: with a space instead of `=`, bun 1.4 prints its
    // usage and exits 0, so the step would pass without running anything.
    ["shell", command("shell build", ["bun", "run", "build"], { cwd: path.join(ROOT, "apps/shell") })],
    ["shell", command("core compile", ["bun", "run", "build"], { cwd: path.join(ROOT, "apps/core") })],
    ["rust", rustSteps()],
    ...(await workflowSteps()).map((step): [Group, Step] => ["workflows", step]),
    ...(await designSteps(["verify"])).map((step): [Group, Step] => ["design", step]),
    ...(visual
      ? [
          [
            "design",
            sequence("visual", [
              ...(await designSteps(["contrast", "screens:baseline"])),
              command("shell:playwright", [...playwright, "--grep-invert", scrollBudget], {
                note: "baseline, contrast, motion, frame, connection",
              }),
              // A sibling WebKit page can delay native scroll delivery beyond the entire
              // frame budget. Run every tagged probe in a fresh, exclusive worker.
              command("shell:scroll", [...playwright, "--grep", scrollBudget, "--workers=1"]),
            ]),
          ] satisfies [Group, Step],
        ]
      : []),
  ];
  return all.filter(([group]) => groups.has(group)).map(([, step]) => step);
}

const mode = process.argv[2];
const visual = process.argv.includes("--visual");
const quick = process.argv.includes("--quick");
const filesFrom = process.argv.find((arg) => arg.startsWith("--files-from="))?.slice("--files-from=".length);
const groupArg = process.argv.find((arg) => arg.startsWith("--group="))?.slice("--group=".length);
const groups = new Set(groupArg === undefined ? GROUPS : GROUPS.filter((group) => groupArg.split(",").includes(group)));
if (mode !== "fast" && mode !== "full") {
  console.error(
    `usage: bun scripts/lib/run-gate.ts fast [--quick] [--files-from=<list>] | full [--visual] [--group=${GROUPS.join(",")}]`,
  );
  process.exit(2);
}
const steps = mode === "fast" ? await fastSteps(quick, filesFrom) : await fullSteps(visual, groups);
process.exit(await runSteps(mode === "fast" ? "check:fast" : "check", steps));
