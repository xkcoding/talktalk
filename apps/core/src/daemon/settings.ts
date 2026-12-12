import fs from "node:fs";
import path from "node:path";

import { errorFrom, isPlainObject, ProxySettings, s, type Infer } from "@talktalk/protocol";

const schema = s.object({
  path: s.array(s.string({ min: 1, max: 1024 }), { min: 1, max: 64 }),
  proxy: ProxySettings,
});
type Settings = Infer<typeof schema>;

function invalid(field: string): never {
  const message = field.startsWith("proxy") ? "Invalid proxy. Store credentials in the Keychain." : "Invalid " + field;
  throw Object.assign(new Error(message), errorFrom("invalid_args", message, { details: { field } }));
}

export function validate(input: unknown): Settings {
  return parse(input);
}

function parse(input: unknown, skip?: (dir: string) => void): Settings {
  if (!isPlainObject(input) || Object.keys(input).some((key) => key !== "path" && key !== "proxy")) invalid("settings");
  const decoded = schema.decode(input);
  if (!decoded.ok) invalid(decoded.path.startsWith("proxy") ? "proxy" : decoded.path);
  const settings = decoded.value;
  const usable: string[] = [];
  for (const [i, dir] of settings.path.entries()) {
    const field = `path[${i}] (${dir})`;
    if (!path.isAbsolute(dir) || dir.split("/").includes("..") || dir.includes("\0") || /[:\r\n]/.test(dir))
      invalid(field);
    let info;
    try {
      info = fs.statSync(dir);
    } catch {
      info = undefined;
    }
    if (!info?.isDirectory() || (info.mode & 2) !== 0) {
      if (!skip) invalid(field);
      skip(dir);
    } else usable.push(dir);
  }
  const { http, https, noProxy } = settings.proxy;
  for (const url of [http, https]) {
    if (url !== undefined && (!/^(?:https?|socks5h?):\/\/[^\s@/?#\\]+\/?$/i.test(url) || !new URL(url).hostname))
      invalid("proxy");
  }
  if (noProxy?.some((item) => item.includes("\0") || /[\s@,]/.test(item))) invalid("proxy");
  // Never produce an empty PATH, which can search the working directory.
  return { path: usable.length ? usable : ["/usr/bin", "/bin"], proxy: settings.proxy };
}

export function childEnv(settings: Settings): Record<string, string> {
  const { path: dirs, proxy } = parse(settings, () => undefined);
  const env: Record<string, string> = { PATH: dirs.join(":") };
  for (const [key, value] of Object.entries({
    HTTP_PROXY: proxy.http,
    HTTPS_PROXY: proxy.https,
    NO_PROXY: proxy.noProxy?.join(","),
  })) {
    if (value !== undefined && value !== "") {
      env[key] = value;
      env[key.toLowerCase()] = value;
    }
  }
  return env;
}

export function writeSettings(root: string, input: unknown): Settings {
  const settings = validate(input);
  const file = path.join(root, "settings.json");
  const temp = file + "." + process.pid + ".tmp";
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    try {
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, JSON.stringify(settings) + "\n");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, file);
    return settings;
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

export function savedSettings(root: string): unknown {
  const file = path.join(root, "settings.json");
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info) return writeSettings(root, { path: ["/usr/bin", "/bin"], proxy: {} });
  if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o7777) !== 0o600)
    invalid("settings");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function readSettings(root: string, warn: (entry: string) => void = () => undefined): Settings {
  return parse(savedSettings(root), warn);
}
