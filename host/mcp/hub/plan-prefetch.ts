import { parseExpression } from "@babel/parser";
import type { Node } from "@babel/types";

export type PrefetchCall = { alias: string; arguments: Record<string, unknown> };

const UNKNOWN = Symbol("not a literal");

function literal(node: Node): unknown {
  switch (node.type) {
    case "StringLiteral":
    case "NumericLiteral":
    case "BooleanLiteral":
      return node.value;
    case "NullLiteral":
      return null;
    case "ArrayExpression": {
      const items = node.elements.map((item) => (item ? literal(item) : UNKNOWN));
      return items.includes(UNKNOWN) ? UNKNOWN : items;
    }
    case "ObjectExpression": {
      const out: [string, unknown][] = [];
      for (const prop of node.properties) {
        if (prop.type !== "ObjectProperty" || prop.computed) return UNKNOWN;
        const key =
          prop.key.type === "Identifier"
            ? prop.key.name
            : prop.key.type === "StringLiteral"
              ? prop.key.value
              : undefined;
        const value = literal(prop.value);
        if (key === undefined || key === "__proto__" || value === UNKNOWN) return UNKNOWN;
        out.push([key, value]);
      }
      return Object.fromEntries(out);
    }
    default:
      return UNKNOWN;
  }
}

// Anything below these may run zero or many times, or with values known only at run time.
const CONDITIONAL =
  /Function|^(?:If|For|ForIn|ForOf|While|DoWhile|Switch|Try|Labeled)Statement$|^(?:Conditional|Logical|OptionalMember|OptionalCall)Expression$|^Class/;

/**
 * Lists the reads a program certainly performs with literal arguments. Program reads are
 * synchronous, so starting these together is what lets independent sources overlap.
 */
export function prefetchCalls(code: string, aliases: readonly string[]): PrefetchCall[] {
  let arrow: Node;
  try {
    arrow = parseExpression(code, { plugins: ["typescript"] });
  } catch {
    return [];
  }
  if (arrow.type !== "ArrowFunctionExpression" || arrow.params[0]?.type !== "Identifier") return [];
  const mcp = arrow.params[0].name;
  const calls: PrefetchCall[] = [];
  /** Returns false once later statements are no longer certain to run. */
  function visit(node: Node): boolean {
    if (CONDITIONAL.test(node.type)) return !node.type.endsWith("Statement");
    let certain = node.type !== "ReturnStatement" && node.type !== "ThrowStatement";
    for (const [key, value] of Object.entries(node)) {
      if (key === "loc" || key.endsWith("Comments") || key === "extra") continue;
      for (const child of [value].flat())
        if (child && typeof child === "object" && typeof child.type === "string") {
          if (!visit(child as Node)) {
            certain = false;
            break;
          }
        }
      if (!certain && node.type === "BlockStatement") return false;
    }
    if (
      node.type === "CallExpression" &&
      node.callee.type === "MemberExpression" &&
      !node.callee.computed &&
      node.callee.object.type === "Identifier" &&
      node.callee.object.name === mcp &&
      node.callee.property.type === "Identifier" &&
      aliases.includes(node.callee.property.name) &&
      node.arguments.length <= 1
    ) {
      const args = node.arguments.length ? literal(node.arguments[0]) : {};
      if (args && typeof args === "object" && !Array.isArray(args))
        calls.push({
          alias: node.callee.property.name,
          arguments: args as Record<string, unknown>,
        });
    }
    return certain;
  }
  visit(arrow.body);
  return calls;
}
