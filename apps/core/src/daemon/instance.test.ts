import { test, expect } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { shortRoot } from "./service-fixture.ts";

function attempt(root: string) {
  const cmd = [
    process.execPath,
    "-e",
    `
    import {acquire} from "${import.meta.resolveSync("./instance.ts")}";
    import {bindEndpoint} from "${import.meta.resolveSync("../transport/bind.ts")}";
    import {nativeBindIO} from "${import.meta.resolveSync("../transport/bind-native.ts")}";
    import net from "node:net";
    const root=process.argv.at(-1);
    const authority=acquire(root);
    if("running" in authority){console.log("lost "+authority.running);process.exit(0);}
    const io=nativeBindIO(file=>net.createServer().listen(file));
    const server=await bindEndpoint({root,endpoint:"owner",authority,io,uid:process.getuid()});
    authority.remember();
    console.log("won");
    await Bun.stdin.text();
    server.close();authority.close();
  `,
    root,
  ];
  const child = Bun.spawn(cmd, { env: { ...process.env }, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  const ready = child.stdout
    .getReader()
    .read()
    .then(({ value }) => new TextDecoder().decode(value).trim());
  return { child, ready };
}

export async function race() {
  const root = shortRoot();
  const pair = [attempt(root), attempt(root)];
  try {
    const results = await Promise.all(pair.map((p) => p.ready));
    const winner = pair[results.indexOf("won")];
    if (!winner) throw new Error(JSON.stringify(results));
    for (const p of pair) if (p !== winner && (await p.child.exited) !== 0) throw new Error("loser exit");
    return { root, winner, count: results.filter((x) => x === "won").length };
  } catch (error) {
    for (const p of pair) p.child.kill();
    await Promise.all(pair.map((p) => p.child.exited));
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
}
test("INV-DAEMON-002 two concurrent starts, manual run and crashed instance", async () => {
  const { root, winner, count } = await race();
  try {
    expect(count).toBe(1);
    const socket = path.join(root, "run/core.sock");
    const original = fs.lstatSync(socket);
    const manual = attempt(root);
    expect(await manual.ready).toBe("lost " + winner.child.pid);
    expect(await manual.child.exited).toBe(0);
    expect(fs.lstatSync(socket).ino).toBe(original.ino);
    winner.child.kill("SIGKILL");
    await winner.child.exited;
    expect(fs.lstatSync(socket).isSocket()).toBe(true);
    const next = attempt(root);
    try {
      expect(await next.ready).toBe("won");
      await next.child.stdin.end();
      expect(await next.child.exited).toBe(0);
    } finally {
      next.child.kill();
    }
  } finally {
    winner.child.kill();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
