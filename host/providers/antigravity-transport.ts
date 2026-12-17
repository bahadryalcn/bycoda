import { stat } from "node:fs/promises";
import { basename } from "node:path";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import { providerLaunch } from "../process";

export type AntigravityTransport = "acp" | "stream-json";

const HELP_DEADLINE_MS = 10_000;
const HELP_MAX_BYTES = 1024 * 1024;
const AGY_CLI = /^(agy|agy\.exe|agy\.cmd)$/i;
// `agy --help` lists subcommands as "  acp   Start the Agent Client Protocol ...".
const ACP_SUBCOMMAND = /^\s+acp\s{2,}\S/m;

type HelpRunner = (path: string) => Promise<string>;

async function runHelp(path: string): Promise<string> {
  const launch = await providerLaunch(path, ["--help"]);
  const { stdout, stderr } = await execFileAsync(launch.command, launch.args, {
    timeout: HELP_DEADLINE_MS,
    maxBuffer: HELP_MAX_BYTES,
    windowsHide: true,
    encoding: "utf8",
    lane: "background",
  });
  return `${stdout}\n${stderr}`;
}

const MAX_DETECTED = 16;
const detected = new Map<string, Promise<boolean>>();

async function binarySignature(path: string): Promise<string> {
  const info = await stat(path, { bigint: true }).catch(() => undefined);
  return info ? [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":") : "missing";
}

/** True when this agy CLI build offers its built-in `acp` server subcommand. */
export async function agySupportsAcp(path: string, run: HelpRunner = runHelp): Promise<boolean> {
  const key = `${path}\0${await binarySignature(path)}`;
  let result = detected.get(key);
  if (!result) {
    // A failing or silent help means an old or broken CLI: headless stream-json still works,
    // but transient timeouts/spawn failures are not cached permanently.
    const probe = run(path).then(
      (help) => ACP_SUBCOMMAND.test(help),
      () => {
        if (detected.get(key) === probe) detected.delete(key);
        return false;
      },
    );
    result = probe;
    while (detected.size >= MAX_DETECTED) detected.delete(detected.keys().next().value!);
    detected.set(key, result);
  }
  return result;
}

let lastTransport: AntigravityTransport | undefined;

/** Steer needs ACP. Before the first resolution the transport is unknown and steer is offered. */
export function antigravitySteerOffered(): boolean {
  return lastTransport !== "stream-json";
}

/** Transport and launch args for a resolved Antigravity binary. */
export async function antigravityLaunch(
  path: string,
  platform: NodeJS.Platform = process.platform,
  run?: HelpRunner,
): Promise<{ transport: AntigravityTransport; args: string[] }> {
  const launch: { transport: AntigravityTransport; args: string[] } = AGY_CLI.test(basename(path))
    ? (await agySupportsAcp(path, run))
      ? { transport: "acp", args: ["acp"] }
      : { transport: "stream-json", args: [] }
    : { transport: "acp", args: platform === "linux" ? ["--uid="] : [] };
  lastTransport = launch.transport;
  return launch;
}
