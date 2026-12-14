import type { Detector } from "./types.ts";
export const secrets: Detector = ({ files, redactor }) =>
  files.flatMap((file) => {
    const text = file.lines.map((l) => l.text).join("\n");
    return redactor.spans(text).map((span) => ({
      path: file.path,
      line: file.lines[text.slice(0, span.start).split("\n").length - 1]?.line ?? 1,
    }));
  });
