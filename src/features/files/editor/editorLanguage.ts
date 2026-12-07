import {
  HighlightStyle,
  LanguageSupport,
  StreamLanguage,
  type StreamParser,
} from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { tagHighlighter, tags, type Highlighter } from "@lezer/highlight";
import type { ColorScheme } from "../../settings";
import { basename } from "../../../platform/tauri/fs";
import { cssVariableCompletions } from "./editorAutocomplete";

const HIGHLIGHT_TAGS = {
  keyword: [
    tags.keyword,
    tags.controlKeyword,
    tags.definitionKeyword,
    tags.moduleKeyword,
    tags.operatorKeyword,
    tags.modifier,
    tags.self,
  ],
  callable: [
    tags.function(tags.variableName),
    tags.function(tags.propertyName),
    tags.labelName,
    tags.macroName,
  ],
  string: [
    tags.string,
    tags.docString,
    tags.character,
    tags.attributeValue,
    tags.special(tags.string),
    tags.regexp,
    tags.escape,
  ],
  type: [tags.typeName, tags.className, tags.namespace, tags.standard(tags.typeName)],
  number: [tags.number, tags.integer, tags.float, tags.bool, tags.null, tags.atom, tags.unit],
  comment: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment],
  property: [tags.propertyName, tags.attributeName],
  meta: [tags.meta, tags.processingInstruction, tags.annotation],
  heading: [
    tags.heading,
    tags.heading1,
    tags.heading2,
    tags.heading3,
    tags.heading4,
    tags.heading5,
    tags.heading6,
  ],
};

type HighlightPalette = {
  keyword: string;
  heading: string;
  callable: string;
  string: string;
  type: string;
  number: string;
  comment: string;
  property: string;
  meta: string;
  invalid: string;
};

const HIGHLIGHT_PALETTE: Record<ColorScheme, HighlightPalette> = {
  dark: syntaxPalette(),
  light: syntaxPalette(),
};

function syntaxPalette(): HighlightPalette {
  return {
    keyword: "var(--syntax-keyword)",
    heading: "var(--color-markdown-heading)",
    callable: "var(--syntax-callable)",
    string: "var(--syntax-string)",
    type: "var(--syntax-type)",
    number: "var(--syntax-number)",
    comment: "var(--syntax-comment)",
    property: "var(--syntax-property)",
    meta: "var(--syntax-meta)",
    invalid: "var(--color-danger)",
  };
}

function highlightStyleFrom(palette: HighlightPalette) {
  return HighlightStyle.define([
    { tag: HIGHLIGHT_TAGS.keyword, color: palette.keyword },
    { tag: HIGHLIGHT_TAGS.heading, color: palette.heading },
    { tag: HIGHLIGHT_TAGS.callable, color: palette.callable },
    { tag: HIGHLIGHT_TAGS.string, color: palette.string },
    { tag: HIGHLIGHT_TAGS.type, color: palette.type },
    { tag: HIGHLIGHT_TAGS.number, color: palette.number },
    { tag: HIGHLIGHT_TAGS.comment, color: palette.comment },
    { tag: HIGHLIGHT_TAGS.property, color: palette.property },
    { tag: HIGHLIGHT_TAGS.meta, color: palette.meta },
    { tag: tags.tagName, color: "var(--syntax-tag)" },
    { tag: tags.invalid, color: palette.invalid, textDecoration: "underline" },
  ]);
}

const HIGHLIGHT_DARK = highlightStyleFrom(HIGHLIGHT_PALETTE.dark);
const HIGHLIGHT_LIGHT = highlightStyleFrom(HIGHLIGHT_PALETTE.light);

export function editorHighlightStyleFor(scheme: ColorScheme) {
  return scheme === "light" ? HIGHLIGHT_LIGHT : HIGHLIGHT_DARK;
}

/** Same tag → color map as the editor, for highlighting outside CodeMirror. */
export function syntaxTagHighlighter(scheme: ColorScheme): Highlighter {
  const palette = HIGHLIGHT_PALETTE[scheme];
  return tagHighlighter([
    { tag: HIGHLIGHT_TAGS.keyword, class: palette.keyword },
    { tag: HIGHLIGHT_TAGS.heading, class: palette.heading },
    { tag: HIGHLIGHT_TAGS.callable, class: palette.callable },
    { tag: HIGHLIGHT_TAGS.string, class: palette.string },
    { tag: HIGHLIGHT_TAGS.type, class: palette.type },
    { tag: HIGHLIGHT_TAGS.number, class: palette.number },
    { tag: HIGHLIGHT_TAGS.comment, class: palette.comment },
    { tag: HIGHLIGHT_TAGS.property, class: palette.property },
    { tag: HIGHLIGHT_TAGS.meta, class: palette.meta },
    { tag: tags.tagName, class: "var(--syntax-tag)" },
    { tag: tags.invalid, class: palette.invalid },
  ]);
}

function legacyLanguage(parser: StreamParser<unknown>): Extension {
  return StreamLanguage.define(parser);
}

