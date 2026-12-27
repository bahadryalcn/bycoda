import { readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import {
  desktopProviderOrder,
  type DesktopProvider,
  type DesktopDriver,
  type DesktopControlConfiguration,
} from "../../src/shared/model/host-contracts/desktop-control";
import { isPlainDesktopAppName } from "./desktop-control-permission";
import { resolveCodexBinary } from "../../src/integrations/harness/core/child";

export type DesktopProviders = Record<DesktopDriver, boolean> & {
  chatgpt: "running" | "closed" | "unavailable";
};
export type PreparedDriver = Pick<DesktopControlConfiguration, "binaryPath" | "binarySha256">;

export function selectDesktopProvider(
  order: DesktopProvider[],
  providers: DesktopProviders,
  inputAllowed: boolean,
) {
  return order.find((name) =>
    name === "chatgpt"
      ? inputAllowed && providers.chatgpt === "running" && providers["cua-driver"]
      : providers[name],
  );
}

// A settings check never opens an app or captures a window. Actual plugin authorization
// and an exact live window are required again before each input.
export async function chatGptState(): Promise<DesktopProviders["chatgpt"]> {
  try {
    const windows = process.platform === "win32";
    const { stdout } = await execFileAsync(
      windows
        ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tasklist.exe")
        : "/bin/ps",
      windows ? ["/FI", "IMAGENAME eq ChatGPT.exe", "/FO", "CSV", "/NH"] : ["-axo", "comm="],
      { windowsHide: true, timeout: 2500, maxBuffer: 1024 * 1024, lane: "background" },
    );
    if (!/^"ChatGPT\.exe",|\/MacOS\/ChatGPT$/im.test(stdout)) return "closed";
    await resolveCodexBinary();
    const root = join(
      process.env.CODEX_HOME ?? join(homedir(), ".codex"),
      "plugins",
      "cache",
      "openai-bundled",
      "unified-computer-use",
    );
    for (const version of await readdir(root)) {
      const manifest = await readFile(join(root, version, ".mcp.json"), "utf8").catch(
        () => undefined,
      );
      if (!manifest) continue;
      const endpoint = JSON.parse(manifest)?.mcpServers?.cua_repl;
      if (
        endpoint?.enabled !== false &&
        typeof endpoint?.command === "string" &&
        (await stat(endpoint.command).then(
          (file) => file.isFile(),
          () => false,
        ))
      )
        return "running";
    }
  } catch {
    /* Missing CLI, plugin or inventory. Do not install or change permissions. */
  }
  return "unavailable";
}

export async function resolveDesktopProviders(
  config: DesktopControlConfiguration,
  app: string | undefined,
  ports: {
    prepared: (driver: DesktopDriver) => Promise<PreparedDriver | undefined>;
    chat: () => Promise<DesktopProviders["chatgpt"]>;
    verify: (config: DesktopControlConfiguration) => Promise<string>;
  },
  status = false,
) {
  const inputAllowed = !!app && config.allowPhysicalInput && isPlainDesktopAppName(app);
  const order = desktopProviderOrder(config);
  const native = async (driver: DesktopDriver) => {
    if (driver === config.driver) {
      if (
        await ports.verify(config).then(
          () => true,
          () => false,
        )
      )
        return config;
      // A changed custom executable never gets a replacement under its own name.
      if (config.binaryPath) return undefined;
    }
    const helper = await ports.prepared(driver).catch(() => undefined);
    if (!helper) return undefined;
    // A prepared helper's own version is unrelated to the owner configuration revision.
    const candidate = {
      ...config,
      binaryPath: helper.binaryPath,
      binarySha256: helper.binarySha256,
      driver,
    };
    return await ports.verify(candidate).then(
      () => candidate,
      () => undefined,
    );
  };
  const chat = () => ports.chat().catch(() => "unavailable" as const);
  if (!status) {
    // Only the settings inventory needs every helper. ChatGPT and direct CUA share a
    // verified binary, including when the plugin is closed and we fall through.
    let cua: ReturnType<typeof native> | undefined;
    const driver = () => (cua ??= native("cua-driver"));
    for (const selected of order) {
      if (selected === "chatgpt") {
        if (!inputAllowed || (cua && !(await cua))) continue;
        const [configuration, state] = await Promise.all([driver(), chat()]);
        if (configuration && state === "running")
          return { providers: undefined, selected, configuration };
      } else {
        const configuration = await (selected === "cua-driver" ? driver() : native(selected));
        if (configuration) return { providers: undefined, selected, configuration };
      }
    }
    return { providers: undefined, selected: undefined, configuration: config };
  }
  const [agent, cua, chatgpt] = await Promise.all([
    native("agent-desktop"),
    native("cua-driver"),
    chat(),
  ]);
  const providers = { chatgpt, "agent-desktop": !!agent, "cua-driver": !!cua };
  const selected = selectDesktopProvider(order, providers, inputAllowed);
  return {
    providers,
    selected,
    configuration: (selected === "agent-desktop" ? agent : cua) ?? config,
  };
}
