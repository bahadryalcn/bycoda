import { createHash } from "node:crypto";
import { mkdir, utimes } from "node:fs/promises";
import { join } from "node:path";
import {
  configureHookPlugin,
  type HookPluginSource,
} from "../../src/integrations/harness/core/launchHooks";
import {
  formatPreToolHookCommand,
  HOOK_TIMEOUT_SECONDS,
} from "../../src/integrations/harness/core/preToolHookCommand";
import { writeFileAtomic } from "../storage/atomic-write";

/** Asks the Host's command check about one shell command. Fails open, like the check itself. */
const checkScript = ({
  command,
  args,
}: HookPluginSource) => `import { spawn } from "node:child_process";
const [program, ...args] = ${JSON.stringify([command, ...args, "pre-tool-hook", "generic"])};
export const refusal = (input, cwd) =>
  new Promise((resolve) => {
    if (typeof input?.command !== "string") return resolve(undefined);
    let output = "";
    const child = spawn(program, args, {
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
      timeout: ${HOOK_TIMEOUT_SECONDS * 1000},
    });
    child.on("error", () => resolve(undefined));
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stdin.on("error", () => undefined);
    child.on("close", () => {
      try {
        const answer = JSON.parse(output);
        resolve(answer.decision === "deny" ? answer.reason : undefined);
      } catch {
        resolve(undefined);
      }
    });
    child.stdin.end(JSON.stringify({ tool_name: "shell", tool_input: input, cwd }));
  });
`;
const OPENCODE_PLUGIN = `import { refusal } from "./check.mjs";
export default {
  id: "bycoda.command-check",
  setup: async (context) => {
    await context.tool.hook("execute.before", async (call) => {
      if (call.tool !== "shell" && call.tool !== "bash") return;
      const input = call.input?.workdir ? call.input : { ...call.input, workdir: process.cwd() };
      const reason = await refusal(input, process.cwd());
      if (reason) throw new Error(reason);
    });
  },
};
`;
const PI_EXTENSION = `import { refusal } from "./check.mjs";
export default function (pi) {
  pi.on("tool_call", async (event, context) => {
    if (event.toolName !== "bash") return;
    const reason = await refusal(event.input, context?.cwd ?? process.cwd());
    if (reason) return { block: true, reason };
  });
}
`;

/**
 * One plugin folder that adds the command check to a Grok, OpenCode 2 or Pi process whose launch
 * names it. No file of the owner changes, and their own plugins load beside it. Named by its
 * content and pruned with the skill views once no launch has used it for a month.
 */
export async function prepareHookPlugin(
  root: string,
  source: HookPluginSource,
): Promise<string | undefined> {
  const grokCommand = formatPreToolHookCommand(source, "grok");
  if (!grokCommand) return undefined;
  const files: Record<string, string> = {
    // Grok
    "plugin.json": JSON.stringify({
      name: "bycoda-hooks",
      version: "1.0.0",
      description: "Bycoda command check",
    }),
    "hooks/hooks.json": JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [{ type: "command", command: grokCommand, timeout: HOOK_TIMEOUT_SECONDS }],
          },
        ],
      },
    }),
    // OpenCode 2
    "package.json": JSON.stringify({
      name: "bycoda-hooks",
      version: "1.0.0",
      type: "module",
      main: "./index.js",
      exports: { ".": "./index.js", "./server": "./index.js" },
    }),
    "index.js": OPENCODE_PLUGIN,
    // Pi
    "pi.js": PI_EXTENSION,
    "check.mjs": checkScript(source),
  };
  const id = createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 16);
  const base = join(root, id);
  const dir = join(base, "bycoda-hooks");
  await mkdir(join(dir, "hooks"), { recursive: true });
  for (const [name, text] of Object.entries(files)) await writeFileAtomic(join(dir, name), text);
  const now = new Date();
  await utimes(base, now, now);
  return dir;
}

export function connectHookPlugin(dataDir: string): void {
  const made = new Map<string, Promise<string | undefined>>();
  configureHookPlugin((source) => {
    const key = JSON.stringify([source.command, source.args]);
    const pending = made.get(key) ?? prepareHookPlugin(join(dataDir, "skill-views"), source);
    made.set(key, pending);
    pending.catch(() => made.delete(key));
    return pending;
  });
}
