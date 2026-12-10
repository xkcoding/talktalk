// Temp HOME / TMPDIR: tests never see the owner's home directory.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { patchFunction, replaceBuiltin } from "./replace-module.ts";

export interface IsolatedHome {
  readonly home: string;
  readonly tmp: string;
}

export function isolateHome(root: string): IsolatedHome {
  const home = path.join(root, "home");
  const tmp = path.join(root, "tmp");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(tmp, { recursive: true });

  Object.assign(process.env, {
    HOME: home,
    TMPDIR: tmp,
    USERPROFILE: home,
    XDG_CACHE_HOME: path.join(home, ".cache"),
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    XDG_STATE_HOME: path.join(home, ".local", "state"),
  });
  patchFunction(os, "homedir", () => () => home);
  patchFunction(os, "tmpdir", () => () => tmp);
  replaceBuiltin(["node:os", "os"], os);
  return { home, tmp };
}
