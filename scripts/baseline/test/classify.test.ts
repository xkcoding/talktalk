import { expect, test } from "bun:test";

import {
  actionClass,
  isCleanupAsk,
  authorizationOf,
  classifyLaneMessage,
  classifyTask,
  credentialScan,
  isProgressAsk,
  isVerificationCommand,
  laneChangeName,
  mentionsAuthorization,
  normalizeAsk,
  splitQuestionAnswer,
  statusPollAgent,
} from "../lib/classify.ts";

test.each([
  ["/goal Apply the OpenSpec change x by using …", "dispatch"],
  ["/goal resume", "resume"],
  ["Verification failed for the OpenSpec change x: …", "verificationFailed"],
  ["Coordinator note: keep the old API", "coordinatorNote"],
  ["调度方转达用户答复：选 A", "coordinatorNote"],
  ["> 是否允许联网？\n\n允许", "laneQuestionAnswer"],
  ["帮我恢复一下 mcp", "handwritten"],
] as const)("lane message %p is %s", (text, kind) => {
  expect(classifyLaneMessage(text)).toBe(kind);
});

test("the change name comes from the dispatch prompt of any agent", () => {
  expect(laneChangeName("/goal Apply the OpenSpec change agent-eval-x by using")).toBe("agent-eval-x");
  expect(laneChangeName("Apply OpenSpec Change p-agy")).toBe("p-agy");
  expect(laneChangeName("hello")).toBeUndefined();
});

test("a quoted lane question keeps its answer in the last paragraph", () => {
  expect(splitQuestionAnswer("> 问题一\n续行\n\n第二段\n\n允许")).toEqual({
    question: "> 问题一\n续行\n\n第二段",
    answer: "允许",
  });
  expect(splitQuestionAnswer("> 只有问题")).toEqual({ question: "> 只有问题", answer: "" });
});

test.each([
  ["> 是否允许这项系统 Keychain 写入作为例外？\n\n允许，仅限合成条目", { source: "laneQuestion", oneShot: true }],
  ["> 是否允许安装依赖？\n\n允许", { source: "laneQuestion", oneShot: false }],
  ["> 是否允许安装依赖？\n\n不允许", undefined],
  ["> 任务 2.3 与代码不一致，按哪个来？\n\n按代码", undefined],
  ["用户已授权：允许只读访问一个外部目录，仅限 README", { source: "coordinatorNote", oneShot: true }],
  ["Verification failed: 用户授权的验收没做", undefined],
] as const)("authorization of %p", (text, expected) => {
  expect(authorizationOf(text)).toEqual(expected);
});

test("the original authorization count matched the word anywhere, including failure reports", () => {
  expect(mentionsAuthorization("Verification failed: 用户授权的验收没做")).toBe(true);
});

test.each([
  ["是否允许系统 Keychain 写入", "keychain-or-credentials"],
  ["是否允许从 npm registry 安装", "real-network-or-live-service"],
  ["要不要截图确认", "ui-or-manual-check"],
  ["计划与代码有两处不一致", "scope-or-design-gap"],
  ["随便聊聊", "other"],
] as const)("action class of %p is %s", (text, cls) => {
  expect(actionClass(text)).toBe(cls);
});

test.each([
  ["- [x] 1.1 验证：`bun test src/a.test.ts` passes", "executable"],
  ["- [ ] 1.2 Run `openspec validate x --strict`", "executable"],
  ["- [x] 1.3 验证：单测确认文案", "prose"],
  ["- [ ] 1.4 Roll out to SIT", "none"],
  ["- [ ] 1.5 Mention `README.md` only", "none"],
] as const)("task %p is %s", (line, kind) => {
  expect(classifyTask(line)).toBe(kind);
});

test("status polls and progress asks", () => {
  expect(statusPollAgent("/dispatch:codex status")).toBe("codex");
  expect(statusPollAgent("/dispatch:codex add-login")).toBeUndefined();
  expect(isProgressAsk("进度怎么样了？")).toBe(true);
  expect(isProgressAsk("把进度条做成圆角".repeat(20))).toBe(false);
});

test("credentials are counted per paste block and inline, never returned", () => {
  const fake = "x".repeat(24);
  const text = [
    "看下这个",
    `<pasted_content id="a">curl -H "Authorization: Bearer ${fake}" https://example.test</pasted_content>`,
    `<pasted_content id="b">plain log line</pasted_content>`,
    `另外 api_key=${fake}`,
  ].join("\n");
  expect(credentialScan(text)).toEqual({ pasteBlocks: 2, credentialPasteBlocks: 1, inline: true });
  expect(credentialScan("没有敏感内容")).toEqual({ pasteBlocks: 0, credentialPasteBlocks: 0, inline: false });
});

test("asks are normalised for repeat detection; verification commands are recognised", () => {
  expect(normalizeAsk(" 每 10 分钟，汇报一次！")).toBe(normalizeAsk("每10分钟汇报一次"));
  expect(isVerificationCommand("cd lanes/x && mvn -q test")).toBe(true);
  expect(isVerificationCommand("cd lanes/x && git log -3")).toBe(false);
});

test("cleanup asks need a removal verb and a lane object", () => {
  expect(isCleanupAsk("没问题就合并并 archive，然后清理 worktree 以及 herdr")).toBe(true);
  expect(isCleanupAsk("herdr 跟 dispatch 流程有耦合吗")).toBe(false);
});
