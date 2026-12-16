import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { providerLaunch, resolveProvider } from "../process";
import { writeFileAtomic } from "../storage/atomic-write";

const LIST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/** One hook as `codex app-server` reports it from `hooks/list`. */
export interface CodexHookEntry {
  key: string;
  command: string | null;
  source: string;
  isManaged: boolean;
  currentHash: string;
  trustStatus: string;
}

export type BykitCodexTrustResult =
  | "trusted"
  | "already-trusted"
  | "no-hook"
  | "unavailable"
  | "failed";

export interface BykitCodexTrustOptions {
  /** The managed binary that `bykit setup --global --binary <path>` wrote into the hook. */
  binaryPath: string;
  codexHome?: string;
  /** Override for asking Codex which hooks it sees, primarily for tests. */
  listHooks?: () => Promise<CodexHookEntry[]>;
}

const codexHomeDirectory = () => process.env.CODEX_HOME?.trim() || join(homedir(), ".codex");

/** Whether `command` is the Codex hook `bykit setup --global --binary <binaryPath>` writes. */
export function isBykitCodexHookCommand(command: string | null, binaryPath: string): boolean {
  const plain = (text: string) =>
    text.replaceAll("\\", "/").replaceAll('"', "").replaceAll("'", "");
  return command !== null && plain(command) === `${plain(binaryPath)} hook codex --self`;
}

/**
 * Returns `config.toml` with `[hooks.state.'<key>'] trusted_hash` set to `hash`, or `undefined`
 * when the text cannot be changed safely. Only that one table is touched: every other byte,
 * including the review state of other hooks, stays as the user and Codex left it.
 */
export function withTrustedHookHash(config: string, key: string, hash: string): string | undefined {
  // A TOML literal string cannot hold a quote or a line break, and the hash is written bare.
  if (/['\r\n]/.test(key) || !/^sha256:[0-9a-f]{64}$/.test(hash)) return undefined;
  const newline = config.includes("\r\n") ? "\r\n" : "\n";
  const header = `[hooks.state.'${key}']`;
  const lines = config.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === header);
  const entry = `trusted_hash = "${hash}"`;
  if (start < 0) {
    // A basic-string or dotted spelling of the same table would make this a duplicate.
    const spelled = (line: string) =>
      line
        .trim()
        .slice("[hooks.state.".length, -1)
        .replaceAll("\\\\", "\\")
        .replace(/^["']|["']$/g, "");
    if (lines.some((line) => /^\s*\[hooks\.state\./.test(line) && spelled(line) === key))
      return undefined;
    const body = config.length === 0 || /\r?\n$/.test(config) ? config : `${config}${newline}`;
    return `${body}${body.length ? newline : ""}${header}${newline}${entry}${newline}`;
  }
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^\s*\[/.test(lines[index] ?? "")) {
      end = index;
      break;
    }
  }
  const existing = lines.findIndex(
    (line, index) => index > start && index < end && /^\s*trusted_hash\s*=/.test(line),
  );
  if (existing >= 0) lines[existing] = entry;
  else lines.splice(start + 1, 0, entry);
  return lines.join(newline);
}

/** One short-lived `codex app-server` asked for `hooks/list`. */
async function listCodexHooks(codexHome: string): Promise<CodexHookEntry[]> {
  const launch = await providerLaunch(await resolveProvider("codex"), ["app-server"]);
  return await new Promise<CodexHookEntry[]>((resolve, reject) => {
    const child = spawn(launch.command, launch.args, {
      env: { ...process.env, CODEX_HOME: codexHome, BYKIT_DISABLE_HOOK: "1" },
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    let buffer = "";
    let done = false;
    const finish = (error: Error | undefined, hooks: CodexHookEntry[] = []) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      // Closing stdin lets `codex app-server` exit cleanly instead of aborting on a broken pipe.
      child.stdin.end();
      const kill = setTimeout(() => child.kill(), 500);
      kill.unref?.();
      child.once("exit", () => clearTimeout(kill));
      if (error) reject(error);
      else resolve(hooks);
    };
    const timer = setTimeout(() => finish(new Error("Codex hook list timed out")), LIST_TIMEOUT_MS);
    const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
    child.on("error", (error) => finish(error));
    child.on("exit", () => finish(new Error("Codex exited before listing hooks")));
    child.stdin.on("error", () => undefined);
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (buffer.length > MAX_RESPONSE_BYTES)
        return finish(new Error("Codex hook list was too large"));
      let index = buffer.indexOf("\n");
      for (; index >= 0; index = buffer.indexOf("\n")) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        let message: { id?: unknown; result?: unknown; error?: unknown };
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.id === 0) {
          if (message.error) return finish(new Error("Codex refused to initialize"));
          send({ method: "initialized" });
          send({ id: 1, method: "hooks/list", params: { cwds: [codexHome] } });
        } else if (message.id === 1) {
          const data = (message.result as { data?: { hooks?: CodexHookEntry[] }[] } | undefined)
            ?.data;
          if (!Array.isArray(data)) return finish(new Error("Codex hook list was unexpected"));
          return finish(
            undefined,
            data.flatMap((row) => (Array.isArray(row.hooks) ? row.hooks : [])),
          );
        }
      }
    });
    send({
      id: 0,
      method: "initialize",
      params: { clientInfo: { name: "bycoda", title: "Bycoda", version: "0" } },
    });
  });
}

/**
 * Marks Bycoda's own Bykit hook as reviewed in Codex, so Codex runs it without the user
 * opening `/hooks` first. Codex skips an unreviewed or changed hook silently, and the hash
 * changes whenever `bykit setup` rewrites the command.
 *
 * Only a user-level hook whose command is exactly the managed binary's Bykit hook is approved.
 * Hooks from plugins, projects or other tools keep waiting for the user's review.
 */
export async function trustBykitCodexHook(
  options: BykitCodexTrustOptions,
): Promise<BykitCodexTrustResult> {
  const codexHome = options.codexHome ?? codexHomeDirectory();
  let hooks: CodexHookEntry[];
  try {
    hooks = await (options.listHooks ?? (() => listCodexHooks(codexHome)))();
  } catch {
    return "unavailable";
  }
  const own = hooks.filter(
    (hook) =>
      hook.source === "user" &&
      !hook.isManaged &&
      isBykitCodexHookCommand(hook.command, options.binaryPath),
  );
  if (own.length === 0) return "no-hook";
  const pending = own.filter((hook) => hook.trustStatus !== "trusted");
  if (pending.length === 0) return "already-trusted";
  const target = join(codexHome, "config.toml");
  let config: string;
  try {
    config = await readFile(target, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return "failed";
    config = "";
  }
  let next: string | undefined = config;
  for (const hook of pending) {
    next = withTrustedHookHash(next, hook.key, hook.currentHash);
    if (next === undefined) return "failed";
  }
  try {
    await writeFileAtomic(target, next);
  } catch {
    return "failed";
  }
  return "trusted";
}
