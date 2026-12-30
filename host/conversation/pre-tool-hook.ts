import type { Readable, Writable } from "node:stream";

export type PreToolHookProvider = "claude" | "codex" | "antigravity" | "generic";
export type PreToolHookRule =
  | "dev-server"
  | "device-ui"
  | "browser-adhoc"
  | "port-kill"
  | "github-pr"
  | "bykit-reads"
  | "bykit-edits";

export type PreToolUseInput = {
  toolName: string;
  command: string;
  runInBackground?: boolean;
  /** bykit is on and installed: the shell's own file readers are replaced by it. */
  bykit?: boolean;
};

export type PreToolUseDecision =
  | { action: "allow" }
  | { action: "deny"; rule: PreToolHookRule; reason: string }
  | { action: "warn"; rule: PreToolHookRule; context: string };

const MAX_STDIN_BYTES = 256 * 1024;
const SHELL_TOOLS = new Set([
  "bash",
  "powershell",
  "shell",
  "exec_command",
  "run_command",
  "terminal",
]);
const IGNORED_BINARIES = new Set([
  "git",
  "rg",
  "grep",
  "egrep",
  "fgrep",
  "find",
  "bykit",
  "echo",
  "printf",
  "cat",
  "head",
  "tail",
  "sed",
  "awk",
  "ls",
  "dir",
  "which",
  "where",
  "type",
]);
const RUNNER_VALUE_FLAGS = new Set(["-p", "--package", "-C", "--dir", "--prefix", "--filter"]);
const HELP_OR_VERSION_FLAGS = new Set(["-h", "--help", "-v", "-V", "--version"]);
const DEV_SERVER_SCRIPTS = new Set(["dev", "start", "serve", "watch"]);
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const DEV_SUBCOMMAND_FRAMEWORKS = new Set([
  "next",
  "nuxt",
  "astro",
  "remix",
  "svelte-kit",
  "sveltekit",
  "wrangler",
]);
const HEADLESS_BROWSER_BINARIES = new Set([
  "chrome",
  "google-chrome",
  "google-chrome-stable",
  "google chrome",
  "chromium",
  "chromium-browser",
  "msedge",
]);
const START_PROCESS_VALUE_FLAGS = new Set([
  "-workingdirectory",
  "-windowstyle",
  "-verb",
  "-credential",
  "-redirectstandardoutput",
  "-redirectstandarderror",
  "-redirectstandardinput",
  "-environment",
]);
const START_PROCESS_SWITCH_FLAGS = new Set([
  "-nonewwindow",
  "-passthru",
  "-usenewenvironment",
  "-loaduserprofile",
]);
const PWSH_VALUE_FLAGS = new Set([
  "-executionpolicy",
  "-ep",
  "-windowstyle",
  "-w",
  "-workingdirectory",
  "-wd",
  "-inputformat",
  "-if",
  "-outputformat",
  "-of",
  "-settingsfile",
  "-configurationname",
  "-custompipename",
]);
const FLASK_VALUE_FLAGS = new Set(["-a", "--app", "-e", "--env-file"]);
const GITHUB_PR_ACTIONS = new Set([
  "create",
  "view",
  "list",
  "review",
  "merge",
  "checks",
  "comment",
]);
const MAX_WRAPPER_DEPTH = 4;

type ParsedSegment = {
  tokens: string[];
  background: boolean;
  raw: string;
  /** Reads the output of the segment before it (`a | b`). */
  piped: boolean;
};

function isEnvAssignment(token: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(token);
}

