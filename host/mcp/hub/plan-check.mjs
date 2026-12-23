import ts from "@typescript/typescript6";
import { planLib } from "./plan-lib.mjs";

const COMPILER_OPTIONS = Object.freeze({
  target: ts.ScriptTarget.ES2023,
  strict: true,
  erasableSyntaxOnly: true,
  noEmit: true,
  noLib: true,
  types: [],
  skipLibCheck: true,
  noResolve: true,
  allowJs: false,
});

// `rows.map(r => [r.id, r.n]).sort((a, b) => b[1] - a[1])` is common in agent code. The standard
// type of `map` makes each row a (string | number)[], where the subtraction is an error.
const TUPLE_ROWS = `
interface Array<T> {
  map<U extends [unknown, ...unknown[]]>(callbackfn: (value: T, index: number, array: T[]) => U, thisArg?: any): U[];
}
`;

// Cache only the static ES2023 lib declarations. Never retain untrusted source or programs.
let cachedLibText;
let cachedLibFile;
function getLib() {
  if (!cachedLibFile) {
    cachedLibText =
      (typeof __BYCODA_PLAN_LIB__ === "string" ? __BYCODA_PLAN_LIB__ : planLib(ts)) + TUPLE_ROWS;
    cachedLibFile = ts.createSourceFile("lib.d.ts", cachedLibText, ts.ScriptTarget.ES2023, true);
  }
  return { text: cachedLibText, file: cachedLibFile };
}

// Keep the generated read signatures even when the caller writes (mcp: any).
// Both type names occupy three characters, so diagnostic positions stay intact.
function createPlanSourceFile(source, isProgram) {
  const file = ts.createSourceFile("plan.ts", source, ts.ScriptTarget.ES2023, true);
  if (!isProgram) return { source, file };
  const statement = file.statements.at(-1);
  if (!statement || !ts.isVariableStatement(statement)) return { source, file };
  const init = statement.declarationList.declarations[0]?.initializer;
  if (!init || !ts.isParenthesizedExpression(init) || !ts.isArrowFunction(init.expression))
    return { source, file };
  const type = init.expression.parameters[0]?.type;
  if (type?.kind !== ts.SyntaxKind.AnyKeyword) return { source, file };
  const rewritten = source.slice(0, type.getStart(file)) + "Mcp" + source.slice(type.end);
  return {
    source: rewritten,
    file: ts.createSourceFile("plan.ts", rewritten, ts.ScriptTarget.ES2023, true),
  };
}

const IDENTIFIER = /^[a-zA-Z_$][\w$]{0,31}$/;
const WRAPPER_FIELDS = new Set([
  "items",
  "rows",
  "data",
  "results",
  "records",
  "entries",
  "list",
  "values",
  "value",
  "body",
  "content",
  "nextCursor",
  "cursor",
  "pageInfo",
]);

function findTokenAtPosition(sourceFile, position) {
  let node = sourceFile;
  while (true) {
    let next;
    ts.forEachChild(node, (child) => {
      if (!next && child.getStart(sourceFile) <= position && position < child.end) next = child;
    });
    if (!next) return node;
    node = next;
  }
}

function getProgramMcpInfo(checker, file) {
  const mcpDecl = file.statements.find(
    (stmt) => ts.isTypeAliasDeclaration(stmt) && stmt.name.text === "Mcp",
  );
  if (!mcpDecl) return undefined;
  const mcpType = checker.getTypeAtLocation(mcpDecl);
  const methods = new Map();
  const returnTypes = new Set();
  const rowTypes = new Set();
  const aliases = [];
  for (const prop of mcpType.getProperties()) {
    aliases.push(prop.name);
    const type = checker.getTypeOfSymbolAtLocation(prop, mcpDecl);
    const sig = type.getCallSignatures()[0];
    const optional = sig ? checker.signatureToString(sig).startsWith("(args?:") : false;
    const returnType = sig?.getReturnType();
    if (returnType) {
      returnTypes.add(returnType);
      if (checker.isArrayType(returnType)) {
        const [elem] = checker.getTypeArguments(returnType);
        if (elem) rowTypes.add(elem);
      }
    }
    methods.set(type, { alias: prop.name, optional, returnType });
  }
  return { mcpType, methods, returnTypes, rowTypes, aliases };
}