/**
 * `.json` files whose tools accept comments and trailing commas (TypeScript configs, VS Code
 * settings, dev containers, ESLint rc files); the strict JSON grammar would flag valid files.
 */
export function isJsoncPath(path: string): boolean {
  const name = basename(path).toLowerCase();
  if (!name.endsWith(".json")) return false;
  if (/^(tsconfig|jsconfig)(\..+)?\.json$/.test(name)) return true;
  if (name === "devcontainer.json" || name === ".eslintrc.json") return true;
  return path.replace(/\\/g, "/").toLowerCase().includes("/.vscode/");
}

export async function languageForPath(path: string): Promise<Extension | null> {
  const name = basename(path).toLowerCase();
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".")) : "";

  if ([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"].includes(extension)) {
    const { javascript } = await import("@codemirror/lang-javascript");
    return javascript({
      // React projects commonly keep JSX in .js files (including CRA/Next).
      jsx: [".js", ".jsx", ".mjs", ".cjs", ".tsx"].includes(extension),
      typescript: [".ts", ".tsx", ".mts", ".cts"].includes(extension),
    });
  }
  if ((extension === ".json" || name === "package-lock.json") && !isJsoncPath(path)) {
    const { json } = await import("@codemirror/lang-json");
    return json();
  }
  if (extension === ".jsonc" || isJsoncPath(path)) {
    // Lezer's JSON grammar rejects comments; the legacy JS-based mode tokenizes them.
    const { json } = await import("@codemirror/legacy-modes/mode/javascript");
    return legacyLanguage(json);
  }
  if (extension === ".css") {
    const { css, cssLanguage } = await import("@codemirror/lang-css");
    return [css(), cssLanguage.data.of({ autocomplete: cssVariableCompletions })];
  }
  if ([".html", ".htm"].includes(extension)) {
    const { html } = await import("@codemirror/lang-html");
    const { cssLanguage } = await import("@codemirror/lang-css");
    return [html(), cssLanguage.data.of({ autocomplete: cssVariableCompletions })];
  }
  if ([".md", ".mdx", ".markdown"].includes(extension)) {
    const { markdown } = await import("@codemirror/lang-markdown");
    return markdown();
  }
  if (extension === ".rs") {
    const { rustLanguage } = await import("@codemirror/lang-rust");
    const { completeFromList } = await import("@codemirror/autocomplete");
    const keywords =
      "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while"
        .split(" ")
        .map((label) => ({ label, type: "keyword" }));
    return new LanguageSupport(rustLanguage, [
      rustLanguage.data.of({ autocomplete: completeFromList(keywords) }),
    ]);
  }
  if (extension === ".py") {
    const { python } = await import("@codemirror/lang-python");
    return python();
  }
  if (extension === ".c") {
    const { c } = await import("@codemirror/legacy-modes/mode/clike");
    return legacyLanguage(c);
  }
  if ([".h", ".cc", ".cpp", ".cxx", ".hh", ".hpp", ".hxx"].includes(extension)) {
    const { cpp } = await import("@codemirror/lang-cpp");
    return cpp();
  }
  if (extension === ".java") {
    const { java } = await import("@codemirror/lang-java");
    return java();
  }
  if ([".php", ".phtml"].includes(extension)) {
    const { php } = await import("@codemirror/lang-php");
    return php();
  }
  if (extension === ".sql") {
    const { sql } = await import("@codemirror/lang-sql");
    return sql();
  }
  if ([".xml", ".svg"].includes(extension)) {
    const { xml } = await import("@codemirror/lang-xml");
    return xml();
  }
  if ([".yaml", ".yml"].includes(extension)) {
    const { yaml } = await import("@codemirror/lang-yaml");
    return yaml();
  }
  if (extension === ".cs") {
    const { csharp } = await import("@codemirror/legacy-modes/mode/clike");
    return legacyLanguage(csharp);
  }
  if (extension === ".go") {
    const { go } = await import("@codemirror/legacy-modes/mode/go");
    return legacyLanguage(go);
  }
  if (extension === ".dart") {
    const { dart } = await import("@codemirror/legacy-modes/mode/clike");
    return legacyLanguage(dart);
  }
  if (extension === ".swift") {
    const { swift } = await import("@codemirror/legacy-modes/mode/swift");
    return legacyLanguage(swift);
  }
  if ([".kt", ".kts"].includes(extension)) {
    const { kotlin } = await import("@codemirror/legacy-modes/mode/clike");
    return legacyLanguage(kotlin);
  }
  if ([".rb", ".rake"].includes(extension) || ["gemfile", "rakefile"].includes(name)) {
    const { ruby } = await import("@codemirror/legacy-modes/mode/ruby");
    return legacyLanguage(ruby);
  }
  if (
    [".sh", ".bash", ".zsh"].includes(extension) ||
    [".bashrc", ".bash_profile", ".zshrc", ".zprofile"].includes(name)
  ) {
    const { shell } = await import("@codemirror/legacy-modes/mode/shell");
    return legacyLanguage(shell);
  }
  if (extension === ".toml") {
    const { toml } = await import("@codemirror/legacy-modes/mode/toml");
    return legacyLanguage(toml);
  }
  if ([".scala", ".sc"].includes(extension)) {
    const { scala } = await import("@codemirror/legacy-modes/mode/clike");
    return legacyLanguage(scala);
  }
  if (extension === ".lua") {
    const { lua } = await import("@codemirror/legacy-modes/mode/lua");
    return legacyLanguage(lua);
  }
  if (extension === ".r") {
    const { r } = await import("@codemirror/legacy-modes/mode/r");
    return legacyLanguage(r);
  }
  if ([".pl", ".pm"].includes(extension)) {
    const { perl } = await import("@codemirror/legacy-modes/mode/perl");
    return legacyLanguage(perl);
  }
  if ([".ps1", ".psd1", ".psm1"].includes(extension)) {
    const { powerShell } = await import("@codemirror/legacy-modes/mode/powershell");
    return legacyLanguage(powerShell);
  }
  if ([".m", ".mm"].includes(extension)) {
    const { objectiveC, objectiveCpp } = await import("@codemirror/legacy-modes/mode/clike");
    return legacyLanguage(extension === ".mm" ? objectiveCpp : objectiveC);
  }
  if (extension === ".proto") {
    const { protobuf } = await import("@codemirror/legacy-modes/mode/protobuf");
    return legacyLanguage(protobuf);
  }
  if (name === "dockerfile" || name.startsWith("dockerfile.")) {
    const { dockerFile } = await import("@codemirror/legacy-modes/mode/dockerfile");
    return legacyLanguage(dockerFile);
  }
  if (isDotenvName(name, extension)) {
    return legacyLanguage(dotenv as StreamParser<unknown>);
  }
  return null;
}