function baseBinary(token: string): string {
  const unquoted = token.replace(/^['"]|['"]$/g, "");
  const slash = Math.max(unquoted.lastIndexOf("/"), unquoted.lastIndexOf("\\"));
  const name = (slash >= 0 ? unquoted.slice(slash + 1) : unquoted).toLowerCase();
  return name.replace(/\.(exe|cmd|bat|ps1)$/i, "");
}

function isShellEscape(next: string | undefined, quote: "'" | '"' | null): boolean {
  if (next === undefined) return false;
  if (quote === '"')
    return next === '"' || next === "\\" || next === "$" || next === "`" || next === "\n";
  return /[\s'"\\;|&><$`()]/.test(next);
}

/** Splits a shell command into top-level segments, ignoring operators inside quotes. */
function splitShellSegments(command: string): ParsedSegment[] {
  const segments: ParsedSegment[] = [];
  let quote: "'" | '"' | null = null;
  let escape = false;
  let start = 0;
  let piped = false;

  const pushSegment = (end: number, background: boolean) => {
    const raw = command.slice(start, end).trim();
    const tokens = raw ? tokenizeSegment(raw) : [];
    if (tokens.length > 0) segments.push({ tokens, background, raw, piped });
    piped = false;
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === "\\" && quote !== "'" && isShellEscape(command[i + 1], quote)) {
      escape = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "\n" || ch === ";") {
      pushSegment(i, false);
      start = i + 1;
      continue;
    }
    if (ch === "|") {
      pushSegment(i, false);
      if (command[i + 1] === "|") i++;
      else piped = true;
      start = i + 1;
      continue;
    }
    if (ch === "&") {
      if (command[i + 1] === "&") {
        pushSegment(i, false);
        i++;
        start = i + 1;
        continue;
      }
      // Redirections like `2>&1`, `>&2`, `&>` are not background operators.
      const prev = command[i - 1] ?? "";
      const next = command[i + 1] ?? "";
      if (prev === ">" || next === ">") continue;
      pushSegment(i, true);
      start = i + 1;
    }
  }
  pushSegment(command.length, false);
  return segments;
}

function tokenizeSegment(segment: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escape = false;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (escape) {
      current += ch;
      escape = false;
      continue;
    }
    if (ch === "\\" && quote !== "'" && isShellEscape(segment[i + 1], quote)) {
      escape = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

/** Strips leading env vars, wrapper builtins, and `npx`/`pnpx`/`bunx`/`yarn dlx`/`npm exec`/`bundle exec`. */
function unwrapCommandTokens(tokens: readonly string[]): {
  tokens: string[];
  nohup: boolean;
} {
  let index = 0;
  let nohup = false;

  while (index < tokens.length) {
    const token = tokens[index];
    if (isEnvAssignment(token)) {
      index++;
      continue;
    }
    const bin = baseBinary(token);
    if (bin === "nohup") {
      nohup = true;
      index++;
      continue;
    }
    if (bin === "env" || bin === "command" || bin === "time") {
      index++;
      while (index < tokens.length && tokens[index].startsWith("-")) index++;
      continue;
    }
    if (bin === "npx" || bin === "pnpx" || bin === "bunx") {
      index++;
      while (index < tokens.length && tokens[index].startsWith("-")) {
        const flag = tokens[index];
        index++;
        if (flag === "--") break;
        if (RUNNER_VALUE_FLAGS.has(flag) && index < tokens.length) index++;
      }
      continue;
    }
    if (bin === "yarn" && tokens[index + 1]?.toLowerCase() === "dlx") {
      index += 2;
      while (index < tokens.length && tokens[index].startsWith("-")) index++;
      continue;
    }
    if (bin === "npm" && tokens[index + 1]?.toLowerCase() === "exec") {
      index += 2;
      while (index < tokens.length && tokens[index].startsWith("-")) {
        const flag = tokens[index];
        index++;
        if (flag === "--") break;
      }
      continue;
    }
    if (bin === "bundle" && tokens[index + 1]?.toLowerCase() === "exec") {
      index += 2;
      while (index < tokens.length && tokens[index].startsWith("-")) index++;
      continue;
    }
    break;
  }

  return { tokens: tokens.slice(index), nohup };
}

function tokenizeStartProcessArgs(raw: string): string[] {
  const cleaned = raw.replace(/^@\((.*)\)$/s, "$1").trim();
  if (!cleaned) return [];
  // PowerShell -ArgumentList often passes comma-separated items (`"run","dev"`) or a single string (`"expo start"`).
  return cleaned
    .split(",")
    .flatMap((part) => tokenizeSegment(part.trim()))
    .filter(Boolean);
}

type ExpandedSegment = {
  tokens: string[];
  background: boolean;
  raw: string;
};

function unwrapStartProcess(
  tokens: readonly string[],
  inheritedBackground: boolean,
): { tokens: string[]; background: boolean } | undefined {
  let hasWait = false;
  let filePath: string | undefined;
  const argList: string[] = [];
  const positional: string[] = [];

  let i = 1;
  while (i < tokens.length) {
    const token = tokens[i];
    const lower = token.toLowerCase();
    if (lower === "-wait") {
      hasWait = true;
      i++;
      continue;
    }
    if (START_PROCESS_SWITCH_FLAGS.has(lower)) {
      i++;
      continue;
    }
    if (lower === "-filepath" || lower === "-file") {
      filePath = tokens[i + 1];
      i += 2;
      continue;
    }
    if (lower === "-argumentlist" || lower === "-args") {
      i++;
      let collected = false;
      while (i < tokens.length) {
        const nextLower = tokens[i].toLowerCase();
        if (
          collected &&
          (nextLower === "-wait" ||
            nextLower === "-filepath" ||
            nextLower === "-file" ||
            START_PROCESS_SWITCH_FLAGS.has(nextLower) ||
            START_PROCESS_VALUE_FLAGS.has(nextLower))
        )
          break;
        argList.push(...tokenizeStartProcessArgs(tokens[i]));
        collected = true;
        i++;
      }
      continue;
    }
    if (START_PROCESS_VALUE_FLAGS.has(lower)) {
      i += 2;
      continue;
    }
    if (lower.startsWith("-")) {
      i++;
      continue;
    }
    positional.push(token);
    i++;
  }

  if (!filePath && positional.length > 0) filePath = positional.shift();
  if (argList.length === 0 && positional.length > 0) {
    for (const value of positional) argList.push(...tokenizeStartProcessArgs(value));
  }
  if (!filePath) return undefined;
  return {
    tokens: [filePath, ...argList],
    background: !hasWait || inheritedBackground,
  };
}

function unwrapCmdStart(
  rest: readonly string[],
  inheritedBackground: boolean,
): { tokens: string[]; background: boolean } | undefined {
  let hasWait = false;
  let i = 1;
  while (i < rest.length) {
    const lower = rest[i].toLowerCase();
    if (lower === "/wait" || lower === "/w") {
      hasWait = true;
      i++;
      continue;
    }
    if (lower === "/d" || lower === "/node" || lower === "/affinity") {
      i += 2;
      continue;
    }
    if (lower.startsWith("/")) {
      i++;
      continue;
    }
    break;
  }
  // Skip an optional window title with spaces (e.g. `cmd /c start "Dev Server" npm run dev`).
  if (i + 1 < rest.length && /\s/.test(rest[i]) && !/[\\/]/.test(rest[i])) i++;
  const inner = rest.slice(i);
  if (inner.length === 0) return undefined;
  return { tokens: inner, background: !hasWait || inheritedBackground };
}

function expandSegment(
  segment: ParsedSegment,
  inheritedBackground: boolean,
  depth: number,
): ExpandedSegment[] {
  const { tokens, nohup } = unwrapCommandTokens(segment.tokens);
  const background = inheritedBackground || segment.background || nohup;
  if (tokens.length === 0) return [];
  if (depth >= MAX_WRAPPER_DEPTH) return [{ tokens, background, raw: segment.raw }];

  const bin = baseBinary(tokens[0]);

  if (bin === "bash" || bin === "sh" || bin === "zsh") {
    let i = 1;
    while (i < tokens.length && tokens[i].startsWith("-")) {
      const flag = tokens[i];
      if (flag === "--") break;
      if (/^-[A-Za-z]*c[A-Za-z]*$/.test(flag)) {
        const inner = tokens[i + 1];
        return inner ? expandCommand(inner, background, depth + 1) : [];
      }
      i++;
    }
  }

  if (bin === "pwsh" || bin === "powershell") {
    let i = 1;
    while (i < tokens.length && tokens[i].startsWith("-")) {
      const lower = tokens[i].toLowerCase();
      if (lower === "-command" || lower === "-c") {
        const rest = tokens.slice(i + 1);
        if (rest.length === 0) return [];
        const inner = rest.length === 1 ? rest[0] : rest.join(" ");
        return expandCommand(inner, background, depth + 1);
      }
      if (lower === "-file" || lower === "-f") break;
      i += PWSH_VALUE_FLAGS.has(lower) ? 2 : 1;
    }
  }

  if (bin === "cmd") {
    let i = 1;
    while (i < tokens.length && tokens[i].startsWith("/")) {
      const lower = tokens[i].toLowerCase();
      if (lower === "/c" || lower === "/k") {
        const rest = tokens.slice(i + 1);
        if (rest.length === 0) return [];
        if (rest[0].toLowerCase() === "start") {
          const started = unwrapCmdStart(rest, background);
          if (!started) return [];
          return expandSegment(
            {
              tokens: started.tokens,
              background: started.background,
              raw: started.tokens.join(" "),
              piped: false,
            },
            started.background,
            depth + 1,
          );
        }
        if (rest.length === 1) return expandCommand(rest[0], background, depth + 1);
        return expandSegment(
          { tokens: rest, background, raw: rest.join(" "), piped: false },
          background,
          depth + 1,
        );
      }
      i++;
    }
  }

  if (bin === "start-process" || bin === "saps") {
    const started = unwrapStartProcess(tokens, background);
    if (started) {
      return expandSegment(
        {
          tokens: started.tokens,
          background: started.background,
          raw: started.tokens.join(" "),
          piped: false,
        },
        started.background,
        depth + 1,
      );
    }
  }

  return [{ tokens, background, raw: segment.raw }];
}

function expandCommand(command: string, inheritedBackground = false, depth = 0): ExpandedSegment[] {
  return splitShellSegments(command).flatMap((segment) =>
    expandSegment(segment, inheritedBackground, depth),
  );
}

function hasHelpOrVersion(tokens: readonly string[]): boolean {
  return tokens.some((token) => HELP_OR_VERSION_FLAGS.has(token));
}

function matchesDevServerOrWatcher(tokens: readonly string[]): boolean {
  if (tokens.length === 0 || hasHelpOrVersion(tokens)) return false;
  const bin = baseBinary(tokens[0]);
  if (IGNORED_BINARIES.has(bin)) return false;

  const rest = tokens.slice(1);
  const firstArg = rest.find((token) => !token.startsWith("-"))?.toLowerCase();

  if (bin === "expo" || bin === "react-native") return firstArg === "start";
  if (bin === "metro")
    return firstArg === undefined || firstArg === "start" || firstArg === "serve";
  if (bin === "vite") {
    const first = rest[0]?.toLowerCase();
    return first !== "build" && first !== "optimize";
  }
  if (DEV_SUBCOMMAND_FRAMEWORKS.has(bin)) return firstArg === "dev";
  if (bin === "webpack") return firstArg === "serve";
  if (bin === "webpack-dev-server" || bin === "nodemon" || bin === "uvicorn" || bin === "air")
    return true;
  if (bin === "tsx") return firstArg === "watch";
  if (bin === "dotnet") return firstArg === "watch";
  if (bin === "flutter") return firstArg === "run";
  if (bin === "rails") return firstArg === "s" || firstArg === "server";
  if (bin === "cargo") {
    const cargoSub = rest
      .find((token) => !token.startsWith("-") && !token.startsWith("+"))
      ?.toLowerCase();
    return cargoSub === "watch";
  }
  if (bin === "flask") {
    let i = 1;
    while (i < tokens.length && tokens[i].startsWith("-")) {
      const lower = tokens[i].toLowerCase();
      i += FLASK_VALUE_FLAGS.has(lower) ? 2 : 1;
    }
    return tokens[i]?.toLowerCase() === "run";
  }
  if (bin === "python" || bin === "python3" || bin === "py") {
    let i = 1;
    while (i < tokens.length && tokens[i].startsWith("-")) {
      const flag = tokens[i];
      if (flag === "-m") {
        const mod = tokens[i + 1]?.toLowerCase();
        if (mod === "http.server" || mod === "uvicorn") return true;
        if (mod === "flask") {
          let j = i + 2;
          while (j < tokens.length && tokens[j].startsWith("-")) {
            const lower = tokens[j].toLowerCase();
            j += FLASK_VALUE_FLAGS.has(lower) ? 2 : 1;
          }
          return tokens[j]?.toLowerCase() === "run";
        }
        return false;
      }
      if (flag === "-c") return false;
      i++;
    }
    return false;
  }

  if (bin === "tsc") {
    return rest.some((token) => token === "--watch" || token === "-w");
  }
  if (bin === "vitest" || bin === "jest") {
    const disabled = rest.some(
      (token) =>
        token === "--run" ||
        token === "--watch=false" ||
        token === "--watchAll=false" ||
        token === "run",
    );
    if (disabled) return false;
    return rest.some((token) => token === "--watch" || token === "--watchAll" || token === "-w");
  }

  if (PACKAGE_MANAGERS.has(bin)) {
    let i = 1;
    while (i < tokens.length && tokens[i].startsWith("-")) {
      const flag = tokens[i];
      i++;
      if (RUNNER_VALUE_FLAGS.has(flag) && i < tokens.length) i++;
    }
    const sub = tokens[i]?.toLowerCase();
    if (sub === "run") {
      const script = tokens[i + 1]?.toLowerCase();
      return !!script && DEV_SERVER_SCRIPTS.has(script);
    }
    return !!sub && DEV_SERVER_SCRIPTS.has(sub);
  }

  return false;
}

function matchesDeviceUiCommand(tokens: readonly string[]): boolean {
  if (tokens.length === 0 || hasHelpOrVersion(tokens)) return false;
  const bin = baseBinary(tokens[0]);
  if (bin === "scrcpy" || bin === "maestro") return true;
  if (tokens.length < 2) return false;
  if (bin === "emulator") {
    const isInfoOnly = tokens.slice(1).some((token) => {
      const lower = token.toLowerCase();
      return (
        lower === "-list-avds" ||
        lower === "--list-avds" ||
        lower === "-version" ||
        lower === "-help" ||
        lower.startsWith("-help-")
      );
    });
    return !isInfoOnly;
  }
  if (bin === "open") {
    for (let i = 1; i < tokens.length; i++) {
      if (tokens[i] === "-a" && i + 1 < tokens.length) {
        const app = baseBinary(tokens[i + 1]);
        if (app === "simulator" || app === "simulator.app") return true;
      }
    }
    return false;
  }
  if (bin === "flutter") {
    const subIndex = tokens.findIndex((token, idx) => idx > 0 && !token.startsWith("-"));
    if (subIndex > 0 && tokens[subIndex]?.toLowerCase() === "emulators") {
      return tokens
        .slice(subIndex + 1)
        .some((token) => token === "--launch" || token.startsWith("--launch="));
    }
    return false;
  }
  if (bin === "xcrun" && tokens[1]?.toLowerCase() === "simctl") {
    const sub = tokens[2]?.toLowerCase();
    if (
      sub &&
      ["boot", "launch", "terminate", "openurl", "ui", "appearance", "privacy"].includes(sub)
    )
      return true;
    // Closing one named device is cleanup. `booted` and `all` can close another session's.
    if (sub === "shutdown") return tokens.length !== 4 || /^(?:-.*|all|booted)$/i.test(tokens[3]);
    if (sub === "io") {
      const ioAction = tokens[4]?.toLowerCase();
      return ioAction === "screenshot" || ioAction === "recordvideo";
    }
    return false;
  }
  if (bin === "adb") {
    let i = 1;
    let named = false;
    while (i < tokens.length && tokens[i].startsWith("-")) {
      const flag = tokens[i];
      i++;
      if (flag === "-s") named = i < tokens.length;
      if ((flag === "-s" || flag === "-t" || flag === "-H" || flag === "-P") && i < tokens.length)
        i++;
    }
    const sub = tokens[i]?.toLowerCase();
    if (sub === "emu") return !named || tokens[i + 1]?.toLowerCase() !== "kill";
    if (sub === "exec-out") {
      const execTokens =
        tokens.length === i + 2 && /\s/.test(tokens[i + 1])
          ? tokenizeSegment(tokens[i + 1])
          : tokens.slice(i + 1);
      return execTokens[0]?.toLowerCase() === "screencap";
    }
    if (sub !== "shell") return false;
    const shellTokens =
      tokens.length === i + 2 && /\s/.test(tokens[i + 1])
        ? tokenizeSegment(tokens[i + 1])
        : tokens.slice(i + 1);
    const shellCmd = shellTokens[0]?.toLowerCase();
    if (
      shellCmd === "screencap" ||
      shellCmd === "monkey" ||
      shellCmd === "uiautomator" ||
      shellCmd === "screenrecord"
    )
      return true;
    if (shellCmd === "input") {
      const inputAction = shellTokens[1]?.toLowerCase();
      return !!inputAction && ["tap", "text", "swipe", "keyevent"].includes(inputAction);
    }
    if (shellCmd === "am") {
      const amAction = shellTokens[1]?.toLowerCase();
      return amAction === "start" || amAction === "start-activity";
    }
    if (shellCmd === "cmd") {
      return shellTokens[1]?.toLowerCase() === "uimode";
    }
    return false;
  }
  if (bin === "idb" && tokens[1]?.toLowerCase() === "ui") {
    const uiAction = tokens[2]?.toLowerCase();
    return !!uiAction && ["tap", "text", "swipe", "button", "key"].includes(uiAction);
  }
  return false;
}

function matchesPortOrProcessKill(segment: ExpandedSegment): boolean {
  const { tokens, raw } = segment;
  if (tokens.length === 0 || hasHelpOrVersion(tokens)) return false;
  const bin = baseBinary(tokens[0]);
  if (bin === "bykit") {
    return (
      tokens[1]?.toLowerCase() === "port" &&
      tokens.slice(2).some((token) => token === "--kill" || token === "-k")
    );
  }
  if (IGNORED_BINARIES.has(bin)) return false;
  if (bin === "stop-process" || bin === "taskkill") return true;
  if (bin === "fuser") {
    return tokens
      .slice(1)
      .some((token) => /^-[A-Za-z]*k[A-Za-z]*$/.test(token) || token.toLowerCase() === "--kill");
  }
  if (bin === "kill" && /\blsof\b/i.test(raw)) return true;
  if (
    (bin === "foreach-object" || bin === "%" || bin === "where-object") &&
    /\bstop-process\b/i.test(raw)
  )
    return true;
  return false;
}

function matchesGithubPrCli(tokens: readonly string[]): boolean {
  if (tokens.length < 3 || hasHelpOrVersion(tokens)) return false;
  if (baseBinary(tokens[0]) !== "gh") return false;
  if (tokens[1]?.toLowerCase() !== "pr") return false;
  const action = tokens
    .slice(2)
    .find((token) => !token.startsWith("-"))
    ?.toLowerCase();
  return !!action && GITHUB_PR_ACTIONS.has(action);
}

function matchesAdhocBrowserCommand(tokens: readonly string[]): boolean {
  if (tokens.length < 2 || hasHelpOrVersion(tokens)) return false;
  const bin = baseBinary(tokens[0]);
  if (bin === "playwright") {
    const sub = tokens[1]?.toLowerCase();
    return !!sub && ["open", "codegen", "screenshot", "pdf"].includes(sub);
  }
  if (HEADLESS_BROWSER_BINARIES.has(bin)) {
    return tokens.slice(1).some((token) => {
      const lower = token.toLowerCase();
      return (
        lower === "--headless" ||
        lower.startsWith("--headless=") ||
        lower === "--screenshot" ||
        lower.startsWith("--screenshot=") ||
        lower === "--dump-dom"
      );
    });
  }
  if (bin === "node" || bin === "python" || bin === "python3") {
    const evalIndex = tokens.findIndex(
      (token) => token === "-e" || token === "--eval" || token === "-c",
    );
    if (evalIndex >= 0) {
      const code = tokens[evalIndex + 1] ?? "";
      // Naming the package only looks for it; a launch call starts a browser.
      return (
        /\b(playwright|puppeteer)/i.test(code) && /\.launch(?:PersistentContext)?\s*\(/.test(code)
      );
    }
  }
  return false;
}

/** Programs that only shorten or arrange what the model reads, as bykit's own paging does. */
const VIEW_FILTERS = new Set(
  "cat head tail sed grep egrep rg sort uniq wc cut tr nl less more select-object select out-string".split(
    " ",
  ),
);
const READ_COMMANDS = new Set("cat head tail nl less more bat get-content gc".split(" "));
const SEARCH_COMMANDS = new Set("grep egrep fgrep select-string sls".split(" "));
/** Steps that cost nothing to send again. Anything else in the command is work that should run. */
const CHEAP_STEPS = new Set(
  "bykit cd set-location pushd popd pwd ls dir get-childitem echo printf write-output write-host wc du stat file test test-path [ [[ true for foreach do done if then else fi { }".split(
    " ",
  ),
);
const GIT_READS = new Set("status diff log show ls-files blame branch rev-parse".split(" "));
/** `find` as a search by name; time, size and actions have no bykit counterpart. */
const FIND_BY_NAME = /^-(?:i?name|i?path|type|maxdepth|mindepth|not|o|a|or|and|prune|print)$/;

/**
 * A pipeline whose only purpose is to show files to the model, in a form bykit covers. Pipes into
 * other programs, redirects, here-documents, `sed -i` and followed logs are work, not reading.
 */
function readsFilesForTheModel(pipeline: readonly ParsedSegment[]): boolean {
  const { raw } = pipeline[0];
  const tokens = [...pipeline[0].tokens];
  while (/^(?:do|then|else|\{|\(|!)$/.test(tokens[0] ?? "")) tokens.shift();
  if (!tokens.length || pipeline[0].background) return false;
  const text = pipeline.map((segment) => segment.raw).join(" | ");
  if (/<<|<\(/.test(text) || />(?!\s*(?:&\d|\/dev\/null|\$null))/.test(unquoted(text)))
    return false;
  if (pipeline.slice(1).some((next) => !VIEW_FILTERS.has(baseBinary(next.tokens[0])))) return false;
  const args = tokens.slice(1).filter((token) => !/^\d*>/.test(token) && token !== "/dev/null");
  const operands = args.filter((token) => !token.startsWith("-") && !/^\d+$/.test(token));
  if (hasHelpOrVersion(tokens) || operands.some((token) => /^\/(?:dev|proc|sys)\//.test(token)))
    return false;
  const bin = baseBinary(tokens[0]);
  if (READ_COMMANDS.has(bin))
    return (
      operands.length > 0 && !args.some((token) => /^(?:-[fF]|--follow.*|-wait)$/i.test(token))
    );
  if (bin === "sed")
    return (
      args.some((token) => /^-[A-Za-z]*n/.test(token)) &&
      !args.some((token) => /^(?:-[A-Za-z]*i|--in-place)/.test(token)) &&
      operands.length > 1
    );
  if (bin === "rg") return operands.length > 0 && !args.some((token) => /^-[A-Za-z]*q/.test(token));
  if (SEARCH_COMMANDS.has(bin))
    return (
      !args.some((token) => /^(?:-[A-Za-z]*q[A-Za-z]*|--quiet)$/.test(token)) &&
      (operands.length > 1 ||
        args.some((token) => /^(?:-[A-Za-z]*[rRef]|--recursive|--include|-path)/.test(token)))
    );
  // `find` in cmd.exe searches text; only the Unix form starts with a folder or a test.
  return (
    bin === "find" &&
    /\s-(?:i?name|i?path|type)\s/.test(raw) &&
    args.filter((token) => /^-[a-z]/.test(token)).every((token) => FIND_BY_NAME.test(token))
  );
}

/** `text` without its quoted parts, so that `>` in a pattern is not read as a redirect. */
const unquoted = (text: string) => text.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''");

/** Whether the command reads files with the shell, and whether it does nothing else. */
function shellFileReads(command: string, depth = 0): { reads: boolean; only: boolean } {
  const pipelines: ParsedSegment[][] = [];
  for (const segment of splitShellSegments(command))
    if (segment.piped && pipelines.length) pipelines.at(-1)!.push(segment);
    else pipelines.push([segment]);
  const found = { reads: false, only: true };
  for (const pipeline of pipelines) {
    const [first, second, inner] = pipeline[0].tokens;
    const bin = baseBinary(first);
    if (
      depth < MAX_WRAPPER_DEPTH &&
      inner &&
      /^(?:ba|z)?sh$/.test(bin) &&
      /^-[a-z]*c$/.test(second)
    ) {
      const nested = shellFileReads(inner, depth + 1);
      found.reads ||= nested.reads;
      found.only &&= nested.only;
    } else if (readsFilesForTheModel(pipeline)) found.reads = true;
    else if (
      !(CHEAP_STEPS.has(bin) || (bin === "git" && GIT_READS.has(second))) &&
      !/^\$?[A-Za-z_]\w*=[^$(]*$/.test(pipeline[0].raw)
    )
      found.only = false;
  }
  return found;
}

const SCRIPT_RUNNERS = new Set(["node", "python", "python3", "py"]);
/** A script that writes a file back with some of its text replaced. */
const replacesFileText = (code: string) =>
  /\bwriteFile(?:Sync)?\(|\.write\(|\.write_text\(/.test(code) &&
  /\.replace(?:All)?\(|\bre\.sub\(/.test(code);

const HERE_DOCUMENT =
  /^([^\n]*?)(?<!<)<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\2([^\n]*)\n(?:[^]*?\n)??[ \t]*\3[ \t]*$/gm;
const RUNS_SHELL_TEXT = /(?:^|[\s;&|(])(?:\S*\/)?(?:(?:ba|z|da)?sh|pwsh|powershell|ssh)(?:\s|$)/;

/** The command without the here-documents it writes; a body that a shell runs stays. */
const withoutHereDocuments = (command: string) =>
  command.replace(HERE_DOCUMENT, (whole, before: string, _quote, _tag, after: string) =>
    RUNS_SHELL_TEXT.test(`${before} ${after}`) ? whole : `${before}${after}`,
  );

/** Whether the shell changes text inside files in a way `bykit replace` covers. */
function shellFileEdits(command: string, shellText: string): boolean {
  // A here-document is a script when an interpreter reads it, or runs the file it was written to.
  if (
    shellText !== command &&
    /(?:^|[\n;&|]\s*)(?:node|python3?|py)\s/.test(shellText) &&
    replacesFileText(command)
  )
    return true;
  return expandCommand(shellText).some(({ tokens }) => {
    const bin = baseBinary(tokens[0]);
    const args = tokens.slice(1);
    if (bin === "sed")
      return args.some((token) => /^(?:-[A-Za-z]*i(?:\..*)?|--in-place.*)$/.test(token));
    if (bin === "perl") return args.some((token) => /^-[A-Za-z]*i(?:\..*)?$/.test(token));
    if (!SCRIPT_RUNNERS.has(bin)) return false;
    const code = args.findIndex((token) => /^(?:-e|--eval|-c)$/.test(token));
    return code >= 0 && replacesFileText(args[code + 1] ?? "");
  });
}

/** Pure policy evaluator shared across every provider PreToolUse hook adapter. */
export function evaluatePreToolUse(input: PreToolUseInput): PreToolUseDecision {
  const tool = input.toolName.trim().toLowerCase();
  if (!SHELL_TOOLS.has(tool)) return { action: "allow" };
  const command = input.command.trim();
  if (!command) return { action: "allow" };

  const shellText = withoutHereDocuments(command);
  const segments = expandCommand(shellText, input.runInBackground === true);
  let foregroundDevServer = false;
  let deviceUi = false;
  let adhocBrowser = false;
  let portKill = false;
  let githubPr = false;
  let sawLsof = false;

  for (const segment of segments) {
    const { tokens } = segment;
    if (tokens.length === 0) continue;
    const bin = baseBinary(tokens[0]);

    if (matchesDevServerOrWatcher(tokens)) {
      if (segment.background) {
        return {
          action: "deny",
          rule: "dev-server",
          reason: `Background shells are killed after a provider timeout and die when the session stops. Start this with conversation_tools_call using id "conversation:devServers.start" and input ${JSON.stringify({ command })} (add expectedPort to detect a taken port) so it runs without a timeout and shows logs and controls in Servers.`,
        };
      }
      foregroundDevServer = true;
      continue;
    }

    if (matchesDeviceUiCommand(tokens)) deviceUi = true;
    if (matchesAdhocBrowserCommand(tokens)) adhocBrowser = true;
    if (matchesPortOrProcessKill(segment)) portKill = true;
    if (bin === "lsof") sawLsof = true;
    if (
      sawLsof &&
      (bin === "kill" || (bin === "xargs" && tokens.slice(1).some((t) => baseBinary(t) === "kill")))
    )
      portKill = true;
    if (matchesGithubPrCli(tokens)) githubPr = true;
  }

  if (deviceUi) {
    return {
      action: "deny",
      rule: "device-ui",
      reason:
        'Bycoda provides managed Devices tools so the owner can watch in the Devices panel. Call conversation_tools_call with id "conversation:devices.open" (starts the hub, boots or selects a simulator/emulator, opens the Devices panel, and claims control), then use conversation:devices.capture, devices.inspect, and devices.action. Use raw emulator/simctl/adb/idb only for builds, installs, port forwards, logs, or test runners. To close a device that you opened, name it: `xcrun simctl shutdown <device id>` or `adb -s <serial> emu kill`.',
    };
  }
  if (adhocBrowser) {
    return {
      action: "deny",
      rule: "browser-adhoc",
      reason:
        'Nothing of this command ran: it starts a browser from the shell (Playwright, Puppeteer or a headless flag). Send its other steps again without that. Available Browser options include "conversation:browser.preview" for shared pages and "conversation:headless.page" for private checks. Automated test suites (playwright test, vitest, jest) remain allowed.',
    };
  }
  const fileReads = input.bykit ? shellFileReads(shellText) : undefined;
  // Writing a file is work, so a command with a here-document is never stopped for its reads.
  if (fileReads?.reads && fileReads.only && !/<<-?\s*['"]?\w/.test(command)) {
    return {
      action: "deny",
      rule: "bykit-reads",
      reason:
        "bykit is on in bycoda and replaces cat, head, tail, sed -n, grep, rg, find and Get-Content for reading and searching files, also in loops and joined commands. This overrides any other advice to read files with shell commands. Nothing of this command ran. Send it again with bykit in their place, joined in one call: bykit read A B:10-80 (several files and line ranges); bykit find 'A|B' DIR (text; --files for names of files only). Pipes into other programs, redirects, edits, builds and tests stay as they are.",
    };
  }
  // Everything below runs. One command can earn several reminders; the first names the rule.
  const reminders: { rule: PreToolHookRule; context: string }[] = [];
  if (foregroundDevServer)
    reminders.push({
      rule: "dev-server",
      context:
        'For persistent dev servers or watchers, prefer conversation_tools_call id "conversation:devServers.start" with input {command, expectedPort?} instead of a shell command so it runs without a provider timeout and shows logs and controls in Servers.',
    });
  if (portKill)
    reminders.push({
      rule: "port-kill",
      context:
        'To inspect or stop a managed dev server or listener, prefer conversation_tools_call with "conversation:devServers.list", "conversation:devServers.stop", or "conversation:devServers.kill" instead of raw process or port kill commands.',
    });
  if (githubPr)
    reminders.push({
      rule: "github-pr",
      context:
        'Bycoda provides managed pull request and inbox tools. Prefer conversation_tools_search / conversation_tools_call for "pullRequests.*" or "inbox.*" instead of raw "gh pr" CLI commands so PR links, reviews, and checks stay tracked in the workspace.',
    });
  if (input.bykit && shellFileEdits(command, shellText))
    reminders.push({
      rule: "bykit-edits",
      context:
        "bykit is on: change text in files with bykit replace OLD NEW PATH --apply (several joined in one command) or your edit tool, not with sed -i, perl or node/python scripts. Read and search with bykit read A B:10-80 and bykit find 'A|B' DIR.",
    });
  else if (fileReads?.reads)
    reminders.push({
      rule: "bykit-reads",
      context:
        "bykit is on: read and search files with bykit read A B:10-80, bykit find 'A|B' DIR and bykit log F, not with cat, head, tail, sed -n, grep, rg or Get-Content. This overrides any other advice about shell reads.",
    });
  if (reminders.length === 0) return { action: "allow" };
  return {
    action: "warn",
    rule: reminders[0].rule,
    context: reminders.map((reminder) => reminder.context).join("\n"),
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function parseProviderPayload(raw: string): PreToolUseInput | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const root = asRecord(parsed);
  if (!root) return undefined;

  const toolCall = asRecord(root.toolCall);
  const toolName =
    typeof root.tool_name === "string"
      ? root.tool_name
      : typeof root.toolName === "string"
        ? root.toolName
        : typeof root.tool === "string"
          ? root.tool
          : typeof toolCall?.name === "string"
            ? toolCall.name
            : "";
  const toolInput =
    asRecord(root.tool_input) ??
    asRecord(root.toolInput) ??
    asRecord(root.input) ??
    asRecord(toolCall?.args);
  const command =
    typeof toolInput?.command === "string"
      ? toolInput.command
      : typeof toolInput?.cmd === "string"
        ? toolInput.cmd
        : typeof toolInput?.CommandLine === "string"
          ? toolInput.CommandLine
          : typeof root.command === "string"
            ? root.command
            : "";
  const runInBackground =
    toolInput?.run_in_background === true ||
    toolInput?.runInBackground === true ||
    root.run_in_background === true ||
    root.runInBackground === true;

  if (!toolName || !command) return undefined;
  return { toolName, command, runInBackground };
}

/** Formats the policy decision in the calling provider's PreToolUse JSON wire shape. */
export function formatPreToolHookOutput(
  provider: PreToolHookProvider,
  rawPayload: string,
  bykit = false,
): string | undefined {
  const input = parseProviderPayload(rawPayload);
  if (!input) return undefined;
  const decision = evaluatePreToolUse({ ...input, bykit });
  if (decision.action === "allow") return undefined;

  if (provider === "generic") {
    return JSON.stringify(
      decision.action === "deny"
        ? { decision: "deny", rule: decision.rule, reason: decision.reason }
        : { decision: "warn", rule: decision.rule, additionalContext: decision.context },
    );
  }

  if (provider === "antigravity") {
    if (decision.action !== "deny") return undefined;
    return JSON.stringify({ decision: "deny", reason: decision.reason });
  }

  // Claude Code and Codex both accept the PreToolUse hookSpecificOutput envelope.
  return JSON.stringify({
    hookSpecificOutput:
      decision.action === "deny"
        ? {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: decision.reason,
          }
        : {
            hookEventName: "PreToolUse",
            additionalContext: decision.context,
          },
  });
}

function normalizeProvider(value: string | undefined): PreToolHookProvider {
  if (value === "codex") return "codex";
  if (value === "antigravity") return "antigravity";
  if (value === "generic") return "generic";
  return "claude";
}

/**
 * CLI entrypoint invoked by provider PreToolUse command hooks
 * (`node host.mjs pre-tool-hook <provider> [--bykit]`).
 * Always fails open (exit 0 with empty stdout) on invalid/oversize input so a hook error never blocks normal work.
 */
export async function runPreToolHookCli(
  providerArg?: string,
  stdin: Readable = process.stdin,
  stdout: Writable = process.stdout,
  bykit = process.argv.includes("--bykit"),
): Promise<void> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    bytes += buf.length;
    if (bytes > MAX_STDIN_BYTES) return;
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return;
  const output = formatPreToolHookOutput(normalizeProvider(providerArg), raw, bykit);
  if (output) stdout.write(`${output}\n`);
}