// TypeScript reports a missing property as 2551 instead when another name is close to it.
const isMissingProperty = ({ code }) => code === 2339 || code === 2551;
const IMPLICIT_ANY_CODES = new Set([7005, 7006, 7031, 7034]);

const NULLISH_CODES = new Set([2531, 2532, 2533, 18047, 18048, 18049]);
// A needless guard such as `rows.map ? rows : []` is always true and harms nothing.
const ALWAYS_TRUE_CODE = 2774;
// `const totals = {}` makes Object.entries(totals) unknown although the JavaScript is valid.
const UNKNOWN_CODES = new Set([2571, 18046]);
const isUnknownValue = (diagnostic) =>
  UNKNOWN_CODES.has(diagnostic.code) ||
  ((diagnostic.code === 2322 || diagnostic.code === 2345) &&
    // An empty array in an object literal, `{odd: []}`, is typed never[] and rejects every push.
    /^(Type|Argument of type) ('unknown' is not assignable|.* to (parameter of )?type 'never'\.)/.test(
      ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
    ));

// Reading a property of a missing value throws at run time, so it may be left to the program.
// Arithmetic on one yields NaN without any error and stays a compile error.
function isNullishAccess(diagnostic, file) {
  if (typeof diagnostic.start !== "number") return false;
  const token = findTokenAtPosition(file, diagnostic.start);
  for (let node = token; node && node.getStart(file) === diagnostic.start; node = node.parent) {
    if (node.end !== diagnostic.start + diagnostic.length) continue;
    const parent = node.parent;
    return (
      !!parent &&
      (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
      parent.expression === node
    );
  }
  return false;
}

/**
 * No overload fits, as in `list.concat([{n: 1}])` or `new Set(unknown)`: plain JavaScript that runs.
 * A null argument is different, because `new Date(null)` silently gives 1970.
 */
const isMissingArgument = (diagnostic) =>
  /(?:Type|type) '(?:[^']*\| )?(?:null|undefined)(?: \|[^']*)?' is not assignable/.test(
    ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
  );

/**
 * Whether the code itself handles the shape that lacks this field: `r.items ? r.items.length : r.n`
 * reads `n` only without `items`, and a value that is one of two shapes comes from such a choice.
 */
function isGuardedField(diagnostic, checker, file) {
  if (typeof diagnostic.start !== "number") return false;
  const access = findTokenAtPosition(file, diagnostic.start)?.parent;
  if (!access || !ts.isPropertyAccessExpression(access)) return false;
  const type = checker.getTypeAtLocation(access.expression);
  if (type.isUnion() && type.types.some((option) => option.getProperty(access.name.text)))
    return true;
  const receiver = access.expression.getText(file);
  const testsReceiver = (node) =>
    (ts.isPropertyAccessExpression(node) &&
      node.expression.getText(file) === receiver &&
      node.name.text !== access.name.text) ||
    !!ts.forEachChild(node, testsReceiver);
  for (let node = access; node.parent && !ts.isFunctionLike(node); node = node.parent)
    if (
      ts.isConditionalExpression(node.parent) &&
      node.parent.whenFalse === node &&
      testsReceiver(node.parent.condition)
    )
      return true;
  return false;
}

/**
 * The field behind "'r.price' is possibly 'null'". Schemas often allow null where no row has one,
 * so the caller decides from the rows it read instead of rejecting the program.
 */
function nullableField(diagnostic, file) {
  if (typeof diagnostic.start !== "number") return undefined;
  const rejected =
    NULLISH_CODES.has(diagnostic.code) ||
    (diagnostic.code === 2345 &&
      /Type '(?:null|undefined)' is not assignable to type '[^']*'\.?$/.test(
        ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
      ));
  if (!rejected) return undefined;
  const token = findTokenAtPosition(file, diagnostic.start);
  for (let node = token; node && node.getStart(file) === diagnostic.start; node = node.parent) {
    if (node.end !== diagnostic.start + diagnostic.length) continue;
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
  }
  return undefined;
}

