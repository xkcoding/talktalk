import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { endpointPath } from "./bind.ts";
import { nativeListener } from "./listener-native.ts";
import { nativeProbe } from "./testing/probe.ts";
import { creationProbe, withSocketBases, withSocketEnvironment } from "./testing/socket-bases.ts";
import { socketRoot, withSocketRoot } from "./testing/socket-root.ts";

const unused = () => {};

test.each([".tp", ".tp12345", ".tp1234567", ".tpabcd-1", ".tpéabcd1", ".tp123456\n"])(
  "LOW-2 probe rejects malformed marker %j before dispatch",
  async (name) => {
    const root = path.join(tmpdir(), name);
    const refused = await nativeProbe(root, "guard-check");
    expect(refused.exit).not.toBe(0);
    expect(refused.stderr).toContain("AssertionError");
    expect(existsSync(root)).toBe(false);
  },
);

test.each(["override", "temp"])("LOW-1 private scratch follows the %s base and is removed", async (choice) => {
  const override = choice === "override" ? path.dirname(tmpdir()) : "";
  const parent = realpathSync(override || tmpdir());
  let scratch = "";
  await withSocketEnvironment(override, () =>
    withSocketBases((base) => {
      scratch = path.dirname(base(Buffer.byteLength(parent) + 40));
      expect(path.dirname(scratch)).toBe(parent);
      expect(statSync(scratch).mode & 0o777).toBe(0o700);
    }),
  );
  expect(existsSync(scratch)).toBe(false);
});

test.each([".", "../x", path.join(tmpdir(), "missing"), import.meta.path])(
  "MED-2 rejects invalid TT_TEST_SOCKET_ROOT %s before creation",
  async (value) => {
    const { attempts, mkdtemp } = creationProbe();
    await withSocketEnvironment(value, () => {
      expect(() => socketRoot({ fallbacks: ["/fallback"], mkdtemp })).toThrow("TT_TEST_SOCKET_ROOT");
    });
    expect(attempts).toEqual([]);
  },
);

test("MED-2 reports explicit creation failure without trying the next base", async () => {
  await withSocketBases((base) => {
    const override = base(77);
    const { attempts, mkdtemp } = creationProbe();
    const allocate = () => socketRoot({ override, fallbacks: [base(76)], mkdtemp });
    expect(allocate).toThrow(/TT_TEST_SOCKET_ROOT.*EPERM/);
    expect(attempts).toEqual([override]);
  });
});

