import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import { readFileSet } from "./read-file-set.ts";
import {
  checkSchema,
  digest,
  GENERATOR_ARGUMENTS,
  readManifest,
  SchemaCheckError,
  type GeneratedFiles,
} from "./schema.ts";

export async function readGenerated(root: string): Promise<GeneratedFiles> {
  const names: string[] = [];
  async function visit(relative: string): Promise<void> {
    const directory = join(root, relative);
    if (!(await lstat(directory)).isDirectory()) throw new SchemaCheckError("schema_directory_invalid");
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const name = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) await visit(name);
      else if (entry.isFile()) names.push(name);
      else throw new SchemaCheckError("schema_special_file_refused");
    }
  }
  await visit("");
  return readFileSet(names, (name) => readFile(join(root, name)));
}

/** Run only from an explicitly supplied executable; never discover, download or install a CLI. */
export async function checkDrift(args: readonly string[]): Promise<void> {
  if (
    (args.length !== 3 && !(args.length === 4 && args[3] === "--generation-only")) ||
    args[0] !== "--check" ||
    args[1] !== "--binary" ||
    !args[2] ||
    !isAbsolute(args[2])
  ) {
    throw new SchemaCheckError("schema_explicit_binary_required");
  }
  const binary = await realpath(args[2]);
  const root = import.meta.dir;
  const pin = (await readFile(join(root, "CODEX_VERSION"), "utf8")).trim();
  const manifest = readManifest(JSON.parse(await readFile(join(root, "generator-manifest.json"), "utf8")), pin);
  const expected = await readGenerated(join(root, "generated"));
  // All temporary writes stay inside this adapter directory and are removed even on failure.
  const scratchRoot = join(root, "node_modules");
  await mkdir(scratchRoot, { recursive: true });
  const workspace = await mkdtemp(join(scratchRoot, ".schema-check-"));
  const env = { PATH: "/usr/bin:/bin", HOME: workspace, TMPDIR: workspace };
  async function execute(argv: readonly string[]): Promise<string> {
    const result = Bun.spawnSync([binary, ...argv], {
      cwd: workspace,
      env,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (result.exitCode !== 0) throw new SchemaCheckError("schema_generator_failed");
    return result.stdout.toString();
  }
  try {
    const differences = await checkSchema(pin, manifest, expected, {
      // Generation-only approval attests the pin via the owner-approved executable digest.
      // Hash verification in checkSchema still runs before the only permitted subcommand.
      version: () => (args[3] === "--generation-only" ? Promise.resolve(pin) : execute(["--version"])),
      binaryDigest: async () => digest(await readFile(binary)),
      generate: async () => {
        const output = join(workspace, "generated");
        await execute(GENERATOR_ARGUMENTS.map((argument) => (argument === "<output>" ? output : argument)));
        return readGenerated(output);
      },
    });
    if (differences.length !== 0) {
      // Report counts, never arbitrary generator filenames/content.
      for (const kind of ["added", "changed", "deleted"] as const) {
        console.error(`${kind}: ${differences.filter((difference) => difference.kind === kind).length}`);
      }
      throw new SchemaCheckError("schema_drift");
    }
    console.log(`PASS: ${pin}; ${expected.size} generated files; zero drift`);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    await checkDrift(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof SchemaCheckError ? error.message : "schema_check_failed");
    process.exitCode = 1;
  }
}