function isLocalObjectIndexedDiagnostic(diagnostic, checker, file, fragmentStart, mcpInfo) {
  if (typeof diagnostic.start !== "number") return false;
  const token = findTokenAtPosition(file, diagnostic.start);
  for (let node = token; node && node.getStart(file) === diagnostic.start; node = node.parent) {
    if (!ts.isElementAccessExpression(node)) continue;
    const sym = checker.getSymbolAtLocation(node.expression);
    const valDecl = sym?.valueDeclaration;
    if (
      valDecl &&
      ts.isParameter(valDecl) &&
      ts.isArrowFunction(valDecl.parent) &&
      valDecl.parent.parameters[0] === valDecl &&
      ts.isCallExpression(valDecl.parent.parent) &&
      valDecl.parent.parent.arguments[0] === valDecl.parent &&
      valDecl.parent.parent.arguments[1] &&
      ts.isObjectLiteralExpression(valDecl.parent.parent.arguments[1])
    )
      return true;
    const type = checker.getTypeAtLocation(node.expression);
    if (
      mcpInfo &&
      (type === mcpInfo.mcpType ||
        mcpInfo.methods.has(type) ||
        mcpInfo.returnTypes.has(type) ||
        mcpInfo.rowTypes.has(type))
    )
      return false;
    const declarations = type.getSymbol()?.getDeclarations();
    if (!declarations?.length) return false;
    return declarations.every(
      (decl) => decl.getSourceFile() === file && decl.getStart(file) >= fragmentStart,
    );
  }
  return false;
}

// Attribute a missing property to the exact declared read's row type.
// Never guess from the text of a diagnostic or the order of the aliases.
function missingRowFields(program, file, diagnostics) {
  const checker = program.getTypeChecker();
  const info = getProgramMcpInfo(checker, file);
  if (!info) return [];
  const matchAlias = (receiver) => {
    const matches = [...info.methods.values()].filter(
      ({ returnType }) =>
        returnType &&
        checker.isArrayType(returnType) &&
        checker.getTypeArguments(returnType)[0] === receiver,
    );
    return matches.length === 1 ? matches[0].alias : undefined;
  };
  const fields = [];
  for (const diagnostic of diagnostics.slice(0, 32)) {
    if (diagnostic.start === undefined) continue;
    const token = findTokenAtPosition(file, diagnostic.start);
    if (isMissingProperty(diagnostic)) {
      if (
        token?.parent &&
        ts.isPropertyAccessExpression(token.parent) &&
        token.parent.name === token &&
        IDENTIFIER.test(token.text)
      ) {
        const alias = matchAlias(checker.getTypeAtLocation(token.parent.expression));
        if (alias) fields.push([alias, token.text]);
      } else if (
        token?.parent &&
        ts.isBindingElement(token.parent) &&
        ts.isObjectBindingPattern(token.parent.parent)
      ) {
        const rawName = token.parent.propertyName ?? token.parent.name;
        if (ts.isIdentifier(rawName) && IDENTIFIER.test(rawName.text)) {
          const alias = matchAlias(checker.getTypeAtLocation(token.parent.parent));
          if (alias) fields.push([alias, rawName.text]);
        }
      }
    } else if (diagnostic.code === 2345) {
      for (let node = token; node && node.getStart(file) === diagnostic.start; node = node.parent) {
        if (!node.parent || !ts.isCallExpression(node.parent)) continue;
        if (!node.parent.arguments.includes(node)) continue;
        const receiver = checker.getTypeAtLocation(node);
        const alias = matchAlias(receiver);
        const expected = alias ? checker.getContextualType(node) : undefined;
        if (alias && expected) {
          for (const prop of expected.getProperties()) {
            if (IDENTIFIER.test(prop.name) && !checker.getPropertyOfType(receiver, prop.name)) {
              fields.push([alias, prop.name]);
            }
          }
        }
        break;
      }
    }
  }
  return fields;
}

