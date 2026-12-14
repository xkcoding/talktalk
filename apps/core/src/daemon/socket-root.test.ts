import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { endpointPath } from "../transport/bind.ts";
import { shortRoot } from "./service-fixture.ts";

test("prefer a usable override and skip missing, unwritable and overlong socket bases", () => {
  const base = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), ".daemon-"));
  try {
    // 79 bytes plus /.dmXXXXXX/run/core.sock fits exactly. One more UTF-8 byte must fall back.
    const limit = path.join(base, "x".repeat(78 - Buffer.byteLength(base)));
    const long = limit.slice(0, -1) + "é";
    const file = path.join(base, "file");
    const alias = path.join(base, "alias");
    fs.mkdirSync(limit);
    fs.mkdirSync(long);
    fs.writeFileSync(file, "");
    fs.symlinkSync(limit, alias);
    for (const preferred of [alias, long, file, path.join(base, "missing")]) {
      const root = shortRoot(preferred, [base]);
      try {
        expect(path.dirname(root)).toBe(preferred === alias ? limit : base);
        expect(fs.statSync(root).mode & 0o777).toBe(0o700);
        const bytes = Buffer.byteLength(endpointPath(root, "owner"));
        if (preferred === alias) expect(bytes).toBe(103);
        else expect(bytes).toBeLessThan(104);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
    expect(() => shortRoot(long, [file])).toThrow(/104 bytes.*ENOTDIR/);
    expect(fs.readdirSync(long)).toEqual([]);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
