import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { CLIENT_METHODS } from "./envelope.ts";

// Read the checked-in pin only. The review inventory must classify each name exactly once.
const audit = readFileSync(new URL("./CONTRACT-FRAMES.md", import.meta.url), "utf8");
const names = (category: string) =>
  audit
    .split("\n")
    .map((line) => line.split("|"))
    .filter((cells) => cells[1]?.trim() === category)
    .flatMap((cells) => cells[2]!.trim().split(/\s+/u))
    .toSorted();

test.each([
  ["Notice", "ServerNotification", "method"],
  ["Request", "ServerRequest", "method"],
  ["Item", "v2/ThreadItem", "type"],
])("contract audit covers every pinned %s exactly once", (category, file, key) => {
  const generated = readFileSync(new URL("./generated/" + file + ".ts", import.meta.url), "utf8");
  const fields = [...generated.matchAll(/"(method|type)": "([^"]+)"/gu)].filter((match) => match[1] === key);
  expect(fields.length).toBeGreaterThan(0);
  expect(names(category)).toEqual(fields.map((match) => match[2]!).toSorted());
});

test("contract audit covers replies to every operational RPC, handshake and provider probe", () => {
  expect(names("Reply")).toEqual([...CLIENT_METHODS, "initialize", "config/read"].toSorted());
});