function formatCallTarget(expr, methodInfo) {
  const args = methodInfo.optional ? "{}" : "{...}";
  if (
    expr &&
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    ts.isIdentifier(expr.name) &&
    IDENTIFIER.test(expr.expression.text) &&
    IDENTIFIER.test(expr.name.text)
  ) {
    return expr.expression.text + "." + expr.name.text + "(" + args + ")";
  }
  if (expr && ts.isIdentifier(expr) && IDENTIFIER.test(expr.text)) {
    return expr.text + "(" + args + ")";
  }
  if (methodInfo.alias && IDENTIFIER.test(methodInfo.alias)) {
    return "mcp." + methodInfo.alias + "(" + args + ")";
  }
  return "mcp.alias(" + args + ")";
}

function methodHint(checker, expr, exprType, propName, mcpInfo) {
  const info = mcpInfo?.methods.get(exprType);
  if (!info) return undefined;
  const call = formatCallTarget(expr, info);
  if (
    propName &&
    WRAPPER_FIELDS.has(propName) &&
    info.returnType &&
    checker.isArrayType(info.returnType)
  ) {
    const [elem] = checker.getTypeArguments(info.returnType);
    if (!elem || !checker.getPropertyOfType(elem, propName)) {
      return `Call ${call} first; read methods return Row[] directly without .${propName}.`;
    }
  }
  return `Call ${call} first; read methods return Row[] directly.`;
}

function readMethodHintForDiagnostic(diagnostic, checker, file, mcpInfo) {
  if (!mcpInfo || typeof diagnostic.start !== "number") return undefined;
  const token = findTokenAtPosition(file, diagnostic.start);
  if (isMissingProperty(diagnostic)) {
    if (ts.isPropertyAccessExpression(token.parent) && token.parent.name === token) {
      const expr = token.parent.expression;
      return methodHint(checker, expr, checker.getTypeAtLocation(expr), token.text, mcpInfo);
    }
    if (ts.isBindingElement(token.parent) && ts.isObjectBindingPattern(token.parent.parent)) {
      return methodHint(
        checker,
        undefined,
        checker.getTypeAtLocation(token.parent.parent),
        token.text,
        mcpInfo,
      );
    }
  }
  if (diagnostic.code === 7053) {
    for (let node = token; node && node.getStart(file) === diagnostic.start; node = node.parent) {
      if (ts.isElementAccessExpression(node)) {
        const hint = methodHint(
          checker,
          node.expression,
          checker.getTypeAtLocation(node.expression),
          undefined,
          mcpInfo,
        );
        if (hint) return hint;
      }
    }
  }
  if (diagnostic.code === 2488) {
    for (let node = token; node && node.getStart(file) === diagnostic.start; node = node.parent) {
      const hint = methodHint(checker, node, checker.getTypeAtLocation(node), undefined, mcpInfo);
      if (hint) return hint;
    }
  }
  return undefined;
}

