import { invoke } from "@tauri-apps/api/core";
import { openExternal } from "../../../platform/tauri/openExternal";
import { t } from "../../../shared/i18n";
import type { LinkTarget } from "../../../shared/model/host-contracts/dev-servers";
import { featureHost } from "./hostFeatureClient";
import { remoteRequest, remoteSessionFor } from "./connections";
import { parseRemotePath } from "./remoteProjects";
import type { DevServerScan } from "../../host-tools/devServerTypes";

const LINK_CAPABILITY = "dev.servers.tunnel.v2";
const MAX_SIBLING_PORTS = 8;

function developmentHostname(url: URL): string {
  return url.hostname.replace(/^\[|\]$|\.$/g, "");
}

function isLoopbackDevelopmentHost(host: string): boolean {
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    ["::1", "::", "0.0.0.0"].includes(host) ||
    /^::ffff:7f[a-f0-9]{2}:/.test(host) ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  );
}

function loopbackUrl(url: URL): string {
  if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
  if (url.hostname === "[::]") url.hostname = "[::1]";
  return url.href;
}

/** Whether a link could name a private computer. Only the Host decides whether it names its own. */
export function isHostDevelopmentUrl(input: string): boolean {
  try {
    const url = new URL(input);
    if (!["http:", "https:"].includes(url.protocol)) return false;
    const host = developmentHostname(url);
    return (
      isLoopbackDevelopmentHost(host) ||
      /^10(?:\.\d{1,3}){3}$/.test(host) ||
      /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d{1,3}){2}$/.test(host) ||
      /^192\.168(?:\.\d{1,3}){2}$/.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}$/.test(host) ||
      /^(fc|fd)[a-f0-9]{2}:/.test(host) ||
      host.endsWith(".ts.net") ||
      host.endsWith(".local") ||
      // A single-label name resolves only on a private network.
      !/[.:]/.test(host)
    );
  } catch {
    return false;
  }
}

/** A chat link that may name a server on the other computer that runs this project. */
export function isRemoteServerLink(cwd: string | undefined, href: string): boolean {
  if (!cwd || !parseRemotePath(cwd) || !isHostDevelopmentUrl(href)) return false;
  const url = new URL(href);
  return !url.username && !url.password;
}

function developmentUrl(input: string): URL {
  const url = new URL(input);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new Error("Choose an HTTP or HTTPS development server URL without credentials.");
  return url;
}

/** Ports of the same project's other servers, so a page can reach its own API. */
async function siblingPorts(machineId: string, projectId: string, port: number) {
  try {
    const scan = await remoteRequest<DevServerScan>(machineId, "devServers.list", { projectId });
    if (scan.status !== "ok") return [];
    const ports = scan.servers
      .filter((server) => server.projectId === projectId && server.association !== "uncertain")
      .flatMap((server) => server.endpoints.map((endpoint) => endpoint.port));
    return [...new Set(ports)].filter((other) => other !== port).slice(0, MAX_SIBLING_PORTS);
  } catch {
    return [];
  }
}

type LinkReach =
  | { kind: "url"; url: string }
  | { kind: "external" }
  /** This computer cannot reach it directly; `reason` says why. */
  | { kind: "hostBrowser"; reason: unknown };

/** How the viewing computer reaches a private link of a project on another computer. */
async function reachRemoteLink(cwd: string, input: string): Promise<LinkReach> {
  let host: Awaited<ReturnType<typeof featureHost>>;
  let target: LinkTarget;
  try {
    host = await featureHost(cwd, LINK_CAPABILITY);
    target = await remoteRequest<LinkTarget>(host.machine.id, "devServers.linkTarget", {
      url: input,
    });
  } catch (reason) {
    return { kind: "hostBrowser", reason };
  }
  const { machine, projectId } = host;
  if (target.kind === "external") return { kind: "external" };
  if (target.kind === "blocked") {
    const reason =
      target.reason === "disabled"
        ? t("Opening server links is turned off on {p0}.", { p0: machine.name })
        : t("{p0} does not share this address.", { p0: machine.name });
    return { kind: "hostBrowser", reason: new Error(reason) };
  }
  if (!target.listening)
    throw new Error(
      t("Nothing is running on port {p0} on {p1}.", { p0: target.port, p1: machine.name }),
    );
  try {
    const opened = await invoke<{ url: string; localPort: number }>("remote_dev_server_url", {
      machineId: machine.id,
      environmentId: machine.environmentId,
      port: target.port,
      address: target.address,
      tls: target.tls,
      url: input,
      siblings: await siblingPorts(machine.id, projectId, target.port),
    });
    return { kind: "url", url: opened.url };
  } catch (reason) {
    return { kind: "hostBrowser", reason };
  }
}

/** Returns a URL that works on the viewing computer, or says why there is none. */
export async function accessibleDevelopmentUrl(cwd: string, input: string): Promise<string> {
  const url = developmentUrl(input);
  if (!parseRemotePath(cwd)) return loopbackUrl(url);
  if (!isHostDevelopmentUrl(input)) return input;
  const reach = await reachRemoteLink(cwd, input);
  if (reach.kind === "hostBrowser") throw reach.reason;
  return reach.kind === "url" ? reach.url : input;
}

/** The loopback origin a public link for this server link has to forward to. */
export async function publicLinkSource(cwd: string, input: string): Promise<string> {
  const url = developmentUrl(input);
  let port = url.port || (url.protocol === "https:" ? "443" : "80");
  if (!isLoopbackDevelopmentHost(developmentHostname(url))) {
    const { machine } = await featureHost(cwd, LINK_CAPABILITY);
    const target = await remoteRequest<LinkTarget>(machine.id, "devServers.linkTarget", {
      url: input,
    });
    if (target.kind !== "tunnel")
      throw new Error(t("{p0} does not share this address.", { p0: machine.name }));
    port = String(target.port);
  }
  return `${url.protocol}//localhost:${port}`;
}

/**
 * Open a link from a project. A server on the project's other computer opens in this computer's
 * browser; when that is not possible it opens in the originating project's Host Browser.
 */
export async function openWorkspaceUrl(
  cwd: string | undefined,
  input: string,
  composerSessionId?: string,
) {
  if (!cwd || !isHostDevelopmentUrl(input)) return openExternal(input);
  const url = developmentUrl(input);
  if (!parseRemotePath(cwd)) return openExternal(loopbackUrl(url));

  const sessionId = composerSessionId ? remoteSessionFor(composerSessionId) : undefined;
  const missingSession = "Open a session on this Host before using project tools.";
  if (composerSessionId && !sessionId) throw new Error(missingSession);
  const assertSameBinding = () => {
    if (composerSessionId && remoteSessionFor(composerSessionId) !== sessionId)
      throw new Error(missingSession);
  };
  const reach = await reachRemoteLink(cwd, input);
  assertSameBinding();
  if (reach.kind === "external") return openExternal(input);
  if (reach.kind === "url") return openExternal(reach.url);
  await featureHost(cwd, "browser.shared");
  const { openHostToolsWindow } = await import("../../host-tools/ToolsWorkspace");
  assertSameBinding();
  await openHostToolsWindow({
    cwd,
    sessionId: sessionId ?? "",
    composerSessionId,
    title: url.host,
    initialTab: "browser",
    initialMachine: "project",
    initialUrl: loopbackUrl(url),
  });
}
