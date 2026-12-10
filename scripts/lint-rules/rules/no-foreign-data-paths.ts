// AGENTS.md N1 / docs/security.md S2: no literal paths into other apps' or agents' data.
// Allowlisted adapter directories turn this rule off in .oxlintrc.json overrides.
import { child, children, cookedText, dottedName, stringValue, type AstNode, type Rule } from "../types.ts";

const AGENT_DIR = String.raw`\.(claude|codex|gemini|omp|agents)(\.json)?`;
// ~/.claude, $HOME/.codex, ${HOME}/.gemini, /Users/<name>/.omp, Library/Application Support/<other>
const FOREIGN_PATH = new RegExp(
  String.raw`(~|\$HOME|\$\{HOME\}|/Users/[^/\s]+|/home/[^/\s]+)/${AGENT_DIR}(?=$|[/\s"'\x60])|Library/Application Support/(?!talktalk\b|dev\.talktalk\.)`,
);
const AGENT_SEGMENT = new RegExp(String.raw`^${AGENT_DIR}$`);
// `${homedir()}/.claude/...` — the text right after a home expression in a template literal.
const AFTER_HOME = new RegExp(
  String.raw`^/(${AGENT_DIR}(?=$|/)|Library/Application Support/(?!talktalk\b|dev\.talktalk\.))`,
);
const OWN_APP_DIR = /^(talktalk|dev\.talktalk\.[\w.-]+)$/;
const HOME_EXPRESSIONS = new Set(["homedir", "os.homedir", "process.env.HOME", "Bun.env.HOME", "os.userInfo.homedir"]);

const MESSAGE =
  "Paths into other apps' or agents' data are forbidden (AGENTS.md N1). Only adapters under apps/core/src/adapters/ may name them; elsewhere ask the adapter, and in tests use the temp HOME.";

const isHomeExpression = (node: AstNode): boolean => {
  if (node.type === "CallExpression") return HOME_EXPRESSIONS.has(dottedName(child(node, "callee")) ?? "");
  if (node.type === "MemberExpression") {
    const name = dottedName(node);
    if (name !== undefined && HOME_EXPRESSIONS.has(name)) return true;
    // os.userInfo().homedir
    const object = child(node, "object");
    return object?.type === "CallExpression" && HOME_EXPRESSIONS.has(`${dottedName(child(object, "callee"))}.homedir`);
  }
  return false;
};

export const noForeignDataPaths: Rule = {
  meta: {
    type: "problem",
    docs: { description: "Bans literal paths into other apps' / agents' data directories (AGENTS.md N1)." },
  },
  create(context) {
    const checkText = (node: AstNode, text: string) => {
      if (FOREIGN_PATH.test(text)) context.report({ node, message: MESSAGE });
    };
    return {
      Literal(node) {
        if (typeof node["value"] === "string") checkText(node, node["value"]);
      },
      TemplateElement(node) {
        const cooked = cookedText(node);
        if (cooked !== undefined) checkText(node, cooked);
      },
      TemplateLiteral(node) {
        const quasis = children(node, "quasis");
        children(node, "expressions").forEach((expression, index) => {
          const after = cookedText(quasis[index + 1]);
          if (isHomeExpression(expression) && after !== undefined && AFTER_HOME.test(after)) {
            context.report({ node, message: MESSAGE });
          }
        });
      },
      // path.join(os.homedir(), ".claude"), Bun.file(homedir(), ".codex/…")
      CallExpression(node) {
        const args = children(node, "arguments");
        if (!args.some(isHomeExpression)) return;
        const values = args.map(stringValue);
        const hit = values.some(
          (value, index) =>
            (value !== undefined && AGENT_SEGMENT.test(value.split("/")[0] ?? "")) ||
            (value === "Library" &&
              values[index + 1] === "Application Support" &&
              !OWN_APP_DIR.test(values[index + 2] ?? "")),
        );
        if (hit) context.report({ node, message: MESSAGE });
      },
    };
  },
};
