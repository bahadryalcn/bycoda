import { conversationToolsBridge } from "./conversationToolsBridge";
import type { McpBridge } from "./mcpTransport";
import { formatPreToolHookCommand, type PreToolHookBridgeProvider } from "./preToolHookCommand";

/** The program that starts this Host's command line. */
export type HookPluginSource = Pick<McpBridge, "command" | "args">;
type BuildPlugin = (source: HookPluginSource) => Promise<string | undefined>;

let known: HookPluginSource | undefined;
let buildPlugin: BuildPlugin | undefined;

/**
 * The program is the same for every conversation of a Host, so a lookup that is slow once keeps
 * the last one: a launch without the check would differ and start the provider again.
 */
async function hookSource(sessionId: string): Promise<HookPluginSource | undefined> {
  const bridge = await conversationToolsBridge(sessionId).catch(() => null);
  if (bridge) known = { command: bridge.command, args: bridge.args };
  return known;
}

/** The command check for a provider that takes it as a command line. */
export async function launchHookCommand(
  sessionId: string,
  provider: PreToolHookBridgeProvider,
): Promise<string | undefined> {
  return formatPreToolHookCommand(await hookSource(sessionId), provider);
}

/** The Host builds the folder that carries the command check for providers that take a plugin. */
export function configureHookPlugin(value: BuildPlugin | undefined): void {
  buildPlugin = value;
  known = undefined;
}

/** Undefined when there is no Host or the folder cannot be made; the launch goes on without it. */
export async function hookPluginDir(sessionId: string): Promise<string | undefined> {
  if (!buildPlugin) return undefined;
  const source = await hookSource(sessionId);
  return source
    ? await buildPlugin(source).catch((error: unknown) => {
        console.warn("[bycoda] could not add the command check:", error);
        return undefined;
      })
    : undefined;
}
