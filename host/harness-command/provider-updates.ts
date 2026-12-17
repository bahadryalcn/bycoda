import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { HarnessUpdatableProvider } from "../../src/shared/model/host-contracts/harness-command";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { providerLaunch } from "../process";

/** Release feeds and self-updaters of provider CLIs, run by the Host that owns the binary. */

/** Exact texts the desktop matches to tell a busy or cancelled update from a failure. */
export const UPDATE_ALREADY_RUNNING = "harness_update: already updating";
export const UPDATE_CANCELLED = "harness_update: cancelled";

const REGISTRY_URL = "https://registry.npmjs.org";
const CURSOR_INSTALL_URL = "https://cursor.com/install";
const FEED_TIMEOUT_MS = 10_000;
const FEED_MAX_CHARS = 2 * 1024 * 1024;
/** A download plus, for npm installs, a full dependency install. */
const UPDATE_TIMEOUT_MS = 300_000;
const OUTPUT_MAX_BYTES = 8 * 1024 * 1024;
const DETAIL_MAX_CHARS = 4000;

type Feed = { npm: string } | { text: string } | "cursor";

// OpenCode V2 is published separately; the legacy package still reports V1.
const FEEDS: Record<HarnessUpdatableProvider, Feed> = {
  claude: { npm: "@anthropic-ai/claude-code" },
  codex: { npm: "@openai/codex" },
  opencode: { npm: "@opencode/cli" },
  pi: { npm: "@earendil-works/pi-coding-agent" },
  omp: { npm: "@oh-my-pi/pi-coding-agent" },
  cursor: "cursor",
  grok: { text: "https://x.ai/cli/stable" },
  fx: { text: "https://releases.fx.sh/latest.txt" },
};

const UPDATE_ARGS: Record<HarnessUpdatableProvider, readonly string[]> = {
  claude: ["update"],
  codex: ["update"],
  opencode: ["upgrade"],
  pi: ["update", "--self"],
  omp: ["update"],
  cursor: ["update"],
  grok: ["update"],
  fx: ["upgrade"],
};

