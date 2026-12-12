import { Redactor } from "../secrets/redaction.ts";
import { attentionStates } from "./catalogue.ts";
import { notificationContent } from "./content.ts";

export function printCatalogue(write: (line: string) => void = console.log): void {
  write("| State | Title | Body |\n| --- | --- | --- |");
  for (const spec of attentionStates.filter((entry) => entry.notify !== "never")) {
    const content = notificationContent(
      { entity: spec.entity, id: "example", state: spec.state, displayName: "示例变更" },
      new Redactor(),
    );
    write(`| ${spec.entity}.${spec.state} | ${content.title} | ${content.body} |`);
  }
}
if (import.meta.main) printCatalogue();
