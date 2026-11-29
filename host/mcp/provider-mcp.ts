import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import type { RemoteProvider } from "../../src/features/connections/model/protocol";
import { providerLaunch, resolveProvider } from "../process";
import { configuredBinary, readProviderBinaryOverrides } from "../providers/provider-binary";
import { loadPtyModule } from "../terminals/terminal-pty";

/**
 * The provider-CLI MCP operations of `mcp.config.call` that need no desktop helper: the Host runs
 * each provider CLI itself with a fixed argv. Everything else in `mcp.config.call` (discover, add,
 * enable, entry read/write) still goes through `native-config.ts`.
 */
export const PROVIDER_MCP_COMMANDS = [
  "claude_mcp_list",
  "codex_mcp_list",
  "claude_mcp_remove",
  "mcp_provider_login",
] as const;
export type ProviderMcpCommand = (typeof PROVIDER_MCP_COMMANDS)[number];

const serverName = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const schemas = {
  claude_mcp_list: z.strictObject({}),
  codex_mcp_list: z.strictObject({}),
  claude_mcp_remove: z.strictObject({
    scope: z.enum(["user", "local", "project"]),
    name: serverName,
    /** Accepted for wire compatibility with the remote form; the scope and name identify the entry. */
    configPath: z.string().max(4096).optional(),
  }),
  mcp_provider_login: z.strictObject({
    provider: z.enum(["claude", "codex", "cursor", "opencode"]),
    // OpenCode names may hold spaces and punctuation; the others are identifiers.
    name: z
      .string()
      .min(1)
      .max(256)
      // eslint-disable-next-line no-control-regex -- control characters never belong in a server name
      .refine((value) => value.trim() !== "" && !/[\u0000-\u001f\u007f]/.test(value)),
  }),
};

/** `claude mcp list` health-checks every server, so it can run well past 30 s on a busy profile. */
const CLAUDE_LIST_TIMEOUT_MS = 90_000;
const CODEX_LIST_TIMEOUT_MS = 30_000;
const REMOVE_TIMEOUT_MS = 30_000;
const LOGIN_TIMEOUT_MS = 180_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const CURSOR_POSITION_QUERY = "\u001b[6n";

type Context = { cwd: string | undefined; dataDir: string };
type ExecFailure = { stdout?: unknown; killed?: boolean; signal?: unknown; code?: unknown };

async function binaryOf(dataDir: string, provider: RemoteProvider): Promise<string> {
  const configured = (await readProviderBinaryOverrides(dataDir))[provider];
  return configured ? configuredBinary(provider, configured, false) : resolveProvider(provider);
}

async function run(
  binary: string,
  args: string[],
  cwd: string,
  timeout: number,
): Promise<{ stdout: string; timedOut: boolean }> {
  const launch = await providerLaunch(binary, args);
  try {
    const { stdout } = await execFileAsync(launch.command, launch.args, {
      cwd,
      timeout,
      maxBuffer: MAX_OUTPUT_BYTES,
      windowsHide: true,
      encoding: "utf8",
      input: "",
    });
    return { stdout: String(stdout), timedOut: false };
  } catch (error) {
    const failure = error as ExecFailure;
    // A CLI stopped at the deadline still printed the lines it finished.
    if (failure.killed === true && typeof failure.stdout === "string")
      return { stdout: failure.stdout, timedOut: true };
    throw error;
  }
}

