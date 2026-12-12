import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { contractLayout } from "./real-host-layout.ts";

test("approval evidence lists each permitted CONNECT authority with its port", () => {
  const saved = JSON.parse(readFileSync(new URL("./RUN-ATTESTATION.json", import.meta.url), "utf8"));
  expect(saved.plan.network.allow).toEqual([
    { host: "chatgpt.com", port: 443 },
    { host: "auth.openai.com", port: 443 },
  ]);
});

test("the reviewed profile denies even the pinned process access to owner skills", () => {
  const layout = contractLayout("/workspace", "/owner", "/approved/codex");
  const deny = '(deny file-read* (subpath "/owner/.codex/skills"))';
  expect(layout.profileText.indexOf(deny)).toBeGreaterThan(layout.profileText.indexOf('(subpath "/owner/.codex")'));
});

test("the attested plan chains C7 to the explicit unauthenticated loopback proxy only", () => {
  const layout = contractLayout("/workspace", "/owner", "/approved/codex");
  expect(layout.plan.network).toEqual({
    port: 39877,
    upstream: { host: "127.0.0.1", port: 10080 },
    allow: ["chatgpt.com", "auth.openai.com"],
  });
  expect(layout.profileText).toContain("localhost:39877");
  expect(layout.profileText).not.toContain("10080");
});
