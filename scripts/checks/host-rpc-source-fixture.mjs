/** Source inspection for contract tests; never routes or authorizes RPCs. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import ts from "@typescript/typescript6";

export function hostServerDispatchSource() {
  const directory = new URL("../../host/server/", import.meta.url);
  return readdirSync(directory)
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .sort()
    .map((name) => readFileSync(new URL(name, directory), "utf8"))
    .join("\n");
}

const method = /^[a-zA-Z][a-zA-Z0-9]*(?:[._][a-zA-Z0-9]+)+$/;
// Consecutive candidate/transport reads share one AST, never an unbounded cache.
let previous;
function parse(source, filename = "fixture.ts") {
  if (previous?.source === source && previous.filename === filename) return previous.file;
  const file = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
    filename.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  previous = { source, filename, file };
  return file;
}
function literal(node) {
  return node && ts.isStringLiteralLike(node) && node.text.includes(".") && method.test(node.text)
    ? node.text
    : undefined;
}
function inputMethod(node) {
  return (
    ts.isPropertyAccessExpression(node) &&
    ((ts.isIdentifier(node.expression) && node.expression.text === "input") ||
      (ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "request" &&
        node.expression.name.text === "input")) &&
    node.name.text === "method"
  );
}

export function declaredTypeKeys(source, name) {
  const declaration = parse(source).statements.find(
    (node) => ts.isTypeAliasDeclaration(node) && node.name.text === name,
  );
  assert(
    declaration && ts.isTypeLiteralNode(declaration.type),
    `Missing declared object type: ${name}`,
  );
  return declaration.type.members
    .map((member) => {
      assert(
        ts.isPropertySignature(member) &&
          member.name &&
          (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)),
        `Unsupported field in ${name}`,
      );
      return member.name.text;
    })
    .sort();
}

export function rpcDispatchLiterals(source) {
  const methods = new Set();
  const add = (node) => {
    const name = literal(node);
    if (name) methods.add(name);
  };
  function visit(node) {
    if (ts.isSwitchStatement(node) && inputMethod(node.expression)) {
      for (const clause of node.caseBlock.clauses)
        if (ts.isCaseClause(clause)) add(clause.expression);
    }
    if (
      ts.isBinaryExpression(node) &&
      [
        ts.SyntaxKind.EqualsEqualsToken,
        ts.SyntaxKind.EqualsEqualsEqualsToken,
        ts.SyntaxKind.ExclamationEqualsToken,
        ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ].includes(node.operatorToken.kind)
    ) {
      if (inputMethod(node.left)) add(node.right);
      if (inputMethod(node.right)) add(node.left);
    }
    ts.forEachChild(node, visit);
  }
  visit(parse(source));
  return [...methods];
}

/** Call arguments and RPC `method` envelopes, excluding schema/operation data. */
export function rpcCallLiterals(source, filename) {
  if (!/["'`][a-zA-Z][a-zA-Z0-9_.]*\.[a-zA-Z0-9_.]+["'`]/.test(source)) return [];
  const methods = new Set();
  const add = (node) => {
    const name = literal(node);
    if (name) methods.add(name);
  };
  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      !(ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "literal")
    ) {
      for (const argument of node.arguments) {
        add(argument);
        if (ts.isObjectLiteralExpression(argument))
          for (const property of argument.properties) {
            if (
              ts.isPropertyAssignment(property) &&
              (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
              property.name.text === "method"
            )
              add(property.initializer);
          }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(parse(source, filename));
  return [...methods];
}

/** `const NAME = "a.b"` declarations, so a call that names its method by constant is checked. */
export function methodConstants(source) {
  return new Map(
    [...source.matchAll(/\bconst ([A-Z][A-Z0-9_]*)\s*=\s*"([^"]+)"/g)]
      .filter(([, , value]) => value.includes(".") && method.test(value))
      .map(([, name, value]) => [name, value]),
  );
}

/**
 * Known transport calls retain unknown literals, so missing registrations fail. A method
 * passed as an identifier is resolved through `constants` (name to method).
 */
export function remoteRpcCallLiterals(source, filename, constants = new Map()) {
  if (
    ![
      "remoteRequest",
      "remote_request",
      "sendHostRequest",
      "hostFeatureRequest",
      "hostToolRequest",
      "localHostRequest",
      "hostRequest",
    ].some((name) => source.includes(name))
  )
    return [];
  const file = parse(source, filename),
    methods = new Set();
  const positions = new Map([
    ["remoteRequest", 1],
    ["sendHostRequest", 1],
    ["hostFeatureRequest", 2],
    ["hostToolRequest", 2],
    ["localHostRequest", 0],
    ["hostRequest", 0],
  ]);
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const entry of bindings.elements) {
      const position = positions.get(entry.propertyName?.text ?? entry.name.text);
      if (position !== undefined) positions.set(entry.name.text, position);
    }
  }
  const add = (node) => {
    const name = node && ts.isIdentifier(node) ? constants.get(node.text) : literal(node);
    if (name) methods.add(name);
  };
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const position = positions.get(node.expression.text);
      if (position !== undefined) add(node.arguments[position]);
      if (
        node.expression.text === "invoke" &&
        node.arguments[0] &&
        ts.isStringLiteral(node.arguments[0]) &&
        node.arguments[0].text === "remote_request"
      ) {
        const envelope = node.arguments[1];
        if (envelope && ts.isObjectLiteralExpression(envelope))
          for (const property of envelope.properties) {
            if (
              ts.isPropertyAssignment(property) &&
              (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
              property.name.text === "method"
            )
              add(property.initializer);
          }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return [...methods];
}

/**
 * Native command names a file sends through Tauri's `invoke` (also renamed, or destructured from
 * a dynamic import of the module): the first argument when it is a string literal, or a
 * conditional whose branches are. When that argument is a parameter of a named local function,
 * the literals that function's calls pass in the same file count. Names built any other way
 * are not seen.
 */
export function tauriInvokeCommands(source, filename) {
  if (!source.includes("@tauri-apps/api/core")) return [];
  const file = parse(source, filename);
  const locals = new Set();
  function bindings(node) {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === "@tauri-apps/api/core" &&
      node.importClause?.namedBindings &&
      ts.isNamedImports(node.importClause.namedBindings)
    )
      for (const entry of node.importClause.namedBindings.elements)
        if ((entry.propertyName ?? entry.name).text === "invoke") locals.add(entry.name.text);
    if (
      ts.isBindingElement(node) &&
      ts.isIdentifier(node.name) &&
      ts.isObjectBindingPattern(node.parent) &&
      (node.propertyName && ts.isIdentifier(node.propertyName)
        ? node.propertyName.text
        : node.name.text) === "invoke"
    )
      locals.add(node.name.text);
    ts.forEachChild(node, bindings);
  }
  bindings(file);
  if (!locals.size) return [];
  const commands = new Set();
  const add = (node) => {
    if (!node) return;
    if (ts.isStringLiteralLike(node)) commands.add(node.text);
    else if (ts.isConditionalExpression(node)) {
      add(node.whenTrue);
      add(node.whenFalse);
    } else if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) add(node.expression);
  };
  // A local wrapper such as `const request = (command) => invoke(command, ...)`: its calls name
  // the commands.
  const wrappers = new Map();
  function wrapper(argument) {
    for (let node = argument.parent; node; node = node.parent) {
      if (
        !ts.isArrowFunction(node) &&
        !ts.isFunctionExpression(node) &&
        !ts.isFunctionDeclaration(node)
      )
        continue;
      const index = node.parameters.findIndex(
        (parameter) => ts.isIdentifier(parameter.name) && parameter.name.text === argument.text,
      );
      if (index < 0) continue;
      const name = ts.isFunctionDeclaration(node)
        ? node.name
        : ts.isVariableDeclaration(node.parent)
          ? node.parent.name
          : undefined;
      if (name && ts.isIdentifier(name)) wrappers.set(name.text, index);
      return;
    }
  }
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      if (locals.has(node.expression.text)) {
        const first = node.arguments[0];
        if (first && ts.isIdentifier(first)) wrapper(first);
        else add(first);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  function visitWrapped(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const index = wrappers.get(node.expression.text);
      if (index !== undefined) add(node.arguments[index]);
    }
    ts.forEachChild(node, visitWrapped);
  }
  if (wrappers.size) visitWrapped(file);
  return [...commands];
}