async function fetchText(url: string, accept: string): Promise<string> {
  const response = await fetch(url, {
    headers: { "User-Agent": "Bycoda", Accept: accept },
    signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`${url} request failed: HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > FEED_MAX_CHARS) throw new Error(`${url} response is too large`);
  return text;
}

async function npmVersion(url: string): Promise<string | undefined> {
  const body: unknown = JSON.parse(await fetchText(url, "application/json"));
  const version = (body as { version?: unknown } | null)?.version;
  return typeof version === "string" && version.trim() ? version.trim() : undefined;
}

const latestInFlight = new Map<HarnessUpdatableProvider, Promise<string>>();

/** The newest release of a provider CLI. Concurrent lookups for the same provider share one request. */
export function latestProviderVersion(provider: HarnessUpdatableProvider): Promise<string> {
  const existing = latestInFlight.get(provider);
  if (existing) return existing;
  const pending = (async () => {
    const feed = FEEDS[provider];
    if (feed === "cursor") {
      const script = await fetchText(CURSOR_INSTALL_URL, "text/plain");
      const build = script.match(/downloads\.cursor\.com\/lab\/([0-9][A-Za-z0-9.-]*)\//)?.[1];
      if (!build) throw new Error("Cursor install script names no build");
      return build;
    }
    if ("npm" in feed) {
      const version = await npmVersion(`${REGISTRY_URL}/${feed.npm}/latest`);
      if (!version) throw new Error("npm registry returned no version");
      return version;
    }
    const line = (await fetchText(feed.text, "text/plain")).split(/\r?\n/)[0]?.trim() ?? "";
    if (!/\d/.test(line) || line.length > 128) throw new Error(`${feed.text} returned no version`);
    return line;
  })();
  latestInFlight.set(provider, pending);
  const done = () => {
    if (latestInFlight.get(provider) === pending) latestInFlight.delete(provider);
  };
  pending.then(done, done);
  return pending;
}

const running = new Map<string, { cancelled: boolean; stop?: () => void }>();

async function updateKey(command: string): Promise<string> {
  const path = await realpath(command).catch(() => command);
  return process.platform === "win32" ? path.toLowerCase() : path;
}

/** Stops the update of this binary that is running now; false when none is. */
export async function cancelProviderUpdate(command: string): Promise<boolean> {
  const slot = running.get(await updateKey(command));
  if (!slot) return false;
  slot.cancelled = true;
  slot.stop?.();
  return true;
}

/** npm's Unix global layout names both the package manager and its prefix. */
function unixNpmPrefix(resolved: string, provider: "codex" | "opencode"): string | undefined {
  const slash = resolved.replaceAll("\\", "/");
  if (process.platform === "win32" || basename(dirname(slash)) !== "bin") return undefined;
  const pkg = dirname(dirname(slash));
  let modules: string | undefined;
  if (provider === "codex" && pkg.endsWith("@openai/codex") && basename(slash) === "codex.js")
    modules = dirname(dirname(pkg));
  else if (provider === "opencode" && basename(pkg) === "opencode-ai") modules = dirname(pkg);
  else if (provider === "opencode" && pkg.endsWith("@opencode/cli"))
    modules = dirname(dirname(pkg));
  if (!modules || basename(modules) !== "node_modules" || basename(dirname(modules)) !== "lib")
    return undefined;
  return dirname(dirname(modules));
}

function numericVersion(text: string): [number, number, number] {
  const found = /(\d+)\.(\d+)\.(\d+)/.exec(text);
  if (!found) throw new Error(`OpenCode reported an invalid version: ${text.trim().slice(0, 80)}`);
  return [Number(found[1]), Number(found[2]), Number(found[3])];
}

function compareVersions(a: number[], b: number[]): number {
  for (let index = 0; index < 3; index += 1)
    if (a[index] !== b[index]) return a[index]! - b[index]!;
  return 0;
}

function validTarget(target: string): void {
  const version = target.startsWith("v") ? target.slice(1) : target;
  if (version.length > 128 || !/^[0-9][0-9A-Za-z.+-]*$/.test(version))
    throw new Error("harness_update: invalid target version");
}

function detailOf(stdout: string, stderr: string): string {
  const clean = (text: string) =>
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .join("\n");
  const detail = [clean(stdout), clean(stderr)].filter(Boolean).join("\n");
  const chars = Array.from(detail);
  return chars.length > DETAIL_MAX_CHARS ? chars.slice(-DETAIL_MAX_CHARS).join("") : detail;
}

function guidance(provider: string, ownedPackage: boolean, detail: string): string {
  if (provider === "codex" && !ownedPackage)
    return "\nUpdate the Codex CLI using the method that installed it, then check its version in Bycoda.";
  if (provider === "cursor" && (detail === "Checking for updates..." || detail === "Update failed"))
    return "\nCursor CLI did not report a cause. Run agent update (or cursor-agent update) in a terminal for this installation, then check its version in Bycoda.";
  return "";
}

type Run = (args: readonly string[]) => Promise<string>;

/** OpenCode V1 cannot install a V2 target with a plain upgrade; verify each stage. */
async function updateOpenCode(
  target: string,
  base: readonly string[],
  installed: string,
  run: Run,
): Promise<string> {
  validTarget(target);
  const targetVersion = numericVersion(target);
  let version = numericVersion(installed);
  if (compareVersions(version, targetVersion) >= 0) return "";
  const withTarget = (value: string) => [base[0]!, value, ...base.slice(1)];
  if (version[0] === 1 && targetVersion[0] >= 2) {
    if (compareVersions(version, [1, 19, 0]) < 0) {
      const bootstrap = await npmVersion(`${REGISTRY_URL}/opencode-ai/latest`);
      if (!bootstrap) throw new Error("No OpenCode V1 bootstrap version returned");
      validTarget(bootstrap);
      const expected = numericVersion(bootstrap);
      if (expected[0] !== 1 || compareVersions(expected, [1, 19, 0]) < 0)
        throw new Error("No OpenCode V1 release supporting migration is available");
      const detail = await run(withTarget(bootstrap));
      version = numericVersion(await run(["--version"]));
      if (version[0] !== 1 || compareVersions(version, [1, 19, 0]) < 0)
        throw new Error(
          `OpenCode V1 bootstrap did not install a migration-capable version. Retry the update.\n${detail}`,
        );
    }
    const detail = await run([...base, "--major"]);
    version = numericVersion(await run(["--version"]));
    if (version[0] < 2)
      throw new Error(
        `OpenCode migration did not install V2. Check the installation permissions and retry.\n${detail}`,
      );
    // --major installs the latest and ignores the target.
    if (compareVersions(version, targetVersion) >= 0) return detail;
  }
  return run(withTarget(target));
}

/**
 * Runs the provider's own updater on `command` (a binary the Host resolved) with stdin closed.
 * One update per binary at a time; cancelling stops the running updater process.
 */
export async function runProviderUpdate(input: {
  provider: HarnessUpdatableProvider;
  command: string;
  targetVersion?: string;
}): Promise<string> {
  const { provider, command } = input;
  const key = await updateKey(command);
  if (running.has(key)) throw new Error(UPDATE_ALREADY_RUNNING);
  const slot: { cancelled: boolean; stop?: () => void } = { cancelled: false };
  running.set(key, slot);
  try {
    const resolved = await realpath(command).catch(() => command);
    const lowered = command.replaceAll("\\", "/").toLowerCase();
    const npmPrefix =
      provider === "opencode" || provider === "codex"
        ? unixNpmPrefix(resolved, provider)
        : undefined;
    let args = [...UPDATE_ARGS[provider]];
    if (provider === "opencode") {
      if (npmPrefix) args = ["upgrade", "--method", "npm"];
      else if (lowered.includes("/.bun/bin/") || lowered.includes("/.bun/install/global/"))
        args = ["upgrade", "--method", "bun"];
    }
    const execute = async (
      program: string,
      programArgs: readonly string[],
      prefix?: string,
    ): Promise<string> => {
      if (slot.cancelled) throw new Error(UPDATE_CANCELLED);
      const launch = await providerLaunch(program, [...programArgs]);
      const env = { ...process.env, ...(prefix ? { NPM_CONFIG_PREFIX: prefix } : {}) };
      const output = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
        (resolve, reject) => {
          const child = execFile(
            launch.command,
            launch.args,
            {
              env,
              timeout: UPDATE_TIMEOUT_MS,
              maxBuffer: OUTPUT_MAX_BYTES,
              windowsHide: true,
              encoding: "utf8",
            },
            (error, stdout, stderr) => {
              const failure = error as
                | (Omit<NodeJS.ErrnoException, "code"> & {
                    code?: string | number;
                    killed?: boolean;
                  })
                | null;
              if (failure && (typeof failure.code !== "number" || failure.killed)) reject(failure);
              else
                resolve({
                  code: typeof failure?.code === "number" ? failure.code : 0,
                  stdout,
                  stderr,
                });
            },
          );
          // Updaters must never wait for input.
          child.stdin?.end();
          slot.stop = () => child.kill();
          if (slot.cancelled) child.kill();
        },
      );
      if (slot.cancelled) throw new Error(UPDATE_CANCELLED);
      if (output.code === 0 && programArgs.length === 1 && programArgs[0] === "--version")
        return output.stdout;
      const detail = detailOf(output.stdout, output.stderr);
      if (output.code === 0) return detail;
      throw new Error(
        `${provider} update failed (exit code: ${output.code}):\n${detail || "Update failed"}${guidance(provider, npmPrefix !== undefined, detail)}`,
      );
    };
    if (provider === "codex" && npmPrefix) {
      const npm = join(npmPrefix, "bin", "npm");
      if (!(await stat(npm).catch(() => undefined))?.isFile())
        throw new Error(
          "npm was not found. Update Codex with the npm installation that owns this CLI.",
        );
      return await execute(npm, ["install", "--global", "@openai/codex@latest"], npmPrefix);
    }
    // shortcut: Homebrew and Windows npm-managed Codex use the plain `codex update`, not the
    // owning package manager; upgrade when those installs need their own updater.
    const run: Run = (runArgs) => execute(command, runArgs, npmPrefix);
    if (provider === "opencode" && input.targetVersion) {
      const installed = await run(["--version"]);
      if (numericVersion(installed)[0] === 1 && numericVersion(input.targetVersion)[0] >= 2) {
        if (lowered.includes("/node_modules/opencode-ai/"))
          throw new Error(
            "OpenCode migration requires the stable opencode launcher path, not a file inside node_modules/opencode-ai. Update the binary path in Settings and retry.",
          );
      }
      return await updateOpenCode(input.targetVersion, args, installed, run);
    }
    return await run(args);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("harness_update:")) throw error;
    if (slot.cancelled) throw new Error(UPDATE_CANCELLED);
    if (error instanceof Error)
      throw new Error(truncateGraphemes(error.message, DETAIL_MAX_CHARS + 400));
    throw error;
  } finally {
    if (running.get(key) === slot) running.delete(key);
  }
}
