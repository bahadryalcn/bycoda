import { errorText } from "../../../../shared/lib/errors";
import { execChild } from "../../core/child";
import type { NativeSessionCapability } from "../../core/controlTurn";

export type NativeOwnedOpenCode = Readonly<{ serviceId: string; referenceId: string }>;

export type OpenCodeV2Service = {
  url: string;
  password?: string;
  nativeOwnedService?: NativeOwnedOpenCode;
};

export function parseOpenCodeServiceUrl(output: string): string | null {
  for (const line of output.split("\n")) {
    const match = line.trim().match(/^(https?:\/\/(?:127\.0\.0\.1|localhost):\d+)\/?$/i);
    if (match?.[1]) return match[1];
  }
  return null;
}

export async function resolveOpenCodeV2ServiceUrl(path: string, cwd: string): Promise<string> {
  const status = await execChild(
    path,
    ["service", "status"],
    cwd,
    "opencode",
    undefined,
    "management",
  ).catch(() => "");
  const existing = parseOpenCodeServiceUrl(status);
  if (existing) return existing;

  const started = await execChild(
    path,
    ["service", "start"],
    cwd,
    "opencode",
    undefined,
    "management",
  ).catch((error: unknown) => {
    throw new Error(`Could not start the OpenCode background service: ${errorText(error)}`);
  });
  const fromStart = parseOpenCodeServiceUrl(started);
  if (fromStart) return fromStart;

  const refreshed = await execChild(
    path,
    ["service", "status"],
    cwd,
    "opencode",
    undefined,
    "management",
  );
  const url = parseOpenCodeServiceUrl(refreshed);
  if (url) return url;
  throw new Error("OpenCode background service did not report a local URL.");
}

/** The Host runs OpenCode; its service is reached by the URL and password the CLI reports. */
export async function resolveOpenCodeV2Service(
  path: string,
  cwd: string,
  _capability?: NativeSessionCapability,
  _purpose?: "utility",
): Promise<OpenCodeV2Service> {
  const url = await resolveOpenCodeV2ServiceUrl(path, cwd);
  const password = (
    await execChild(path, ["service", "get", "password"], cwd, "opencode", undefined, "management")
  ).trim();
  if (!password) {
    throw new Error("OpenCode background service did not report a password.");
  }
  return { url, password };
}