/** `.env`, `.env.local`, `.env.production`, `app.env`, … */
function isDotenvName(name: string, extension: string): boolean {
  return name === ".env" || name.startsWith(".env.") || extension === ".env";
}

type DotenvState = {
  /** `key` until the first `=`/`:` of a line, then `value`, then `after` a closed quote. */
  position: "key" | "value" | "after";
  /** Open quote character while a quoted value continues, possibly across lines. */
  quote: string | null;
};

const DOTENV_INTERPOLATION = /^\$\{[^}\s]*\}|^\$[A-Za-z_][A-Za-z0-9_]*/;

function readDotenvQuoted(
  stream: Parameters<StreamParser<DotenvState>["token"]>[0],
  state: DotenvState,
): string {
  const quote = state.quote!;
  const start = stream.pos;
  while (!stream.eol()) {
    if (quote !== "'" && stream.peek() === "$" && stream.match(DOTENV_INTERPOLATION, false)) {
      if (stream.pos > start) return "string";
      stream.match(DOTENV_INTERPOLATION);
      return "meta";
    }
    const char = stream.next();
    if (char === "\\" && quote !== "'") {
      stream.next();
      continue;
    }
    if (char === quote) {
      state.quote = null;
      state.position = "after";
      return "string";
    }
  }
  return "string";
}

/** Highlights dotenv files as `KEY = value # comment`, with quoted and interpolated values. */
const dotenv: StreamParser<DotenvState> = {
  name: "dotenv",
  startState: () => ({ position: "key", quote: null }),
  copyState: (state) => ({ ...state }),
  token(stream, state) {
    if (state.quote) return readDotenvQuoted(stream, state);
    if (stream.sol()) state.position = "key";
    if (stream.eatSpace()) return null;

    const atComment =
      stream.peek() === "#" && (stream.pos === 0 || /\s/.test(stream.string[stream.pos - 1]!));
    if (state.position === "key") {
      if (stream.peek() === "#") {
        stream.skipToEnd();
        return "comment";
      }
      if (stream.match(/^export(?=\s)/)) return "keyword";
      if (stream.match(/^[A-Za-z_][\w.-]*/)) return "propertyName";
      if (stream.eat(/[=:]/)) {
        state.position = "value";
        return "operator";
      }
      stream.next();
      return null;
    }
    if (atComment) {
      stream.skipToEnd();
      return "comment";
    }
    if (state.position === "after") {
      stream.next();
      return null;
    }
    const char = stream.peek();
    if (char === '"' || char === "'" || char === "`") {
      stream.next();
      state.quote = char;
      return readDotenvQuoted(stream, state);
    }
    if (stream.match(DOTENV_INTERPOLATION)) return "meta";
    const word = stream.match(/^[^\s$]+/) as RegExpMatchArray | null;
    if (!word) {
      stream.next();
      return "string";
    }
    if (/^-?\d+(\.\d+)?$/.test(word[0])) return "number";
    if (/^(true|false|yes|no|on|off|null)$/i.test(word[0])) return "bool";
    return "string";
  },
  languageData: { commentTokens: { line: "#" } },
};
