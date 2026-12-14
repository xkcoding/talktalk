type Kind = "manual" | "executable" | "unmarked";
export type Task = {
  id: string;
  line: number;
  checked: boolean;
  text: string;
  kind: Kind;
  commands: string[];
  manual: string;
};

function clause(text: string) {
  // Markers in code examples cannot start a verification clause.
  const visible = text.replace(/(`+)(.*?)\1/g, (span) => " ".repeat(span.length));
  const manual = /(?:^|[^\w])manual\s*[:：]/i.exec(visible);
  if (manual)
    return { commands: [], manual: text.slice(manual.index + manual[0].length).trim(), kind: "manual" as const };
  const verify = /(?:\b(?:verify|verification)|验证|校验)\s*[:：]/i.exec(visible);
  const commands: string[] = [];
  if (verify) {
    const tail = text.slice(verify.index + verify[0].length);
    for (const span of tail.matchAll(/(`+)(.*?)\1/g)) {
      const command = span[2]?.trim();
      if (command) commands.push(command);
    }
  }
  return { manual: "", commands, kind: commands.length ? ("executable" as const) : ("unmarked" as const) };
}

export function parseTasks(markdown: string) {
  const counts: Record<Kind, number> = { manual: 0, executable: 0, unmarked: 0 };
  const tasks: Task[] = [];
  const ids = new Set<string>();
  let fence = "";
  let current: { line: number; text: string; checked: boolean } | undefined;
  function finish() {
    if (!current) return;
    const { text, line } = current;
    const id = /^(\d+(?:\.\d+)*)(?=\s|[.)]\s|$)/.exec(text)?.[1] ?? "line-" + line;
    const key = ids.has(id) ? id + "@" + line : id;
    ids.add(key);
    const result = clause(text);
    counts[result.kind]++;
    tasks.push({ ...current, id: key, ...result });
    current = undefined;
  }
  for (const [index, raw] of markdown.split(/\r?\n/).entries()) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(raw)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && raw.trim() === marker) fence = "";
      continue;
    }
    if (marker) {
      finish();
      fence = marker;
      continue;
    }
    const match = /^\s*(?:[-+*]|\d+[.)])\s+\[([ xX])\](?:\s+(.*)|$)/.exec(raw);
    if (match) {
      finish();
      current = { line: index + 1, text: match[2]?.trim() ?? "", checked: match[1] !== " " };
    } else if (current && /^\s+\S/.test(raw)) current.text += " " + raw.trim();
    else finish();
  }
  finish();
  return { tasks, counts };
}

export function compareTasks(base: string, candidate: string) {
  const original = parseTasks(base);
  const remaining = new Set(parseTasks(candidate).tasks);
  const pairs = original.tasks.map((task) => {
    const match = [...remaining].find((other) =>
      task.id.startsWith("line-") ? task.text === other.text : task.id === other.id,
    );
    if (match) remaining.delete(match);
    return {
      base: task,
      candidate: match,
      changed: !match || JSON.stringify(task.commands) !== JSON.stringify(match.commands),
    };
  });
  return { counts: original.counts, pairs, added: [...remaining] };
}
