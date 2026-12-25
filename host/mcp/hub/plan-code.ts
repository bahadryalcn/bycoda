/** Reads the syntax of the code a ByWire caller wrote, before it becomes a program. */
import { parse, parseExpression } from "@babel/parser";
import type { Node } from "@babel/types";

/**
 * Drops trailing semicolons and comments, which end a statement but cannot be part of the wrapped
 * expression. The start stays, so error lines still match the caller's code.
 */
export function trimCode(code: string) {
  try {
    const { tokens = [] } = parse(code, {
      plugins: ["typescript"],
      tokens: true,
      errorRecovery: true,
    }) as { tokens?: { type: unknown; start: number; end: number }[] };
    for (let i = tokens.length - 1; i >= 0; i--) {
      const text = code.slice(tokens[i].start, tokens[i].end);
      if (text && text !== ";" && !text.startsWith("//") && !text.startsWith("/*"))
        return code.slice(0, tokens[i].end);
    }
  } catch {
    // The type check reports the syntax error.
  }
  return code;
}

/** Array methods that need a function, so a call without one cannot be meant for rows. */
const TAKES_FUNCTION = new Set([
  "every",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flatMap",
  "forEach",
  "map",
  "reduce",
  "reduceRight",
  "some",
]);

/**
 * Whether code is `m => m.<alias>()` rather than `rows => ...`. It must call the alias on its own
 * first parameter, in a way that rows could not be called. Where both readings work, rows wins.
 */
export function callsAlias(code: string, alias: string) {
  let arrow: Node;
  try {
    arrow = parseExpression(code, { plugins: ["typescript"] });
  } catch {
    return false;
  }
  if (arrow.type !== "ArrowFunctionExpression" || arrow.params[0]?.type !== "Identifier")
    return false;
  const first = arrow.params[0].name;
  const visit = (node: Node): boolean => {
    if (
      node.type === "CallExpression" &&
      node.callee.type === "MemberExpression" &&
      !node.callee.computed &&
      node.callee.object.type === "Identifier" &&
      node.callee.object.name === first &&
      node.callee.property.type === "Identifier" &&
      node.callee.property.name === alias
    ) {
      const argument = node.arguments[0];
      if (!(alias in Array.prototype)) return true;
      if (TAKES_FUNCTION.has(alias) && (!argument || argument.type === "ObjectExpression"))
        return true;
    }
    return Object.values(node)
      .flat()
      .some((child) => !!child && typeof child.type === "string" && visit(child as Node));
  };
  return visit(arrow.body);
}
