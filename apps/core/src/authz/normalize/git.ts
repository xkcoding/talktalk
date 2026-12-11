// Git helpers (cross-review round 2 N1): repository configuration can make any git invocation run a
// program — diff.external, diff/merge drivers, textconv, filters, core.fsmonitor, pagers, aliases,
// includes. When the repository's config declares one, or a .gitattributes names a filter or driver,
// or the config cannot be read and parsed completely, every git invocation is an interpreter without a
// digest, so it goes to the owner. Read through the FsPort; nothing is executed. The lane's global git
// config (its HOME) is set by the lane host, not read here.
import { inside } from "../paths.ts";
import { canonical, type NormalizeContext } from "./fs.ts";

export type GitHelpers = "none" | "helpers" | "unreadable";

const HELPER_KEY =
  /^(diff\.external|diff\..+\.(command|textconv)|merge\..+\.driver|filter\..+|core\.(fsmonitor|pager|sshcommand|editor|askpass|hookspath|gitproxy|alternaterefscommand)|pager\..+|alias\..+|include\.path|includeif\..+|credential\..*helper|gpg\..*program|sequence\.editor|interactive\.difffilter|uploadpack\..+|receivepack\..+)$/;
const ATTRIBUTE_DRIVER = /(^|\s)-?!?(filter|diff|merge|textconv)(=|\s|$)/m;

const text = (path: string, ctx: NormalizeContext): string | undefined => {
  const content = ctx.fs.readFile(path);
  return content === undefined ? undefined : new TextDecoder().decode(content);
};

/** Every `section.sub.key` in a git config file, lowercased; `undefined` if a line does not parse. */
export function configKeys(config: string): string[] | undefined {
  const keys: string[] = [];
  let section: string | undefined;
  for (const raw of config.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.endsWith("\\")) return undefined; // continuation lines are not parsed
    const header = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\](.*)$/.exec(line);
    if (header !== null) {
      const rest = (header[3] ?? "").trim();
      if (rest !== "" && !rest.startsWith("#") && !rest.startsWith(";")) return undefined;
      section = header[2] === undefined ? header[1] : `${header[1]}.${header[2]}`;
      continue;
    }
    const entry = /^([A-Za-z][A-Za-z0-9-]*)\s*(=.*)?$/.exec(line);
    if (entry === null || section === undefined) return undefined;
    keys.push(`${section}.${entry[1]}`.toLowerCase());
  }
  return keys;
}

/** The git dir and the config files that apply to it, or `undefined` if they cannot be located. */
function configFiles(
  cwd: string,
  ctx: NormalizeContext,
): { required: string[]; optional: string[]; gitDir: string } | undefined {
  for (let dir = cwd; inside(dir, ctx.worktree); dir = dir.slice(0, dir.lastIndexOf("/")) || "/") {
    const dotGit = `${dir}/.git`;
    if (ctx.fs.realpath(dotGit) === undefined) {
      if (dir === ctx.worktree) return undefined;
      continue;
    }
    const pointer = text(dotGit, ctx);
    if (pointer === undefined)
      return { required: [`${dotGit}/config`], optional: [`${dotGit}/config.worktree`], gitDir: dotGit };
    const match = /^gitdir:\s*(.+)$/m.exec(pointer);
    if (match?.[1] === undefined) return undefined;
    const gitDir = canonical(match[1].trim(), dir, ctx.fs);
    const common = text(`${gitDir}/commondir`, ctx);
    const commonDir = common === undefined ? gitDir : canonical(common.trim(), gitDir, ctx.fs);
    return { required: [`${commonDir}/config`], optional: [`${gitDir}/config.worktree`], gitDir: commonDir };
  }
  return undefined;
}

/** Attribute files git reads for paths under cwd that can name a driver: worktree root to cwd, and info/attributes. */
function attributeFiles(cwd: string, ctx: NormalizeContext, gitDir: string): string[] {
  const files = [`${gitDir}/info/attributes`];
  for (let dir = cwd; inside(dir, ctx.worktree); dir = dir.slice(0, dir.lastIndexOf("/")) || "/") {
    files.push(`${dir}/.gitattributes`);
    if (dir === ctx.worktree) break;
  }
  return files;
}

export function gitHelpers(cwd: string, ctx: NormalizeContext): GitHelpers {
  try {
    const located = configFiles(cwd, ctx);
    if (located === undefined) return "unreadable";
    for (const file of located.required) {
      const keys = text(file, ctx);
      if (keys === undefined) return "unreadable";
      const parsed = configKeys(keys);
      if (parsed === undefined) return "unreadable";
      if (parsed.some((key) => HELPER_KEY.test(key))) return "helpers";
    }
    for (const file of located.optional) {
      const config = text(file, ctx);
      if (config === undefined) continue;
      const parsed = configKeys(config);
      if (parsed === undefined) return "unreadable";
      if (parsed.some((key) => HELPER_KEY.test(key))) return "helpers";
    }
    for (const file of attributeFiles(cwd, ctx, located.gitDir)) {
      const attributes = text(file, ctx);
      if (attributes !== undefined && ATTRIBUTE_DRIVER.test(attributes)) return "helpers";
    }
    return "none";
  } catch {
    return "unreadable";
  }
}