function diagnosticHint(diagnostic, program, file, isProgram, semantic) {
  const position = diagnostic.start;
  const hasPosition = typeof position === "number";
  if (diagnostic.code === 7006 || diagnostic.code === 7031) {
    const token = hasPosition ? findTokenAtPosition(file, position) : undefined;
    const param =
      diagnostic.code === 7006 && token && ts.isIdentifier(token) && IDENTIFIER.test(token.text)
        ? token.text
        : "x";
    let hint = `Type parameters explicitly (e.g. ${param}: string), or inline callbacks on typed arrays.`;
    if (isProgram && semantic.length > 1) {
      const checker = program.getTypeChecker();
      const mcpInfo = getProgramMcpInfo(checker, file);
      for (const other of semantic) {
        if (other === diagnostic) continue;
        const secondary = readMethodHintForDiagnostic(other, checker, file, mcpInfo);
        if (secondary) {
          hint += " Also " + secondary[0].toLowerCase() + secondary.slice(1);
          break;
        }
      }
    }
    return hint;
  }
  if (diagnostic.code === 7053) {
    if (isProgram && hasPosition) {
      const checker = program.getTypeChecker();
      const mcpInfo = getProgramMcpInfo(checker, file);
      const hint = readMethodHintForDiagnostic(diagnostic, checker, file, mcpInfo);
      if (hint) return hint;
    }
    return "For dynamic keys, declare an index type, e.g. const counts: Record<string, number> = {}.";
  }
  if (!isProgram || !hasPosition) return "";
  const checker = program.getTypeChecker();
  const mcpInfo = getProgramMcpInfo(checker, file);
  const method = readMethodHintForDiagnostic(diagnostic, checker, file, mcpInfo);
  if (method) return method;
  const token = findTokenAtPosition(file, position);
  if (diagnostic.code === 2349) {
    for (let node = token; node && node.getStart(file) === position; node = node.parent) {
      if (
        ts.isCallExpression(node) &&
        mcpInfo?.returnTypes.has(checker.getTypeAtLocation(node.expression))
      ) {
        return "Program reads already return Row[] (an array), not a function.";
      }
    }
  }
  if (isMissingProperty(diagnostic)) {
    let receiverType;
    let propName;
    if (ts.isPropertyAccessExpression(token.parent) && token.parent.name === token) {
      receiverType = checker.getTypeAtLocation(token.parent.expression);
      propName = token.text;
    } else if (
      ts.isBindingElement(token.parent) &&
      ts.isObjectBindingPattern(token.parent.parent)
    ) {
      receiverType = checker.getTypeAtLocation(token.parent.parent);
      propName = token.text;
    }
    if (!receiverType) return "";
    if (mcpInfo && receiverType === mcpInfo.mcpType && mcpInfo.aliases.length) {
      return `Declared read methods: ${mcpInfo.aliases.join(", ")}.`;
    }
    // A shape check such as Array.isArray(rows) ? rows : rows.items leaves nothing for the other branch.
    if (mcpInfo && receiverType.flags & ts.TypeFlags.Never)
      return "The rows are already an array of every page. Remove the shape check.";
    if (checker.isArrayType(receiverType) && mcpInfo?.returnTypes.has(receiverType)) {
      const [elem] = checker.getTypeArguments(receiverType);
      if (
        elem &&
        propName &&
        IDENTIFIER.test(propName) &&
        checker.getPropertyOfType(elem, propName)
      ) {
        return `Reads return Row[]; index [0] or iterate rows before .${propName}.`;
      }
      if (propName && WRAPPER_FIELDS.has(propName)) {
        return `Program reads return Row[] directly. Access the array without .${propName}.`;
      }
      return "Program reads return Row[] directly.";
    }
  }
  return "";
}

