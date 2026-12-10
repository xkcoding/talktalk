// ADR 0001 M1, M1-E1, M2: UI motion is CSS / WAAPI on transform and opacity only.
import {
  child,
  children,
  dottedName,
  propertyKey,
  stringProperty,
  stringValue,
  type AstNode,
  type Rule,
} from "../types.ts";

const ANIMATION_LIBRARIES = [
  /^framer-motion(\/|$)/,
  /^motion(\/|$)/,
  /^gsap(\/|$)/,
  /^animejs(\/|$)/,
  /^react-spring(\/|$)/,
  /^@react-spring\//,
  /^popmotion(\/|$)/,
  /^velocity-animate(\/|$)/,
  /^@formkit\/auto-animate(\/|$)/,
  /^lottie-(web|react)(\/|$)/,
  /^@lottiefiles\//,
];
// M1-E1: icon morphs via morphicons, only inside the icon directory.
const MORPHICONS = /^morphicons(\/|$)/;
const ICON_DIR = "/apps/shell/src/icons/";

const LAYOUT_PROPERTY =
  /^(height|width|top|left|right|bottom|inset|inset-.*|margin.*|padding.*|min-?(height|width)|max-?(height|width)|block-?size|inline-?size|minHeight|maxHeight|minWidth|maxWidth|blockSize|inlineSize|insetBlock.*|insetInline.*)$/i;
const LAYOUT_IN_TRANSITION =
  /(^|[\s,])(all|height|width|top|left|right|bottom|inset|margin[\w-]*|padding[\w-]*|(min|max)-(height|width)|block-size|inline-size)(?=$|[\s,])/i;
const TAILWIND_LAYOUT_TRANSITION =
  /(^|\s)transition-(all|\[(height|width|top|left|right|bottom|margin|padding|inset)[^\]]*\])(?=\s|$)/;
const SPRING_KEYS = new Set(["stiffness", "damping", "mass", "bounce", "duration", "visualDuration"]);

const MSG = {
  library: (name: string) =>
    `'${name}' drives animation from JS, which ADR 0001 M1 forbids. Use a CSS transition/animation or element.animate() on transform/opacity with a motion-token easing (linear() springs).`,
  morphicons:
    "morphicons is allowed only for icon elements under apps/shell/src/icons/ (ADR 0001 M1-E1). Move the icon morph there or use a CSS transition.",
  raf: "requestAnimationFrame-driven motion is banned (ADR 0001 M1: no per-frame JS). Use CSS/WAAPI on transform/opacity; if this is measurement, not motion, suppress with `-- reason`.",
  layoutKeyframe: (property: string) =>
    `Animating the layout property '${property}' is banned (ADR 0001 M2). Animate transform (translate/scale) or clip-path instead.`,
  layoutTransition: (value: string) =>
    `Transition '${value}' animates layout properties (ADR 0001 M2). List only transform/opacity (and colours), e.g. 'transform 200ms var(--ease-spring)'.`,
  tailwind: (token: string) =>
    `Tailwind '${token}' animates layout properties (ADR 0001 M2). Use transition-transform / transition-opacity / transition-colors.`,
  spring: (key: string) =>
    `Spring parameter '${key}' must come from motion tokens, not a literal (ADR 0001 M1-E1). Import it from the motion tokens.`,
};

export const noJsAnimation: Rule = {
  meta: {
    type: "problem",
    docs: { description: "Bans JS-driven animation and layout-property animation (ADR 0001 M1–M5)." },
  },
  create(context) {
    const inIconDir = context.filename.replaceAll("\\", "/").includes(ICON_DIR);
    const checkSource = (node: AstNode, source: string | undefined) => {
      if (source === undefined) return;
      if (ANIMATION_LIBRARIES.some((pattern) => pattern.test(source)))
        context.report({ node, message: MSG.library(source) });
      if (MORPHICONS.test(source) && !inIconDir) context.report({ node, message: MSG.morphicons });
    };
    const checkKeyframes = (frames: AstNode | undefined) => {
      const objects = frames?.type === "ArrayExpression" ? children(frames, "elements") : frames ? [frames] : [];
      for (const object of objects) {
        for (const property of children(object, "properties")) {
          const key = propertyKey(property);
          if (key !== undefined && LAYOUT_PROPERTY.test(key))
            context.report({ node: property, message: MSG.layoutKeyframe(key) });
        }
      }
    };
    return {
      ImportDeclaration: (node) => checkSource(node, stringValue(child(node, "source"))),
      ImportExpression: (node) => checkSource(node, stringValue(child(node, "source"))),
      ExportNamedDeclaration: (node) => checkSource(node, stringValue(child(node, "source"))),
      ExportAllDeclaration: (node) => checkSource(node, stringValue(child(node, "source"))),
      CallExpression(node) {
        const callee = child(node, "callee");
        const name = dottedName(callee);
        const args = children(node, "arguments");
        if (name === "require") checkSource(node, stringValue(args[0]));
        if (name === "requestAnimationFrame" || name?.endsWith(".requestAnimationFrame"))
          context.report({ node, message: MSG.raf });
        const method = callee?.type === "MemberExpression" ? stringProperty(child(callee, "property"), "name") : name;
        if (method === "animate") checkKeyframes(args[0]);
        if (method === "morphTo") {
          for (const arg of args.filter((a) => a.type === "ObjectExpression")) {
            for (const property of children(arg, "properties")) {
              const key = propertyKey(property);
              if (key !== undefined && SPRING_KEYS.has(key) && child(property, "value")?.type === "Literal") {
                context.report({ node: property, message: MSG.spring(key) });
              }
            }
          }
        }
      },
      Property(node) {
        const key = propertyKey(node);
        if (key !== "transition" && key !== "transitionProperty") return;
        const value = stringValue(child(node, "value"));
        if (value !== undefined && LAYOUT_IN_TRANSITION.test(value))
          context.report({ node, message: MSG.layoutTransition(value) });
      },
      Literal(node) {
        const value = node["value"];
        if (typeof value !== "string") return;
        const match = TAILWIND_LAYOUT_TRANSITION.exec(value);
        if (match) context.report({ node, message: MSG.tailwind(match[0].trim()) });
      },
    };
  },
};
