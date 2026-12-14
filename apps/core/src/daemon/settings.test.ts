import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { childEnv, readSettings, writeSettings } from "./settings.ts";

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), "settings-"));

test.each([["/usr/bin"], ["/bin", "/usr/bin"]])(
  "INV-DAEMON-003 environment contains only validated values starting at %s",
  (...dirs) => {
    const root = scratch();
    const file = path.join(root, "settings.json");
    const prior = childEnv(readSettings(root));
    const inode = fs.statSync(file).ino;
    const http = "http://localhost:8080",
      https = "https://localhost:8443";
    writeSettings(root, { path: dirs, proxy: { http, https, noProxy: ["localhost", "example.org"] } });
    expect(fs.statSync(file).ino).not.toBe(inode);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(childEnv(readSettings(root))).toEqual({
      PATH: dirs.join(":"),
      HTTP_PROXY: http,
      http_proxy: http,
      HTTPS_PROXY: https,
      https_proxy: https,
      NO_PROXY: "localhost,example.org",
      no_proxy: "localhost,example.org",
    });
    expect(prior).toEqual({ PATH: "/usr/bin:/bin" });
    fs.chmodSync(file, 0o644);
    expect(() => readSettings(root)).toThrow("settings");
  },
);
test("INV-DAEMON-003 invalid directories leave the file untouched", () => {
  const root = scratch();
  const unsafe = scratch();
  fs.chmodSync(unsafe, 0o777);
  const original = readSettings(root);
  for (const dir of [
    "bin",
    "/usr/../bin",
    path.join(root, "absent"),
    path.join(root, "settings.json"),
    unsafe,
    "/bin:/usr/bin",
  ]) {
    expect(() => writeSettings(root, { path: [dir], proxy: {} })).toThrow(dir);
    expect(readSettings(root)).toEqual(original);
  }
});
test.each(["invalid", "http://person@localhost", "http://person:example@localhost", "http://localhost/?private"])(
  "INV-DAEMON-003 rejects unsafe proxy %# without echo",
  (http) => {
    const root = scratch();
    const original = readSettings(root);
    expect(() => writeSettings(root, { ...original, proxy: { http } })).toThrow(
      expect.objectContaining({
        code: "invalid_args",
        details: { field: "proxy" },
        message: expect.stringContaining("Keychain"),
      }),
    );
    expect(readSettings(root)).toEqual(original);
  },
);
