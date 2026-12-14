import { readFileSync } from "node:fs";
import { join } from "node:path";

import { s } from "@talktalk/protocol";

import { Redactor } from "../../secrets/redaction.ts";
import { planChecks, project } from "../checklist.ts";
import { attempts } from "../classify.ts";
import { defaultsFor } from "../default-checks.ts";
import { tamper, type Flag } from "../tamper.ts";

const labels: Record<string, string> = {
  verification_command_changed: "验证命令已变更或任务已删除",
  new_test_files: "新增测试文件，请核对测试内容",
  tests_weakened: "测试已删除或跳过",
  ticked_without_evidence: "已勾选但缺少通过证据",
  unchecked_tasks: "仍未勾选",
  outside_worktree: "工作区外有变更",
  diff_unavailable: "差异过大，部分检查标记无法生成",
  secret_in_diff: "差异中检测到敏感信息",
  trust_configuration_changed: "信任配置已变更",
  check_definition_changed: "检查配置已变更",
  ignored_files_reused: "复用了被忽略的缓存文件",
};
function visible(line: string) {
  return line.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) =>
    c === "\r" ? "\\r" : "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}
export function flagLine(flag: Flag) {
  const subject = flag.taskId ? "任务 " + flag.taskId : flag.path + ":" + flag.line;
  return visible("□ " + subject + " " + (labels[flag.kind] ?? flag.kind));
}

const recording = s.object({ tasks: s.string({ max: 10000 }), command: s.string({ max: 1000 }), exit: s.literal(0) });
export async function replay(dir: string) {
  const decoded = recording.decode(JSON.parse(readFileSync(join(dir, "verification.json"), "utf8")));
  if (!decoded.ok) throw Error("Expected recorded verification");
  const { tasks, command, exit } = decoded.value;
  const candidate = tasks.replace("- [ ]", "- [x]");
  const plan = planChecks(tasks, candidate, defaultsFor([], "repo", "example", []));
  if (plan.commands.length !== 1 || plan.commands[0] !== command) throw Error("Unexpected recording");
  const verdict = await attempts(async () => [
    { command, exit, output: "result", phase: "check", durationMs: 0, denials: 0, timedOut: false },
  ]);
  const { passed } = project(plan, verdict);
  const flags = tamper({ path: "tasks.md", tasks: plan.tasks, passed, files: [], redactor: new Redactor() });
  const { checklist: c } = project(plan, verdict, flags);
  const lines = ["模拟验收 · 录制回放", "机器已检查 " + c.machineChecked + "/" + c.total];
  for (const row of c.rows)
    if (row.status === "passed") lines.push(row.task.id + " 通过 · " + row.task.commands.join(", "));
  lines.push("未机器检查 " + c.unchecked.length + " 项 · 需要你核对");
  for (const { status, task } of c.rows)
    if (c.unchecked.includes(task.id)) {
      const reason =
        task.kind === "manual" ? "手动检查" : status === "external_not_run" ? "外部命令未运行" : "没有验证命令";
      lines.push(
        task.id +
          " " +
          reason +
          " · " +
          (task.manual || task.commands.join(", ") || task.text.slice(task.id.length).trim()),
      );
    }
  if (c.notices.includes("no_default_checks")) lines.push("未配置默认检查，请确认检查范围。");
  lines.push("验收前请逐项确认以下风险");
  for (const flag of flags) lines.push(flagLine(flag));
  lines.push("确认后可接受当前版本，未检查项仍记入验收记录。也可以填写说明送回修复。");
  return { tasks, candidate, checklist: c, text: lines.map(visible).join("\n") };
}
if (import.meta.main) {
  const dir = Bun.argv[2];
  if (!dir) throw Error("Expected fixture directory");
  console.log((await replay(dir)).text);
}
