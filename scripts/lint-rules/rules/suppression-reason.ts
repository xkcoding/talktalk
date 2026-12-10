// ADR 0003 §2.3: every lint suppression carries a reason; their count is a ratchet
// (scripts/ratchet). TypeScript comments are covered by typescript/ban-ts-comment.
import type { Rule } from "../types.ts";

const DIRECTIVE = /^\s*(oxlint|eslint)-(disable|enable)(-next-line|-line)?\b/;
const REASON = /\s--\s+\S.{7,}$/;

export const suppressionReason: Rule = {
  meta: { type: "problem", docs: { description: "Requires a reason on every lint suppression comment." } },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const match = DIRECTIVE.exec(comment.value);
          if (match === null || match[2] === "enable") continue;
          if (!REASON.test(comment.value.trim())) {
            context.report({
              loc: comment.loc,
              message: `Suppression without a reason. Write \`// ${match[1]}-${match[2]}${match[3] ?? ""} <rule> -- <why this is safe>\` (at least a short sentence), or fix the code.`,
            });
          }
        }
      },
    };
  },
};
