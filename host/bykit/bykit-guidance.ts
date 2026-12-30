import { lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import { providerAccountEnvironment } from "../providers/provider-accounts";

type Guidance = { owner: string; child: string };

// Supplements must also appear verbatim in the active managed binary's hint.
// In particular, older find versions reject repeated -e.
const specializedCommands = [
  'bykit sql DB --schema or "SQL"',
  "bykit log FILE",
  "bykit find -c -e P -e Q -g G",
] as const;

/** Only call a Host-managed binary. Never execute a PATH lookup for prompt content. */
export async function readBykitGuidance(binary: string): Promise<Guidance | undefined> {
  try {
    const { stdout } = await execFileAsync(binary, ["setup", "--print-instructions"], {
      timeout: 1500,
      // The agent's start waits for it.
      lane: "turn",
      windowsHide: true,
      maxBuffer: 4096,
      encoding: "utf8",
      env: { ...process.env, BYKIT_READ_ONLY: "1", BYKIT_STATS: "off" },
    });
    const result: unknown = JSON.parse(stdout);
    if (!result || typeof result !== "object" || !("owner" in result) || !("child" in result))
      return undefined;
    const { owner, child } = result;
    if (valid(owner, 183) && valid(child, 148)) return { owner, child };
  } catch {
    // Older releases have no print-instructions option.
  }
  return undefined;
}

function valid(text: unknown, limit: number): text is string {
  return (
    typeof text === "string" &&
    text.length <= limit &&
    /^[\x20-\x7e\n]+$/.test(text) &&
    text.includes("bykit ")
  );
}

// An override shadows the next file, even if it has no Bykit block. Never
// forward any text read from the user's files into Host instructions.
async function nativeBlock(dir: string, names: string[]) {
  for (const name of names) {
    const path = join(dir, name);
    const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!stat) continue;
    if (!stat.isFile() || stat.size > 32768) return undefined;
    const text = await readFile(path, "utf8");
    if (!text.trim()) continue;
    const block = /<!-- bykit:start -->([\s\S]*?)<!-- bykit:end -->/.exec(text)?.[1];
    if (!block?.includes("bykit json") || !block.includes("bykit find")) return undefined;
    return {
      missingCommands: specializedCommands.filter((command) => !block.includes(command)),
      missingInspect: !block.includes("bykit inspect "),
      missingReplace: !block.includes("bykit replace "),
      missingMultiRead: !block.includes("bykit read A B"),
      missingLineLookup:
        block.includes("Symbol: bykit read FILE -s NAME") &&
        !block.includes("bykit find NAME FILE"),
    };
  }
  return undefined;
}

/** Follow setup's native instruction targets and the active provider account. */
export async function nativeBykitGuidance(harness?: string, id?: string, cwd?: string) {
  if (!harness) return undefined;
  try {
    const account = await providerAccountEnvironment({ provider: harness, id });
    const dir = (key: string) =>
      account?.set[key] ||
      (!account?.remove.includes(key) && process.env[key]?.trim()) ||
      undefined;
    const home = account?.set.HOME || homedir();
    const project = ["AGENTS.md"];
    let global: string[] | undefined;
    switch (harness) {
      case "codex":
        project.unshift("AGENTS.override.md");
        global = [dir("CODEX_HOME") || join(home, ".codex"), ...project];
        break;
      case "claude":
        project[0] = "CLAUDE.md";
        global = [dir("CLAUDE_CONFIG_DIR") || join(home, ".claude"), "CLAUDE.md"];
        break;
      case "gemini":
      case "antigravity":
        if (harness === "gemini") project[0] = "GEMINI.md";
        global = [dir("GEMINI_HOME") || join(home, ".gemini"), "GEMINI.md"];
        break;
      case "opencode":
        global = [join(dir("XDG_CONFIG_HOME") || join(home, ".config"), "opencode"), "AGENTS.md"];
        break;
      case "grok":
        global = [dir("GROK_HOME") || join(home, ".grok"), "AGENTS.md"];
        break;
      case "pi":
      case "omp":
        global = [join(home, "." + harness, "agent"), "AGENTS.md"];
        break;
      case "cursor":
      case "hermes":
        break;
      default:
        return undefined;
    }
    const profile = global && (await nativeBlock(global[0], global.slice(1)));
    if (
      !cwd ||
      (profile &&
        !profile.missingLineLookup &&
        !profile.missingInspect &&
        !profile.missingReplace &&
        !profile.missingMultiRead &&
        profile.missingCommands.length === 0)
    )
      return profile;
    // A failed project lookup cannot invalidate a known global block.
    const local = await nativeBlock(cwd, project).catch(() => undefined);
    if (!local || !profile) return local ?? profile;
    return {
      missingCommands: profile.missingCommands.filter((command) =>
        local.missingCommands.includes(command),
      ),
      missingLineLookup: local.missingLineLookup && profile.missingLineLookup,
      missingInspect: local.missingInspect && profile.missingInspect,
      missingReplace: local.missingReplace && profile.missingReplace,
      missingMultiRead: local.missingMultiRead && profile.missingMultiRead,
    };
  } catch {
    return undefined;
  }
}
