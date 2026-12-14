import type { Gh } from "./push-pr.ts";
export function fakeGh(tip: string) {
  const calls: string[][] = [];
  const pr = {
    number: 7,
    state: "OPEN",
    headRefOid: tip,
    headRefName: "change/example",
    baseRefName: "main",
    isCrossRepository: false,
  };
  const items: (typeof pr)[] = [];
  const gh: Gh = async (args) => {
    calls.push(args);
    if (args[1] === "list") return JSON.stringify(items);
    if (args[1] === "create") {
      items.push(pr);
      return "";
    }
    if (args[1] === "edit") return "";
    throw Error("Unexpected gh command");
  };
  return { calls, pr, items, gh };
}
