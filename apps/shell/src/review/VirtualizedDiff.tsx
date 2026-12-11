import { useCallback, useMemo, useState, type UIEvent } from "react";

import "./review.css";

export const DIFF_VIRTUALIZE_THRESHOLD = 500;
export const DIFF_ROW_HEIGHT = 22;
const DEFAULT_VIEWPORT_HEIGHT = 440;
const OVERSCAN_ROWS = 12;

export type DiffLineKind = "context" | "add" | "del" | "hunk";

export interface DiffLine {
  readonly index: number;
  readonly oldLine?: number;
  readonly newLine?: number;
  readonly kind: DiffLineKind;
  readonly text: string;
}

export interface DiffFileSummary {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
}

export interface VirtualizedDiffProps {
  readonly lines: readonly DiffLine[];
  readonly files?: readonly DiffFileSummary[];
  readonly addedCount?: number;
  readonly removedCount?: number;
  readonly viewportHeight?: number;
}

export interface VisibleDiffRange {
  readonly start: number;
  readonly end: number;
}

const EMPTY_FILES: readonly DiffFileSummary[] = [];

export function computeVisibleDiffRange(
  totalLines: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight = DIFF_ROW_HEIGHT,
  overscan = OVERSCAN_ROWS,
): VisibleDiffRange {
  if (totalLines <= 0) return { start: 0, end: 0 };
  const firstVisible = Math.max(0, Math.floor(scrollTop / rowHeight));
  const visibleCount = Math.ceil(viewportHeight / rowHeight);
  const start = Math.max(0, firstVisible - overscan);
  const end = Math.min(totalLines, firstVisible + visibleCount + overscan);
  return { start, end };
}

function linePrefix(kind: DiffLineKind): string {
  switch (kind) {
    case "add":
      return "+";
    case "del":
      return "−";
    case "hunk":
      return "@";
    case "context":
      return " ";
    default:
      return " ";
  }
}

function lineKindClass(kind: DiffLineKind): string {
  switch (kind) {
    case "add":
      return "review-diff-line--add text-code-inserted";
    case "del":
      return "review-diff-line--del text-code-deleted";
    case "hunk":
      return "text-muted font-medium";
    case "context":
      return "text-foreground";
    default:
      return "text-foreground";
  }
}

function formatLineNumber(line: DiffLine): string {
  if (line.kind === "hunk") return "…";
  const num = line.newLine ?? line.oldLine ?? line.index + 1;
  return String(num);
}

function splitPath(path: string): { readonly dir: string; readonly name: string } {
  const slash = path.lastIndexOf("/");
  if (slash < 0) return { dir: "", name: path };
  return { dir: path.slice(0, slash + 1), name: path.slice(slash + 1) };
}

export function VirtualizedDiff({
  lines,
  files = EMPTY_FILES,
  addedCount,
  removedCount,
  viewportHeight = DEFAULT_VIEWPORT_HEIGHT,
}: VirtualizedDiffProps) {
  const [firstRow, setFirstRow] = useState(0);

  const counts = useMemo(() => {
    if (addedCount !== undefined && removedCount !== undefined) {
      return { added: addedCount, removed: removedCount };
    }
    let added = 0;
    let removed = 0;
    for (const line of lines) {
      if (line.kind === "add") added += 1;
      else if (line.kind === "del") removed += 1;
    }
    return { added, removed };
  }, [addedCount, removedCount, lines]);

  const isVirtualized = lines.length > DIFF_VIRTUALIZE_THRESHOLD;

  const handleScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const nextFirst = Math.max(0, Math.floor(event.currentTarget.scrollTop / DIFF_ROW_HEIGHT));
    setFirstRow((prev) => (prev === nextFirst ? prev : nextFirst));
  }, []);

  const range = isVirtualized
    ? computeVisibleDiffRange(lines.length, firstRow * DIFF_ROW_HEIGHT, viewportHeight)
    : { start: 0, end: lines.length };

  const visibleLines = lines.slice(range.start, range.end);

  return (
    <section
      aria-label="改动详情"
      data-slot="virtualized-diff"
      data-virtualized={isVirtualized ? "true" : "false"}
      data-total-lines={lines.length}
      className="bg-surface border-separator flex flex-col gap-2 rounded-[var(--field-radius)] border p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-ui text-foreground m-0 font-semibold">改动</h3>
          {files.length > 0 && <span className="text-caption text-muted tabular-nums">{files.length} 个文件</span>}
          <span className="text-caption text-muted tabular-nums">{lines.length} 行</span>
        </div>
        <span
          className="text-caption font-mono tabular-nums"
          aria-label={`新增 ${counts.added} 行，删除 ${counts.removed} 行`}
        >
          <span className="text-code-inserted">+{counts.added}</span>{" "}
          <span className="text-code-deleted">−{counts.removed}</span>
        </span>
      </div>

      {files.length > 0 && (
        <ul className="review-rows border-separator m-0 list-none rounded-[var(--radius)] border p-0">
          {files.map((file) => {
            const parts = splitPath(file.path);
            return (
              <li key={file.path} className="flex items-center justify-between gap-3 px-2.5 py-1.5 text-caption">
                <span
                  className="inline-flex min-w-0 max-w-full whitespace-nowrap font-mono text-foreground"
                  title={file.path}
                  aria-label={file.path}
                >
                  {parts.dir.length > 0 && <span className="min-w-0 shrink truncate text-muted">{parts.dir}</span>}
                  <span className="shrink-0">{parts.name}</span>
                </span>
                <span
                  className="shrink-0 font-mono tabular-nums"
                  aria-label={`新增 ${file.added} 行，删除 ${file.removed} 行`}
                >
                  <span className="text-code-inserted">+{file.added}</span>{" "}
                  <span className="text-code-deleted">−{file.removed}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {isVirtualized ? (
        <div
          className="review-diff-viewport border-separator rounded-[var(--radius)] border"
          style={{ height: viewportHeight }}
          onScroll={handleScroll}
          data-slot="diff-viewport"
          aria-label="代码差异内容"
        >
          <div style={{ height: lines.length * DIFF_ROW_HEIGHT, position: "relative" }} data-slot="diff-spacer">
            {visibleLines.map((line, offset) => {
              const absoluteIndex = range.start + offset;
              return (
                <div
                  key={line.index}
                  className={`review-diff-line ${lineKindClass(line.kind)}`}
                  data-slot="diff-line"
                  data-line-index={absoluteIndex}
                  data-kind={line.kind}
                  style={{
                    height: DIFF_ROW_HEIGHT,
                    transform: `translateY(${absoluteIndex * DIFF_ROW_HEIGHT}px)`,
                  }}
                >
                  <span className="text-muted select-none text-right tabular-nums">{formatLineNumber(line)}</span>
                  <code className="truncate font-mono">
                    {linePrefix(line.kind)}
                    {line.text}
                  </code>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="border-separator overflow-x-auto rounded-[var(--radius)] border py-1" data-slot="diff-plain">
          {visibleLines.map((line) => (
            <div
              key={line.index}
              className={`review-diff-line review-diff-line--static ${lineKindClass(line.kind)}`}
              data-slot="diff-line"
              data-line-index={line.index}
              data-kind={line.kind}
            >
              <span className="text-muted select-none text-right tabular-nums">{formatLineNumber(line)}</span>
              <code className="truncate font-mono">
                {linePrefix(line.kind)}
                {line.text}
              </code>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
