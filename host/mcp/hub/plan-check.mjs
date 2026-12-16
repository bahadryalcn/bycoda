import ts from "@typescript/typescript6";
import { planLib } from "./plan-lib.mjs";

// The compiler can see exactly two virtual files. Neither module resolution nor
// triple-slash references can read a file from the project or the Host.
export function checkTransform(code, types, where, stateType, isProgram) {
  if (/@ts-(ignore|nocheck|expect-error)/i.test([code, where].join("\n")))
    return { error: "TypeScript suppression directives are unavailable." };
  const lib = typeof __BYCODA_PLAN_LIB__ === "string" ? __BYCODA_PLAN_LIB__ : planLib(ts);
  let source = types;
  const fragments = [];
  function append(name, declaration, body) {
    if (!body) return;
    source += "\n" + declaration + " = (\n";
    fragments.push({ name, start: source.length, end: source.length + body.length });
    source += body + "\n);";
  }
  const result = "type Result = string | number | boolean | Record<string, unknown> | object[];\n";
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
  const options = {
    target: ts.ScriptTarget.ES2023,
    strict: true,
    erasableSyntaxOnly: true,
    noEmit: true,
    noLib: true,
    types: [],
    skipLibCheck: true,
    noResolve: true,
    allowJs: false,
  };
  const files = new Map([
    ["lib.d.ts", lib],
    ["plan.ts", source],
  ]);
  const program = ts.createProgram([...files.keys()], options, {
    getSourceFile: (name, version) =>
      files.has(name) ? ts.createSourceFile(name, files.get(name), version) : undefined,
    getDefaultLibFileName: () => "lib.d.ts",
    getCurrentDirectory: () => "",
    getCanonicalFileName: (name) => name,
    getNewLine: () => "\n",
    useCaseSensitiveFileNames: () => true,
    readFile: (name) => files.get(name),
    fileExists: (name) => files.has(name),
    writeFile: () => {},
  });
  const file = program.getSourceFile("plan.ts");
  const syntax = program.getSyntacticDiagnostics(file);
  const diagnostic = syntax[0] ?? program.getSemanticDiagnostics(file)[0];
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
    const hint =
      diagnostic.code === 7053
        ? " For dynamic keys, declare an index type, e.g. const counts: Record<string, number> = {}."
        : "";
    return {
      error:
        "TypeScript TS" +
        diagnostic.code +
        ": " +
        location +
        ts.flattenDiagnosticMessageText(diagnostic.messageText, " ").slice(0, 300) +
        hint,
    };
  }
  const statement = file.statements.at(-1);
  const init =
    ts.isVariableStatement(statement) && statement.declarationList.declarations[0]?.initializer;
  if (
    !init ||
    !ts.isParenthesizedExpression(init) ||
    !ts.isArrowFunction(init.expression) ||
    init.expression.modifiers?.length
  )
    return { error: "Expected one synchronous TypeScript arrow function." };
  return { json: "ok" };
}