test("MED-2 empty TT_TEST_SOCKET_ROOT uses the first fallback", async () => {
  await withSocketBases(async (base) => {
    const isolated = base(76);
    await withSocketEnvironment("", () => {
      const root = socketRoot({ fallbacks: [isolated] });
      try {
        expect(path.dirname(root)).toBe(isolated);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });
});

test.each(["no arguments", "fallbacks only"])("MED-1 honours TT_TEST_SOCKET_ROOT with %s", async (mode) => {
  await withSocketBases(async (base) => {
    const requested = base(77);
    await withSocketEnvironment(requested, () => {
      const root = mode === "no arguments" ? socketRoot() : socketRoot({ fallbacks: [base(76)] });
      try {
        expect(path.dirname(root)).toBe(requested);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });
});

test("MED-1 tries environment, isolated temp and system temp in order", async () => {
  await withSocketBases(async (base) => {
    const requested = base(79);
    const seen: string[] = [];
    const realpath = (dir: string) => {
      seen.push(dir);
      return requested;
    };
    await withSocketEnvironment(requested, () => {
      expect(() => socketRoot({ realpath })).toThrow("no socket root");
    });
    expect(seen).toEqual([requested, tmpdir(), "/private/tmp"]);
  });
});

test("INV-TRANSPORT-001 checks the resolved 71-byte directory even when its alias is too long", async () => {
  await withSocketBases((base) => {
    const resolved = base(71);
    const alias = "/" + "b".repeat(80);
    const root = socketRoot({
      override: alias,
      fallbacks: [],
      realpath: (dir) => (dir === alias ? resolved : dir),
      mkdtemp: (prefix) => prefix + "123456",
    });
    expect(root).toBe(path.join(resolved, ".tp123456"));
  });
});

test("INV-TRANSPORT-001 native server runs from a 71-byte requested base and refuses an unmarked root", async () => {
  await withSocketBases(async (base) => {
    const override = base(71);
    await withSocketRoot(
      async (root) => {
        expect(path.dirname(root)).toBe(override);
        expect(Buffer.byteLength(endpointPath(root, "helper"))).toBe(96);
        expect(statSync(root).mode & 0o777).toBe(0o700);
        if (process.platform !== "darwin") {
          expect(() => nativeListener("unused", unused, unused)).toThrow("unsupported_listener");
          return;
        }
        const child = await nativeProbe(root, "server", override);
        expect(child).toEqual({ exit: 0, stderr: "", stdout: "native-check: PASS" });
        const unmarked = base(77);
        const refused = await nativeProbe(unmarked, "server", override);
        expect(refused.exit).not.toBe(0);
        expect(refused.stderr).toContain("AssertionError");
        expect(readdirSync(unmarked)).toEqual([]);
      },
      { override, fallbacks: [base(76)] },
    );
  });
}, 30_000);

test.each([
  [78, "ascii"],
  [79, "ascii"],
  [79, "界"],
] as const)("INV-TRANSPORT-001 socket placement for a %i-byte %s base", async (bytes, label) => {
  await withSocketBases(async (base) => {
    const override = base(bytes, label);
    const isolated = base(75);
    const fallbacks = [isolated, base(74)];
    await withSocketRoot(
      (root) => {
        expect(path.basename(root)).toMatch(/^\.tp.{6}$/);
        expect(path.dirname(root)).toBe(bytes === 78 ? override : isolated);
        if (bytes === 78) expect(Buffer.byteLength(endpointPath(root, "helper"))).toBe(103);
      },
      { override, fallbacks },
    );
  });
});

test("INV-TRANSPORT-001 tries the system base after creation and resolution failures", async () => {
  await withSocketBases(async (base) => {
    const override = base(79);
    const denied = base(75);
    const system = base(74);
    const { attempts, mkdtemp } = creationProbe(system);
    const missing = path.join(override, "missing");
    const options = { override, fallbacks: [missing, denied, system], mkdtemp };
    await withSocketRoot((root) => expect(path.dirname(root)).toBe(system), options);
    expect(attempts).toEqual([denied, system]);
  });
});

test("INV-TRANSPORT-001 unset override ignores cwd and cleans up even after scenario failure", async () => {
  await withSocketBases(async (base) => {
    const isolated = base(76);
    const seen: string[] = [];
    const realpath = (dir: string) => {
      seen.push(dir);
      return dir;
    };
    const options = { override: undefined, fallbacks: [isolated, base(74)], realpath };
    let previous: string | undefined;
    const fail = (root: string) => {
      expect(path.dirname(root)).toBe(isolated);
      previous = root;
      throw new Error("scenario failed");
    };
    await assert.rejects(withSocketRoot(fail, options), /scenario failed/);
    expect(readdirSync(isolated)).toEqual([]);
    await withSocketRoot((root) => expect(root).not.toBe(previous), options);
    expect(seen).toEqual([isolated, isolated]);
  });
});

test("INV-TRANSPORT-001 lists each rejection before creating a root or starting a probe", async () => {
  await withSocketBases((base) => {
    const long = base(79);
    const { attempts, mkdtemp } = creationProbe();
    const fallbacks = ["/isolated", "/system"];
    const allocate = () => socketRoot({ override: long, fallbacks, realpath: (dir) => dir, mkdtemp });
    expect(allocate).toThrow(`${long} (104 bytes) | /isolated (EPERM) | /system (EPERM)`);
    expect(attempts).toEqual(["/isolated", "/system"]);
  });
});
