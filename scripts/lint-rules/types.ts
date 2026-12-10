// Minimal ESTree / rule-context types for the oxlint JS plugin (ESLint-compatible API:
// https://oxc.rs/docs/guide/usage/linter/writing-js-plugins.html). oxlint's own plugin types
// are not exported as a module, so only what these rules use is declared here.

export interface Loc {
  readonly start: { readonly line: number; readonly column: number };
  readonly end: { readonly line: number; readonly column: number };
}

export interface AstNode {
  readonly type: string;
  readonly parent?: AstNode;
  readonly loc?: Loc;
  readonly [key: string]: unknown;
}

export interface Comment {
  readonly type: "Line" | "Block";
  readonly value: string;
  readonly loc: Loc;
}

export interface RuleContext {
  readonly filename: string;
  readonly sourceCode: { getAllComments(): Comment[]; readonly text: string };
  report(descriptor: { node?: AstNode; loc?: Loc; message: string }): void;
}

export type Visitor = Record<string, (node: AstNode) => void>;

export interface Rule {
  readonly meta: { readonly type: "problem" | "suggestion"; readonly docs: { readonly description: string } };
  create(context: RuleContext): Visitor;
}

export const isNode = (value: unknown): value is AstNode =>
  typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";

export const child = (node: AstNode | undefined, key: string): AstNode | undefined => {
  const value = node?.[key];
  return isNode(value) ? value : undefined;
};

export const children = (node: AstNode | undefined, key: string): AstNode[] => {
  const value: unknown = node?.[key];
  return Array.isArray(value) ? value.filter(isNode) : [];
};

export const stringProperty = (node: AstNode | undefined, key: string): string | undefined => {
  const value = node?.[key];
  return typeof value === "string" ? value : undefined;
};

/** Cooked text of a TemplateElement. */
export const cookedText = (element: AstNode | undefined): string | undefined => {
  const value = element?.["value"];
  return typeof value === "object" && value !== null && "cooked" in value && typeof value.cooked === "string"
    ? value.cooked
    : undefined;
};

export const stringValue = (node: AstNode | undefined): string | undefined => {
  if (node?.type === "Literal") return stringProperty(node, "value");
  if (node?.type === "TemplateLiteral" && children(node, "expressions").length === 0) {
    return cookedText(children(node, "quasis")[0]);
  }
  return undefined;
};

/** Dotted name of an identifier / member chain, e.g. `Bun.sleep`, `test.only`; undefined otherwise. */
export const dottedName = (node: AstNode | undefined): string | undefined => {
  if (node === undefined) return undefined;
  if (node.type === "Identifier") return stringProperty(node, "name");
  if (node.type === "MemberExpression" && node["computed"] !== true) {
    const object = dottedName(child(node, "object"));
    const property = child(node, "property");
    const name = stringProperty(property, "name");
    return object === undefined || name === undefined ? undefined : `${object}.${name}`;
  }
  if (node.type === "MemberExpression") {
    const object = dottedName(child(node, "object"));
    const key = stringValue(child(node, "property"));
    return object === undefined || key === undefined ? undefined : `${object}.${key}`;
  }
  return undefined;
};

export const propertyKey = (property: AstNode): string | undefined => {
  const key = child(property, "key");
  if (key?.type === "Identifier" && property["computed"] !== true) return stringProperty(key, "name");
  return stringValue(key);
};
