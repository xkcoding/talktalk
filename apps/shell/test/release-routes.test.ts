import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const SHELL_DIR = path.resolve(import.meta.dir, "..");
const DIST_DIR = path.join(SHELL_DIR, "dist");

const FORBIDDEN_MARKERS = [
  "StateCatalogue",
  "state-catalogue",
  "catalogue-entity",
  "FrameDemo",
  "__TALKTALK_CONN__",
  "/states",
  "状态目录",
] as const;

function collectFiles(dir: string): string[] {
  const result: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      result.push(...collectFiles(full));
    } else if (/\.(js|mjs|cjs|html|css)$/u.test(entry)) {
      result.push(full);
    }
  }
  return result;
}

function buildReleaseTo(outDir: string): void {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env["VITE_CATALOGUE"];
  const proc = Bun.spawnSync(["bun", "run", "build", "--", "--outDir", outDir], {
    cwd: SHELL_DIR,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`release build failed: ${proc.stderr.toString()}`);
  }
}

describe("release build excludes catalogue and demo routes", () => {
  test("apps/shell/dist contains no catalogue or demo route code or assets", () => {
    let targetDir = DIST_DIR;
    let cleanupDir: string | undefined;
    if (!existsSync(DIST_DIR)) {
      cleanupDir = mkdtempSync(path.join(tmpdir(), "talktalk-release-check-"));
      targetDir = cleanupDir;
      buildReleaseTo(targetDir);
    }

    try {
      const files = collectFiles(targetDir);
      expect(files.length).toBeGreaterThan(0);

      const jsFiles = files.filter((f) => f.endsWith(".js"));
      expect(jsFiles.length).toBeGreaterThan(0);

      const hits: string[] = [];
      for (const file of files) {
        const rel = path.relative(targetDir, file);
        if (rel.toLowerCase().includes("catalogue") || rel.toLowerCase().includes("framedemo")) {
          hits.push(`filename:${rel}`);
        }
        const content = readFileSync(file, "utf8");
        for (const marker of FORBIDDEN_MARKERS) {
          if (content.includes(marker)) {
            hits.push(`${rel}:${marker}`);
          }
        }
      }

      expect(hits).toEqual([]);
    } finally {
      if (cleanupDir !== undefined) {
        rmSync(cleanupDir, { recursive: true, force: true });
      }
    }
  });
});