/** Server names Claude cannot health-check (WebSocket transport), read from its own config files. */
async function configuredWsServers(cwd: string): Promise<string[]> {
  const names: string[] = [];
  const read = async (path: string): Promise<Record<string, unknown> | undefined> => {
    try {
      const value: unknown = JSON.parse(await readFile(path, "utf8"));
      return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  };
  const collect = (servers: unknown) => {
    if (!servers || typeof servers !== "object") return;
    for (const [name, config] of Object.entries(servers)) {
      if (
        (config as { type?: unknown } | null)?.type === "ws" &&
        serverName.safeParse(name).success &&
        !names.includes(name)
      )
        names.push(name);
    }
  };
  const settings = await read(join(homedir(), ".claude.json"));
  if (settings) {
    collect(settings.mcpServers);
    const projects = settings.projects as Record<string, { mcpServers?: unknown }> | undefined;
    collect(projects?.[cwd]?.mcpServers);
  }
  for (let directory = cwd; ; directory = dirname(directory)) {
    collect((await read(join(directory, ".mcp.json")))?.mcpServers);
    const parent = dirname(directory);
    if (parent === directory) break;
    if (await stat(join(directory, ".git")).catch(() => undefined)) break;
  }
  return names;
}

async function claudeList(context: Context, cwd: string) {
  const binary = await binaryOf(context.dataDir, "claude");
  const { stdout, timedOut } = await run(binary, ["mcp", "list"], cwd, CLAUDE_LIST_TIMEOUT_MS);
  let output = stdout.trim();
  if (timedOut && !output.split("\n").some((line) => line.includes(": ")))
    throw new Error(
      `Claude did not report MCP server status within ${CLAUDE_LIST_TIMEOUT_MS / 1000} seconds.`,
    );
  for (const name of await configuredWsServers(cwd))
    if (!output.split("\n").some((line) => line.startsWith(`${name}:`)))
      output += `\n${name}: WebSocket server (open Claude /mcp for status)`;
  return { output, timedOut };
}

/** Names and sign-in state only; transport config can hold secrets and is never returned. */
async function codexList(context: Context, cwd: string) {
  const binary = await binaryOf(context.dataDir, "codex");
  const { stdout } = await run(binary, ["mcp", "list", "--json"], cwd, CODEX_LIST_TIMEOUT_MS).catch(
    () => {
      throw new Error("Codex could not list MCP server status");
    },
  );
  let servers: unknown;
  try {
    servers = JSON.parse(stdout.trim());
  } catch {
    throw new Error("Codex returned unreadable MCP status");
  }
  if (!Array.isArray(servers)) throw new Error("Codex returned unreadable MCP status");
  return servers.flatMap((server: { name?: unknown; auth_status?: unknown }) =>
    typeof server?.name === "string"
      ? [
          {
            name: server.name,
            authStatus: typeof server.auth_status === "string" ? server.auth_status : "",
          },
        ]
      : [],
  );
}

/** Claude refuses to sign in without a terminal, so it runs under a pseudo-terminal nobody sees. */
function loginInTerminal(binary: string, args: string[], cwd: string): Promise<void> {
  const pty = loadPtyModule();
  if (!pty)
    throw new Error("MCP sign-in is unavailable: this Host install has no terminal support.");
  return new Promise((resolve, reject) => {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env))
      if (value !== undefined) env[key] = value;
    const child = pty.spawn(binary, args, {
      name: "xterm-256color",
      cols: 80,
      rows: 24,
      cwd,
      env: { ...env, TERM: "xterm-256color" },
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("MCP sign-in timed out."));
    }, LOGIN_TIMEOUT_MS);
    // Never retain or forward the transcript: it holds callback URLs, state and challenges.
    child.onData((data) => {
      // ConPTY waits for an answer to its cursor query before it prints anything.
      if (data.includes(CURSOR_POSITION_QUERY)) child.write("\u001b[1;1R");
    });
    child.onExit(({ exitCode }) => {
      clearTimeout(timer);
      if (exitCode === 0) resolve();
      else reject(new Error("exit"));
    });
  });
}

async function login(context: Context, cwd: string, provider: string, name: string) {
  const binary = await binaryOf(context.dataDir, provider as RemoteProvider);
  const args = provider === "opencode" ? ["mcp", "auth", name] : ["mcp", "login", name];
  try {
    if (provider === "claude") {
      const launch = await providerLaunch(binary, args);
      await loginInTerminal(launch.command, launch.args, cwd);
    } else await run(binary, args, cwd, LOGIN_TIMEOUT_MS);
  } catch {
    // OAuth stdout/stderr can contain callback URLs, state and challenges; none of it propagates.
    throw new Error(
      "MCP sign-in did not complete. Retry and finish authorization in your browser.",
    );
  }
  return null;
}

/** `args` is validated here; `cwd` is the project folder, or undefined for the global scope. */
export async function providerMcpCommand(
  command: ProviderMcpCommand,
  args: Record<string, unknown>,
  context: Context,
): Promise<unknown> {
  const parsed = schemas[command].safeParse(args);
  if (!parsed.success) throw new Error("Invalid MCP configuration operation.");
  const input = parsed.data as Record<string, string>;
  if (command === "claude_mcp_remove" && !context.cwd && input.scope !== "user")
    throw new Error("This MCP scope requires a project.");
  const cwd = context.cwd ?? homedir();
  switch (command) {
    case "claude_mcp_list":
      return claudeList(context, cwd);
    case "codex_mcp_list":
      return codexList(context, cwd);
    case "claude_mcp_remove": {
      const binary = await binaryOf(context.dataDir, "claude");
      await run(
        binary,
        ["mcp", "remove", input.name!, "--scope", input.scope!],
        cwd,
        REMOVE_TIMEOUT_MS,
      ).catch(() => {
        throw new Error("Could not remove the Claude MCP server.");
      });
      return null;
    }
    case "mcp_provider_login":
      return login(context, cwd, input.provider!, input.name!);
  }
}
