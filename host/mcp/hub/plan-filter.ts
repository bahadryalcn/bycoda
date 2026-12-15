import { parseExpression } from "@babel/parser";
import type { Expression } from "@babel/types";

export type Row = Record<string, unknown>;

export function field(row: Row, path: string): unknown {
  let value: unknown = row;
  for (const part of path.split(".")) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, part)) return undefined;
    value = (value as Row)[part];
  }
  return value;
}

type Read = (row: Row) => unknown;

function invalid(): never {
  throw new Error(
    "Invalid where. Use row => row.score >= 5 with literal comparisons, &&, || or !.",
  );
}

// Interpret a closed expression grammar. No eval, globals, calls or computed properties.
export function planFilter(code: string) {
  let arrow: Expression;
  try {
    arrow = parseExpression(code, { plugins: ["typescript"] });
  } catch {
    return invalid();
  }
  if (
    arrow.type !== "ArrowFunctionExpression" ||
    arrow.async ||
    arrow.params.length !== 1 ||
    arrow.params[0].type !== "Identifier" ||
    arrow.body.type === "BlockStatement"
  )
    return invalid();
  const parameter = arrow.params[0].name;
  let budget = 64;
  function compile(node: Expression): Read {
    if (--budget < 0) return invalid();
    switch (node.type) {
      case "StringLiteral":
      case "NumericLiteral":
      case "BooleanLiteral":
        return () => node.value;
      case "NullLiteral":
        return () => null;
      case "MemberExpression": {
        const path = [];
        let current: Expression = node;
        while (current.type === "MemberExpression") {
          if (
            current.computed ||
            current.property.type !== "Identifier" ||
            current.object.type === "Super" ||
            path.length >= 8
          )
            return invalid();
          path.unshift(current.property.name);
          current = current.object;
        }
        if (current.type !== "Identifier" || current.name !== parameter) return invalid();
        const key = path.join(".");
        return (row) => field(row, key);
      }
      case "UnaryExpression": {
        if (node.operator !== "!") return invalid();
        const read = compile(node.argument);
        return (row) => !read(row);
      }
      case "LogicalExpression": {
        const left = compile(node.left),
          right = compile(node.right);
        if (node.operator === "&&") return (row) => left(row) && right(row);
        if (node.operator === "||") return (row) => left(row) || right(row);
        return invalid();
      }
      case "BinaryExpression": {
        const op = node.operator;
        if (node.left.type === "PrivateName" || !["===", "!==", ">", ">=", "<", "<="].includes(op))
          return invalid();
        const left = compile(node.left),
          right = compile(node.right);
        return (row) => {
          const a = left(row),
            b = right(row);
          if (op === "===") return a === b;
          if (op === "!==") return a !== b;
          if (
            !(
              (typeof a === "string" && typeof b === "string") ||
              (typeof a === "number" && typeof b === "number")
            )
          )
            return false;
          return op === ">" ? a > b : op === ">=" ? a >= b : op === "<" ? a < b : a <= b;
        };
      }
      default:
        return invalid();
    }
  }
  const predicate = compile(arrow.body);
  return (row: Row) => Boolean(predicate(row));
}