// The compiler can see exactly two virtual files. Neither module resolution nor
// triple-slash references can read a file from the project or the Host.
export function checkTransform(code, types, where, stateType, isProgram, allowImplicitAny) {
  if (/@ts-(ignore|nocheck|expect-error)/i.test([code, where].join("\n")))
    return { error: "TypeScript suppression directives are unavailable." };
  const lib = getLib();
  let source = types;
  const fragments = [];
  function append(name, declaration, body) {
    if (!body) return;
    source += "\n" + declaration + " = (\n";
    fragments.push({ name, start: source.length, end: source.length + body.length });
    source += body + "\n);";
  }
  const result =
    "type Result = string | number | boolean | Record<string, unknown> | object[] | (string | number | boolean | null | undefined)[];\n";
  append("where", "const predicate: (row: Row) => unknown", where);
  append(
    isProgram ? "program" : stateType ? "reduce" : "transform",
    isProgram
      ? result + "const program: (mcp: Mcp, input: Record<string, unknown>) => Result"
      : stateType
        ? "type State = " + stateType + ";\nconst reduce: (state:State, rows:Row[]) => State"
        : result + "const transform: (rows: Row[]) => Result",
    code,
  );
  const plan = createPlanSourceFile(source, isProgram);
  const program = ts.createProgram(["lib.d.ts", "plan.ts"], COMPILER_OPTIONS, {
    getSourceFile: (name) =>
      name === "lib.d.ts" ? lib.file : name === "plan.ts" ? plan.file : undefined,
    getDefaultLibFileName: () => "lib.d.ts",
    getCurrentDirectory: () => "",
    getCanonicalFileName: (name) => name,
    getNewLine: () => "\n",
    useCaseSensitiveFileNames: () => true,
    readFile: (name) =>
      name === "lib.d.ts" ? lib.text : name === "plan.ts" ? plan.source : undefined,
    fileExists: (name) => name === "lib.d.ts" || name === "plan.ts",
    writeFile: () => {},
  });
  const file = plan.file;
  const syntax = program.getSyntacticDiagnostics(file);
  const statement = file.statements.at(-1);
  const init =
    ts.isVariableStatement(statement) && statement.declarationList.declarations[0]?.initializer;
  if (
    isProgram &&
    !syntax.length &&
    init &&
    ts.isParenthesizedExpression(init) &&
    ts.isArrowFunction(init.expression) &&
    init.expression.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)
  ) {
    return {
      error:
        "Remove async and await. MCP reads return rows synchronously. Use mcp => mcp.alias({}).length.",
    };
  }
  const rawSemantic = syntax.length ? [] : program.getSemanticDiagnostics(file);
  const programFragment = fragments.find(({ name }) => name === "program");
  let semantic = rawSemantic;
  if (isProgram && allowImplicitAny && programFragment && rawSemantic.length) {
    const checker = program.getTypeChecker();
    const mcpInfo = getProgramMcpInfo(checker, file);
    semantic = rawSemantic.filter((d) => {
      if (IMPLICIT_ANY_CODES.has(d.code) || d.code === ALWAYS_TRUE_CODE || isUnknownValue(d))
        return false;
      if (NULLISH_CODES.has(d.code)) return !isNullishAccess(d, file);
      if (d.code === 2769) return isMissingArgument(d);
      if (isMissingProperty(d)) return !isGuardedField(d, checker, file);
      if (d.code === 7053)
        return !isLocalObjectIndexedDiagnostic(d, checker, file, programFragment.start, mcpInfo);
      return true;
    });
  }
  const nullable = isProgram && allowImplicitAny ? semantic.map((d) => nullableField(d, file)) : [];
  const certain = semantic.find((_, i) => nullable[i] === undefined);
  const diagnostic = syntax[0] ?? certain ?? semantic[0];
  let accepted = "ok";
  if (diagnostic) {
    // Report coordinates in the supplied expression, excluding generated schema declarations.
    const position = diagnostic.start;
    const fragment = fragments.find(({ start, end }) => position >= start && position <= end);
    let location = "";
    if (fragment) {
      const { line, character } = file.getLineAndCharacterOfPosition(position);
      location =
        fragment.name +
        ":" +
        (line - file.getLineAndCharacterOfPosition(fragment.start).line + 1) +
        ":" +
        (character + 1) +
        " ";
    }
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, " ");
    const hint = syntax.length
      ? ""
      : diagnosticHint(diagnostic, program, file, isProgram, semantic);
    const prefix = "TypeScript TS" + diagnostic.code + ": " + location;
    if (syntax.length || certain) {
      const missing = isProgram ? missingRowFields(program, file, semantic) : [];
      return {
        ...(missing.length ? { missingFields: missing } : {}),
        error: hint ? prefix + hint + " " + message.slice(0, 240) : prefix + message.slice(0, 300),
      };
    }
    accepted = JSON.stringify({
      fields: [...new Set(nullable)],
      error: prefix + message.slice(0, 300),
    });
  }
  if (
    !init ||
    !ts.isParenthesizedExpression(init) ||
    !ts.isArrowFunction(init.expression) ||
    init.expression.modifiers?.length
  )
    return { error: "Expected one synchronous TypeScript arrow function." };
  return { json: accepted };
}
