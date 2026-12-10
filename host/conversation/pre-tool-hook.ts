import type { Readable, Writable } from "node:stream";

export type PreToolHookProvider = "claude" | "codex" | "generic";
export type PreToolHookRule = "dev-server" | "device-ui" | "browser-adhoc";

export type PreToolUseInput = {
  toolName: string;
  command: string;
  runInBackground?: boolean;
};

export type PreToolUseDecision =
  | { action: "allow" }
  | { action: "deny"; rule: PreToolHookRule; reason: string }
  | { action: "warn"; rule: PreToolHookRule; context: string };

const MAX_STDIN_BYTES = 256 * 1024;
const SHELL_TOOLS = new Set(["bash", "shell", "exec_command", "run_command", "terminal"]);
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

type ParsedSegment = {
  tokens: string[];
  background: boolean;
  raw: string;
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

  const pushSegment = (end: number, background: boolean) => {
    const raw = command.slice(start, end).trim();
    if (!raw) return;
    const tokens = tokenizeSegment(raw);
    if (tokens.length > 0) segments.push({ tokens, background, raw });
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

/** Strips leading env vars, wrapper builtins, and `npx`/`pnpx`/`bunx`/`yarn dlx`/`npm exec`. */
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
    break;
  }

  return { tokens: tokens.slice(index), nohup };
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
  if (bin === "webpack-dev-server" || bin === "nodemon") return true;
  if (bin === "tsx") return firstArg === "watch";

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
  if (tokens.length < 2 || hasHelpOrVersion(tokens)) return false;
  const bin = baseBinary(tokens[0]);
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
    if (sub && ["boot", "launch", "terminate", "openurl", "ui"].includes(sub)) return true;
    if (sub === "io") {
      const ioAction = tokens[4]?.toLowerCase();
      return ioAction === "screenshot" || ioAction === "recordvideo";
    }
    return false;
  }
  if (bin === "adb") {
    let i = 1;
    while (i < tokens.length && tokens[i].startsWith("-")) {
      const flag = tokens[i];
      i++;
      if ((flag === "-s" || flag === "-t" || flag === "-H" || flag === "-P") && i < tokens.length)
        i++;
    }
    const sub = tokens[i]?.toLowerCase();
    if (sub === "emu") return true;
    if (sub !== "shell") return false;
    const shellCmd = tokens[i + 1]?.toLowerCase();
    if (shellCmd === "screencap" || shellCmd === "monkey") return true;
    if (shellCmd === "input") {
      const inputAction = tokens[i + 2]?.toLowerCase();
      return !!inputAction && ["tap", "text", "swipe", "keyevent"].includes(inputAction);
    }
    return false;
  }
  if (bin === "idb" && tokens[1]?.toLowerCase() === "ui") {
    const uiAction = tokens[2]?.toLowerCase();
    return !!uiAction && ["tap", "text", "swipe", "button", "key"].includes(uiAction);
  }
  return false;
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
      return /\b(playwright|puppeteer)\b/i.test(code);
    }
  }
  return false;
}

/** Pure policy evaluator shared across every provider PreToolUse hook adapter. */
export function evaluatePreToolUse(input: PreToolUseInput): PreToolUseDecision {
  const tool = input.toolName.trim().toLowerCase();
  if (!SHELL_TOOLS.has(tool)) return { action: "allow" };
  const command = input.command.trim();
  if (!command) return { action: "allow" };

  const segments = splitShellSegments(command);
  let foregroundDevServer = false;
  let deviceUi = false;
  let adhocBrowser = false;

  for (const segment of segments) {
    const { tokens, nohup } = unwrapCommandTokens(segment.tokens);
    if (tokens.length === 0) continue;

    if (matchesDevServerOrWatcher(tokens)) {
      const isBackground = input.runInBackground === true || segment.background || nohup;
      if (isBackground) {
        return {
          action: "deny",
          rule: "dev-server",
          reason: `Background shells are killed after a provider timeout and die when the session stops. Start this with conversation_tools_call using id "conversation:devServers.start" and input ${JSON.stringify({ command })} (check conversation:devServers.list first) so it runs without a timeout and shows logs and controls in Servers.`,
        };
      }
      foregroundDevServer = true;
      continue;
    }

    if (matchesDeviceUiCommand(tokens)) deviceUi = true;
    if (matchesAdhocBrowserCommand(tokens)) adhocBrowser = true;
  }

  if (deviceUi) {
    return {
      action: "deny",
      rule: "device-ui",
      reason:
        'Bycoda provides managed Devices tools so the owner can watch in the Devices panel. Call conversation_tools_call with id "conversation:devices.open" (starts the hub, boots or selects a simulator/emulator, opens the Devices panel, and claims control), then use conversation:devices.capture, devices.inspect, and devices.action. Use raw emulator/simctl/adb/idb only for builds, installs, port forwards, logs, or test runners.',
    };
  }
  if (adhocBrowser) {
    return {
      action: "deny",
      rule: "browser-adhoc",
      reason:
        'Use Bycoda\'s managed Browser tools instead of ad-hoc Playwright/Puppeteer or standalone headless browser commands. Call conversation_tools_call with id "conversation:browser.preview" for a visible Browser panel preview or "conversation:headless.page" for a quick private DOM/console/eval check. Automated test suites (playwright test, vitest, jest) remain allowed.',
    };
  }
  if (foregroundDevServer) {
    return {
      action: "warn",
      rule: "dev-server",
      context:
        'For persistent dev servers or watchers, prefer conversation_tools_call id "conversation:devServers.start" (check conversation:devServers.list first) instead of a shell command so it runs without a provider timeout and shows logs and controls in Servers.',
    };
  }
  return { action: "allow" };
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

  const toolName =
    typeof root.tool_name === "string"
      ? root.tool_name
      : typeof root.toolName === "string"
        ? root.toolName
        : typeof root.tool === "string"
          ? root.tool
          : "";
  const toolInput = asRecord(root.tool_input) ?? asRecord(root.toolInput) ?? asRecord(root.input);
  const command =
    typeof toolInput?.command === "string"
      ? toolInput.command
      : typeof toolInput?.cmd === "string"
        ? toolInput.cmd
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
): string | undefined {
  const input = parseProviderPayload(rawPayload);
  if (!input) return undefined;
  const decision = evaluatePreToolUse(input);
  if (decision.action === "allow") return undefined;

  if (provider === "generic") {
    return JSON.stringify(
      decision.action === "deny"
        ? { decision: "deny", rule: decision.rule, reason: decision.reason }
        : { decision: "warn", rule: decision.rule, additionalContext: decision.context },
    );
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
  if (value === "generic") return "generic";
  return "claude";
}

/**
 * CLI entrypoint invoked by provider PreToolUse command hooks (`node host.mjs pre-tool-hook <provider>`).
 * Always fails open (exit 0 with empty stdout) on invalid/oversize input so a hook error never blocks normal work.
 */
export async function runPreToolHookCli(
  providerArg?: string,
  stdin: Readable = process.stdin,
  stdout: Writable = process.stdout,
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
  const output = formatPreToolHookOutput(normalizeProvider(providerArg), raw);
  if (output) stdout.write(`${output}\n`);
}
