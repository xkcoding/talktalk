import { expect, test } from "bun:test";

import { bindEndpoint, endpointPath, type BindAuthority, type BindIO, type Entry } from "./bind.ts";

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return error instanceof Error ? error.message : "unknown";
  }
  throw new Error("expected rejection");
}

function fixture() {
  let ino = 0;
  const entry = (kind: Entry["kind"], mode = 0o700): Entry => ({ kind, mode, uid: 501, dev: 1, ino: ++ino });
  const entries = new Map<string, Entry>([["/", entry("directory")]]);
  const calls: string[] = [];
  const io: BindIO = {
    entry: (file) => entries.get(file),
    mkdir: (file) => {
      entries.set(file, entry("directory"));
    },
    unlink: (file) => {
      calls.push(`unlink:${file}`);
      entries.delete(file);
    },
    chmod: (file, mode) => {
      const row = entries.get(file);
      if (row) entries.set(file, { ...row, mode });
    },
    restrictive: (body) => {
      calls.push("restrictive");
      return body();
    },
    listen: (file) => {
      calls.push(`listen:${file}`);
      entries.set(file, entry("socket", 0o600));
      return {
        close: () => {
          calls.push("close");
        },
      };
    },
  };
  const authority: BindAuthority = { owns: () => true, stale: () => Promise.resolve(false) };
  const options = { root: "/control", endpoint: "owner" as const, uid: 501, io, authority };
  return { entries, entry, calls, io, authority, options };
}

test.each(["owner", "helper"] as const)(
  "INV-TRANSPORT-001 binds only the protected %s Unix endpoint",
  async (endpoint) => {
    const f = fixture();
    const listener = await bindEndpoint({ ...f.options, endpoint });
    expect(f.calls).toEqual(["restrictive", `listen:${listener.file}`]);
    expect(f.entries.get("/control/run")).toMatchObject({ mode: 0o700 });
    expect(f.entries.get(listener.file)).toMatchObject({ mode: 0o600, uid: 501 });
    listener.close();
    listener.close();
    expect(f.calls.filter((c) => c === "close")).toHaveLength(1);
    expect(f.entries.has(listener.file)).toBe(false);
  },
);

test.each([
  ["/control", "symlink", 501, 0o700],
  ["/control", "directory", 502, 0o700],
  ["/control", "directory", 501, 0o755],
  ["/control/run", "symlink", 501, 0o700],
  ["/control/run/core.sock", "other", 501, 0o600],
  ["/control/run/core.sock", "symlink", 501, 0o600],
  ["/control/run/core.sock", "socket", 502, 0o600],
  ["/control/run/core.sock", "socket", 501, 0o600],
] as const)("refuses unsafe/colliding %s %s uid %i mode %i", async (file, kind, uid, mode) => {
  const f = fixture();
  f.entries.set(file, { ...f.entry(kind, mode), uid });
  expect(await refusal(bindEndpoint(f.options))).toBeDefined();
  expect(f.calls).toEqual([]);
  expect(f.entries.has(file)).toBe(true);
});

test("UTF-8 byte bound and canonical paths are checked before I/O", () => {
  expect(Buffer.byteLength(endpointPath(`/${"a".repeat(88)}`, "owner"))).toBe(103);
  for (const root of [`/${"a".repeat(89)}`, `/${"界".repeat(30)}`, "relative", "/a/../b", "/a\0"])
    expect(() => endpointPath(root, "owner")).toThrow();
});

test("only a still-held singleton plus stale proof permits unlink; replaced inode is never removed", async () => {
  for (const replacement of [false, true]) {
    const f = fixture();
    const file = "/control/run/core.sock";
    f.entries.set(file, f.entry("socket", 0o600));
    f.authority.stale = () => {
      if (replacement) f.entries.set(file, f.entry("socket", 0o600));
      return Promise.resolve(true);
    };
    if (replacement) {
      expect(await refusal(bindEndpoint(f.options))).toBe("endpoint_collision");
      expect(f.calls).toEqual([]);
    } else {
      const bound = await bindEndpoint(f.options);
      expect(f.calls[0]).toBe(`unlink:${file}`);
      f.entries.set(file, f.entry("socket", 0o600));
      bound.close();
      expect(f.entries.has(file)).toBe(true);
    }
  }
});

test("lost authorization and ancestor symlinks fail closed", async () => {
  const f = fixture();
  f.authority.owns = () => false;
  expect(await refusal(bindEndpoint(f.options))).toBe("bind_not_authorized");
  f.authority.owns = () => true;
  f.entries.set("/alias", f.entry("symlink"));
  expect(await refusal(bindEndpoint({ ...f.options, root: "/alias/control" }))).toBe("unsafe_path");
  expect(f.calls).toEqual([]);
});

test("bind failure never opens an alternate listener; unverifiable mode closes the bound socket", async () => {
  const f = fixture();
  f.io.listen = () => {
    throw new Error("private detail");
  };
  expect(await refusal(bindEndpoint(f.options))).toBe("bind_failed");
  expect(f.calls).toEqual(["restrictive"]);
  const g = fixture();
  g.io.chmod = (file) => {
    g.entries.set(file, g.entry("socket", 0o666));
  };
  expect(await refusal(bindEndpoint(g.options))).toBe("unsafe_path");
  expect(g.calls.at(-1)).toBe("close");
});
