import { readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve } from "node:path";

/** One command of a shell line: its executable's base name, and every token. */
export type ShellPart = { bin: string; tokens: readonly string[] };

const SCRIPT_LIMIT_BYTES = 256 * 1024;
const SCRIPT_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".py"]);
const INTERPRETER = /^(?:node|nodejs|bun|deno|tsx|ts-node|py|python(?:\d+(?:\.\d+)?)?)$/;
const INLINE_CODE = /^(?:-e|--eval|-c|-p|-pe|--print)$/;
const VALUE_FLAGS = new Set(["-r", "--require", "--import", "--loader", "--env-file", "-W", "-X"]);
const FILE_WRITERS = new Set(["tee", "set-content", "out-file", "add-content"]);
const PRINTERS = new Set(["echo", "printf", "write-output"]);
const TEXT_MARK = /__SHELL_TEXT_(\d+)__/;
const POWERSHELL_TEXT = /@(['"])[ \t]*\r?\n([^]*?)\r?\n\1@/g;

/**
 * Whether code calls a browser launch of Playwright, Puppeteer or a relative. Importing the
 * package, asking for its path, or naming a launch in a string or a comment starts nothing.
 */
export function launchesBrowser(code: string): boolean {
  if (!/\b(?:playwright|puppeteer|patchright)/i.test(code)) return false;
  const calls = code
    .replace(/"""[^]*?"""|'''[^]*?'''/g, '""')
    .replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/g, '""')
    .replace(/\/\*[^]*?\*\/|(?:\/\/|#).*$/gm, "");
  return /\.launch(?:PersistentContext|_persistent_context|Server|_server)?\s*\(/.test(calls);
}

/** The Windows form of a Git Bash path; any other path as it is. */
function nativePath(path: string): string {
  if (process.platform !== "win32") return path;
  return path
    .replace(/^\/tmp(?=\/|$)/, tmpdir().replaceAll("\\", "/"))
    .replace(/^\/([A-Za-z])(?=\/)/, "$1:");
}

/** The folder around `path` that holds `.git`, and its index file. */
function repositoryOf(path: string): { root: string; index: string } | undefined {
  for (let root = dirname(path); ; root = dirname(root)) {
    const entry = statSync(join(root, ".git"), { throwIfNoEntry: false });
    if (entry?.isDirectory()) return { root, index: join(root, ".git", "index") };
    if (entry) {
      // A linked worktree: the file names the folder that holds its index.
      const folder = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(root, ".git"), "utf8"))?.[1];
      return folder ? { root, index: join(resolve(root, folder.trim()), "index") } : undefined;
    }
    if (dirname(root) === root) return undefined;
  }
}

/**
 * A script of the project is the project's own business; one the agent wrote is not. Reads Git's
 * index itself: a `git` process can take seconds on a busy PC, and every command waits for this.
 */
function isTracked(path: string): boolean {
  const repository = repositoryOf(path);
  if (!repository || !statSync(repository.index, { throwIfNoEntry: false })) return false;
  const index = readFileSync(repository.index);
  // Version 4 shortens the paths, so they cannot be searched: give the script the benefit.
  if (index.length < 12 || index.readUInt32BE(4) > 3) return true;
  const name = Buffer.from(`${relative(repository.root, path).replaceAll("\\", "/")}\0`);
  const length = Math.min(name.length - 1, 0xfff);
  for (let at = index.indexOf(name); at >= 4; at = index.indexOf(name, at + 1)) {
    // The flags before a path hold its length; extended flags of version 3 may follow them.
    if ([2, 4].some((back) => (index.readUInt16BE(at - back) & 0xfff) === length)) return true;
  }
  return false;
}

function untrackedScript(path: string): string | undefined {
  try {
    if (!SCRIPT_EXTENSIONS.has(extname(path).toLowerCase())) return undefined;
    if (statSync(path).size > SCRIPT_LIMIT_BYTES) return undefined;
    const code = readFileSync(path, "utf8");
    return launchesBrowser(code) && !isTracked(path) ? code : undefined;
  } catch {
    return undefined;
  }
}

/** The file that a command writes its input to. */
function writtenFile({ bin, tokens }: ShellPart): string | undefined {
  const redirect = tokens.findIndex((token) => /^>>?/.test(token));
  if (redirect >= 0) return tokens[redirect].replace(/^>>?/, "") || tokens[redirect + 1];
  if (!FILE_WRITERS.has(bin)) return undefined;
  return tokens
    .slice(1)
    .find(
      (token, index) =>
        !token.startsWith("-") &&
        !TEXT_MARK.test(token) &&
        !/^-(?:encoding|value)$/i.test(tokens[index]),
    );
}

type Program = { code: string } | { file: string } | "stdin" | undefined;

/** What an interpreter runs: code in its arguments, a file, or its input. */
function program(part: ShellPart): Program {
  let tokens = part.tokens;
  let { bin } = part;
  // `uv run --with playwright python x.py`, `poetry run python x.py`, `pnpm exec node x.mjs`
  if (/^(?:uv|poetry|pnpm)$/.test(bin) && /^(?:run|exec)$/.test(tokens[1] ?? "")) {
    const index = tokens.findIndex((token, at) => at > 1 && INTERPRETER.test(token));
    if (index < 0) {
      const file = tokens.slice(2).find((token) => token.endsWith(".py"));
      return bin === "uv" && file ? { file } : undefined;
    }
    tokens = tokens.slice(index);
    bin = tokens[0];
  }
  if (!INTERPRETER.test(bin)) return undefined;
  for (let index = 1; index < tokens.length; index++) {
    const token = tokens[index];
    if (INLINE_CODE.test(token)) return { code: tokens[index + 1] ?? "" };
    if (/^--(?:eval|print)=/.test(token)) return { code: token.slice(token.indexOf("=") + 1) };
    // A test suite or a module of Python is not a script of its own.
    if (token === "-m" || token === "--test") return undefined;
    if (token === "-" || TEXT_MARK.test(token)) return "stdin";
    if (VALUE_FLAGS.has(token)) index++;
    else if (/^(?:bun|deno)$/.test(bin) && token === "run") continue;
    else if (bin === "deno" && token === "eval") return { code: tokens[index + 1] ?? "" };
    else if (!token.startsWith("-") && !/^\d?[<>]/.test(token)) return { file: token };
  }
  return "stdin";
}

/**
 * Whether the shell text runs a script that starts a browser of its own: from the arguments, a
 * here-document, a PowerShell here-string, a file it writes first, or an untracked file on disk.
 */
export function runsBrowserScript(
  command: string,
  parse: (shellText: string) => ShellPart[],
  hereDocument: RegExp,
  cwd?: string,
): boolean {
  const texts: string[] = [];
  const mark = (text: string) => `__SHELL_TEXT_${texts.push(text) - 1}__`;
  const marked = command
    .replace(hereDocument, (whole: string, before: string, _quote, _tag, after: string) => {
      const lines = whole.split("\n");
      return `${before} ${mark(lines.slice(1, -1).join("\n"))} ${after}`;
    })
    .replace(POWERSHELL_TEXT, (_whole, _quote, body: string) => mark(body));

  const variables = new Map<string, string>();
  const written = new Map<string, string>();
  const textOf = (token = "") => {
    const index = TEXT_MARK.exec(token)?.[1];
    return index === undefined ? (variables.get(token) ?? token) : texts[Number(index)];
  };
  let folder = cwd;
  let output = "";
  for (const part of parse(marked)) {
    const { bin, tokens } = part;
    const input = output;
    const given = tokens.find((token) => TEXT_MARK.test(token));
    output = given
      ? textOf(given)
      : PRINTERS.has(bin)
        ? tokens.slice(1).join(" ")
        : tokens.length === 1
          ? (variables.get(tokens[0]) ?? "")
          : "";
    if (/^\$\w+$/.test(tokens[0]) && tokens[1] === "=" && tokens[2])
      variables.set(tokens[0], textOf(tokens[2]));
    if (/^(?:cd|pushd|set-location)$/.test(bin) && tokens[1] && folder)
      folder = resolve(folder, nativePath(tokens[1]));

    const path = (file: string) => resolve(folder ?? ".", nativePath(file));
    const target = writtenFile(part);
    if (target) written.set(path(target), output || input);

    const runs = program(part);
    if (!runs) continue;
    const code =
      runs === "stdin"
        ? output || input
        : "code" in runs
          ? textOf(runs.code)
          : (written.get(path(runs.file)) ?? (folder && untrackedScript(path(runs.file))) ?? "");
    if (launchesBrowser(code)) return true;
  }
  return false;
}
