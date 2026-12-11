import type { ReactNode } from "react";

export const FIRST_LAUNCH_SLOGAN = "书上得来，聊中想透，事上躬行";
export const FIRST_LAUNCH_POEM = "纸上得来终觉浅，绝知此事要躬行。";
export const FIRST_LAUNCH_SOURCE = "陆游《冬夜读书示子聿》";

export interface EmptyPoemProps {
  readonly slogan?: string;
  readonly line: string;
  readonly source: string;
  readonly action?: ReactNode;
}

/** Module empty state (design/system/voice.md §2): hint-level classical line + attribution. */
export function EmptyPoem({ slogan, line, source, action }: EmptyPoemProps) {
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-5 px-6 py-[12vh]" data-testid="empty-poem">
      {slogan !== undefined && (
        <p className="text-caption text-muted m-0" data-testid="empty-slogan">
          {slogan}
        </p>
      )}
      <figure className="empty-line m-0 flex flex-col items-center gap-2 text-center">
        <blockquote className="empty-line__text text-muted m-0" data-testid="empty-poem-line">
          {line}
        </blockquote>
        <figcaption className="text-caption text-muted" data-testid="empty-poem-source">
          {source}
        </figcaption>
      </figure>
      {action}
    </div>
  );
}
