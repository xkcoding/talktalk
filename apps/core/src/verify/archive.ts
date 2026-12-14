import { existsSync, lstatSync, readdirSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { digest } from "../dispatch/digest.ts";
import type { Candidate } from "../dispatch/domain/done-guard.ts";
import { run } from "../dispatch/git.ts";
import type { Location } from "../dispatch/rows.ts";
import type { Redactor } from "../secrets/redaction.ts";
import { safeGit } from "./git-safe.ts";
import { parseTasks } from "./tasks-md.ts";

export async function workCommit(lane: Location, candidate: Candidate) {
  const git = safeGit(lane);
  const actual = await digest(lane);
  if (actual.headSha !== candidate.headSha || actual.dirtyDigest !== candidate.dirtyDigest)
    throw Error("Candidate changed");
  const tree = await git.tree(candidate.candidateSha);
  if (tree === (await git.tree(actual.headSha)) && !(await git.status())) return actual.headSha;
  const tip = await git.commitTree(tree, [actual.headSha], "feat: implement " + lane.changeId);
  await git.advance(actual.headSha, tip);
  if (await git.status()) throw Error("Work commit unconfirmed");
  return tip;
}

function sections(text: string) {
  const result = new Map<string, string>();
  for (const m of text.matchAll(/^### Requirement:\s*([^\n]+)\n([\s\S]*?)(?=^#{1,3} |(?![\s\S]))/gm)) {
    const name = m[1]?.trim();
    if (!name || result.has(name)) throw Error("Ambiguous requirement");
    result.set(name, m[2]?.trim() ?? "");
  }
  return result;
}
function applied(delta: string, main: string) {
  const requirements = sections(main);
  let seen = false;
  for (const block of delta.split(/^## /m).slice(1)) {
    const body = sections(block);
    for (const [name, text] of body) {
      seen = true;
      if (block.startsWith("REMOVED Requirements")) {
        if (requirements.has(name)) return false;
      } else if (!/^(ADDED|MODIFIED) Requirements/.test(block) || requirements.get(name) !== text) return false;
    }
    if (block.startsWith("RENAMED Requirements")) {
      for (const m of block.matchAll(
        /FROM:\s*`?### Requirement: ([^`\n]+)`?\s*\n- TO:\s*`?### Requirement: ([^`\n]+)/g,
      )) {
        seen = true;
        if (requirements.has(m[1] ?? "") || !requirements.has(m[2] ?? "")) return false;
      }
    }
  }
  return seen;
}

function regularTree(root: string) {
  if (!lstatSync(root).isDirectory()) throw Error("Unsafe OpenSpec directory");
  const files: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const file = join(root, entry.name);
    if (entry.isDirectory()) files.push(...regularTree(file));
    else if (entry.isFile() && lstatSync(file).nlink === 1) files.push(file);
    else throw Error("Unsafe OpenSpec entry");
  }
  return files;
}

async function inventory(lane: Location, work: string) {
  const git = safeGit(lane);
  const source = "openspec/changes/" + lane.changeId;
  const files = new Map<string, string>();
  for (const entry of (await git.list(work)).split("\0")) {
    if (!entry) continue;
    const [, oid, path] = /^100(?:644|755) blob ([0-9a-f]{40})\t(.+)$/s.exec(entry) ?? [];
    if (!oid || !path) throw Error("Invalid change entry");
    if (path.startsWith(source + "/")) files.set(path.slice(source.length + 1), oid);
  }
  if (!files.size) throw Error("Missing change");
  const deltas = [...files.keys()].filter((path) => /^specs\/[^/]+\/spec\.md$/.test(path));
  return { source, files, deltas };
}

async function expected(lane: Location, work: string) {
  const { source, files, deltas } = await inventory(lane, work);
  const git = safeGit(lane);
  const root = lane.worktreePath;
  regularTree(join(root, "openspec"));
  if (existsSync(join(root, source))) throw Error("Source still exists");
  const prefix = "openspec/changes/archive/";
  const matches = readdirSync(join(root, prefix)).filter((name) =>
    new RegExp("^\\d{4}-\\d{2}-\\d{2}-" + lane.changeId + "$").test(name),
  );
  if (matches.length !== 1) throw Error("Ambiguous archive");
  const archived = prefix + matches[0] + "/";
  const all = regularTree(join(root, archived));
  if (all.length !== files.size) throw Error("Archive inventory mismatch");
  const paths: string[] = [];
  for (const [file, oid] of files) {
    const content = readFileSync(join(root, archived, file));
    const hash = new Bun.CryptoHasher("sha1")
      .update("blob " + content.length + "\0")
      .update(content)
      .digest("hex");
    if (hash !== oid) throw Error("Archive bytes changed");
    paths.push(source + "/" + file, archived + file);
  }
  for (const file of deltas) {
    const path = "openspec/" + file;
    if (!applied(readFileSync(join(root, archived, file), "utf8"), readFileSync(join(root, path), "utf8")))
      throw Error("Delta missing");
    paths.push(path);
  }
  const tasks = files.get("tasks.md");
  const unchecked = tasks
    ? parseTasks(await git.blob(tasks))
        .tasks.filter((t) => !t.checked)
        .map((t) => t.id)
    : [];
  return { paths: paths.toSorted(), unchecked };
}

export async function probeArchive(lane: Location, work: string) {
  const git = safeGit(lane);
  const tip = await git.head();
  if ((await git.parent(tip)) !== work || (await git.status())) throw Error("Archive tip mismatch");
  const { paths, unchecked } = await expected(lane, work);
  const committed = (await git.paths(tip)).split("\0").filter(Boolean).toSorted();
  if (JSON.stringify(paths) !== JSON.stringify(committed)) throw Error("Unexpected archive paths");
  return { tip, unchecked };
}

async function archiveCli(lane: Location, args: string[]) {
  const temp = mkdtempSync(join(tmpdir(), "archive-"));
  try {
    return await run(lane.worktreePath, ["openspec", ...args], { HOME: temp, TMPDIR: temp, OPENSPEC_TELEMETRY: "0" });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export async function archive(lane: Location, work: string, redactor: Redactor, cli: typeof archiveCli = archiveCli) {
  let output = "";
  try {
    const git = safeGit(lane);
    if ((await git.head()) !== work || (await git.status())) throw Error("Worktree changed");
    regularTree(join(lane.worktreePath, "openspec"));
    const { deltas } = await inventory(lane, work);
    const result = await cli(lane, ["archive", lane.changeId, "--yes", ...(deltas.length ? [] : ["--skip-specs"])]);
    output = redactor.text(result.output).slice(-4096);
    if (!result.ok) throw Error("Archive failed");
    const { paths } = await expected(lane, work);
    const changed = (await git.status())
      .split("\0")
      .filter(Boolean)
      .map((row) => row.slice(3))
      .toSorted();
    if (JSON.stringify(paths) !== JSON.stringify(changed) || (await git.head()) !== work)
      throw Error("Unexpected path");
    await git.stage(paths);
    await git.commit("chore: archive " + lane.changeId);
    return { ok: true as const, ...(await probeArchive(lane, work)), output };
  } catch {
    return { ok: false as const, reason: "archive_unconfirmed" as const, output };
  }
}
