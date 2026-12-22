import { beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, openUrl, featureHost, remoteRequest, remoteSessionFor, openHostToolsWindow } =
  vi.hoisted(() => ({
    invoke: vi.fn(),
    openUrl: vi.fn(),
    featureHost: vi.fn(),
    remoteRequest: vi.fn(),
    remoteSessionFor: vi.fn(),
    openHostToolsWindow: vi.fn(),
  }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));
vi.mock("./hostFeatureClient", () => ({ featureHost }));
vi.mock("./connections", () => ({ remoteRequest, remoteSessionFor }));
vi.mock("../../host-tools/ToolsWorkspace", () => ({ openHostToolsWindow }));
import {
  accessibleDevelopmentUrl,
  isHostDevelopmentUrl,
  isRemoteServerLink,
  openWorkspaceUrl,
  publicLinkSource,
} from "./workspaceUrls";

const cwd = "remote://owner/home/me/app";
const link = "http://localhost:5173/nested?x=1#here";
const opened = "http://localhost:5173/nested?x=1#here";
const server = (id: string, ports: number[], projectId = "project") => ({
  id,
  projectId,
  association: "cwd",
  endpoints: ports.map((port) => ({ port, address: "127.0.0.1", url: "" })),
});
const tunnel = { kind: "tunnel", port: 5173, tls: false, listening: true };
let target: unknown;
let servers: unknown;

beforeEach(() => {
  vi.clearAllMocks();
  target = tunnel;
  servers = [server("web", [5173]), server("api", [3000, 3001]), server("other", [9], "elsewhere")];
  featureHost.mockResolvedValue({
    machine: { id: "mac", environmentId: "owner", name: "Office PC" },
    projectId: "project",
  });
  remoteRequest.mockImplementation(async (_machine: string, method: string) => {
    if (method === "devServers.linkTarget") return target;
    if (servers instanceof Error) throw servers;
    return { status: "ok", servers };
  });
  remoteSessionFor.mockReturnValue("host-session");
  invoke.mockResolvedValue({ url: opened, localPort: 5173 });
  openUrl.mockResolvedValue(undefined);
  openHostToolsWindow.mockResolvedValue(undefined);
});

const hostBrowser = (initialUrl: string) =>
  expect.objectContaining({ initialMachine: "project", initialTab: "browser", initialUrl });

describe("which links could name a private computer", () => {
  it.each([
    "localhost",
    "app.localhost",
    "127.2.3.4",
    "0.0.0.0",
    "[::1]",
    "[::]",
    "[::ffff:127.0.0.1]",
    "10.0.0.8",
    "100.97.82.8",
    "192.168.2.5",
    "studio.tail1234.ts.net",
    "studio.local",
    "studio",
  ])("asks the owning computer about %s", (host) => {
    expect(isHostDevelopmentUrl(`http://${host}:5173/`)).toBe(true);
  });

  it.each([
    "10.example.com",
    "127.example.com",
    "100.97.example.com",
    "192.168.example.com",
    "172.16.example.com",
    "example.com",
    "[2001:db8::1]",
  ])("opens public address %s without a Host request", async (host) => {
    const url = `http://${host}:5173/docs`;
    await openWorkspaceUrl(cwd, url);
    expect(openUrl).toHaveBeenCalledWith(url);
    expect(featureHost).not.toHaveBeenCalled();
  });

  it("offers the server link menu only for another computer's private links", () => {
    expect(isRemoteServerLink(cwd, link)).toBe(true);
    expect(isRemoteServerLink("C:\\app", link)).toBe(false);
    expect(isRemoteServerLink(cwd, "https://example.com/")).toBe(false);
    expect(isRemoteServerLink(cwd, "http://user:secret@localhost:5173/")).toBe(false);
  });
});

describe("opening a server link of a project on another computer", () => {
  it("opens the returned address and asks for the project's other ports", async () => {
    await openWorkspaceUrl(cwd, link, "composer-session");
    expect(featureHost).toHaveBeenCalledWith(cwd, "dev.servers.tunnel.v2");
    expect(remoteRequest).toHaveBeenCalledWith("mac", "devServers.linkTarget", { url: link });
    expect(invoke).toHaveBeenCalledWith("remote_dev_server_url", {
      machineId: "mac",
      environmentId: "owner",
      port: 5173,
      address: undefined,
      tls: false,
      url: link,
      siblings: [3000, 3001],
    });
    expect(openUrl).toHaveBeenCalledWith(opened);
    expect(openHostToolsWindow).not.toHaveBeenCalled();
  });

  it("passes the Host's address and TLS answer through", async () => {
    target = { kind: "tunnel", port: 8443, address: "192.168.2.8", tls: true, listening: true };
    await openWorkspaceUrl(cwd, "https://192.168.2.8:8443/");
    expect(invoke).toHaveBeenCalledWith(
      "remote_dev_server_url",
      expect.objectContaining({ port: 8443, address: "192.168.2.8", tls: true }),
    );
  });

  it("opens without siblings when the server list fails", async () => {
    servers = new Error("scan failed");
    await openWorkspaceUrl(cwd, link);
    expect(invoke).toHaveBeenCalledWith(
      "remote_dev_server_url",
      expect.objectContaining({ siblings: [] }),
    );
  });

  it("opens a link the Host calls external as written", async () => {
    target = { kind: "external" };
    await openWorkspaceUrl(cwd, "http://printer.local/status");
    expect(openUrl).toHaveBeenCalledWith("http://printer.local/status");
    expect(invoke).not.toHaveBeenCalled();
    expect(openHostToolsWindow).not.toHaveBeenCalled();
  });

  it("names the port and computer when nothing is running", async () => {
    target = { ...tunnel, listening: false };
    await expect(openWorkspaceUrl(cwd, link, "composer-session")).rejects.toThrow(
      "Nothing is running on port 5173 on Office PC.",
    );
    expect(openUrl).not.toHaveBeenCalled();
    expect(openHostToolsWindow).not.toHaveBeenCalled();
  });

  it.each([
    ["sharing is turned off", () => (target = { kind: "blocked", reason: "disabled" })],
    ["the port belongs to the Host", () => (target = { kind: "blocked", reason: "own-port" })],
    ["the tunnel cannot start", () => invoke.mockRejectedValue(new Error("bind failed"))],
    [
      "the Host is older",
      () =>
        featureHost.mockImplementation(async (_cwd: string, capability: string) => {
          if (capability === "dev.servers.tunnel.v2") throw new Error("Update bycoda Host");
          return { machine: { id: "mac" }, projectId: "project" };
        }),
    ],
  ])("uses the Host Browser when %s", async (_name, arrange) => {
    arrange();
    await openWorkspaceUrl(cwd, link, "composer-session");
    expect(openHostToolsWindow).toHaveBeenCalledWith({
      cwd,
      sessionId: "host-session",
      composerSessionId: "composer-session",
      title: "localhost:5173",
      initialTab: "browser",
      initialMachine: "project",
      initialUrl: link,
    });
    expect(openUrl).not.toHaveBeenCalled();
  });

  it.each([
    ["0.0.0.0", "127.0.0.1"],
    ["[::]", "[::1]"],
  ])("gives the Host Browser loopback for listen address %s", async (address, loopback) => {
    target = { kind: "blocked", reason: "disabled" };
    await openWorkspaceUrl(cwd, `http://${address}:5173/patients?active#today`);
    expect(openHostToolsWindow).toHaveBeenCalledWith(
      hostBrowser(`http://${loopback}:5173/patients?active#today`),
    );
  });

  it("requires the originating conversation's Host binding", async () => {
    remoteSessionFor.mockReturnValueOnce(undefined);
    await expect(openWorkspaceUrl(cwd, link, "composer-session")).rejects.toThrow(
      "Open a session on this Host before using project tools.",
    );
    expect(featureHost).not.toHaveBeenCalled();
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("opens nothing when the binding changed during the request", async () => {
    remoteSessionFor.mockReturnValueOnce("host-session").mockReturnValueOnce("another-session");
    await expect(openWorkspaceUrl(cwd, link, "composer-session")).rejects.toThrow(
      "Open a session on this Host before using project tools.",
    );
    expect(openHostToolsWindow).not.toHaveBeenCalled();
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("never opens a local fallback when the owning computer is disconnected", async () => {
    featureHost.mockRejectedValue(new Error("Owner disconnected"));
    await expect(openWorkspaceUrl(cwd, link)).rejects.toThrow("Owner disconnected");
    expect(openUrl).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("does not open a local fallback when the Host Browser fails", async () => {
    target = { kind: "blocked", reason: "disabled" };
    openHostToolsWindow.mockRejectedValue(new Error("Browser setup required"));
    await expect(openWorkspaceUrl(cwd, link)).rejects.toThrow("Browser setup required");
    expect(openUrl).not.toHaveBeenCalled();
  });
});

describe("addresses for copying and sharing", () => {
  it("returns the address on this computer, or says why there is none", async () => {
    await expect(accessibleDevelopmentUrl(cwd, link)).resolves.toBe(opened);
    target = { kind: "blocked", reason: "disabled" };
    await expect(accessibleDevelopmentUrl(cwd, link)).rejects.toThrow(
      "Opening server links is turned off on Office PC.",
    );
  });

  it("shares a loopback link without asking, and another private link only if it is the Host", async () => {
    await expect(publicLinkSource(cwd, link)).resolves.toBe("http://localhost:5173");
    expect(featureHost).not.toHaveBeenCalled();
    await expect(publicLinkSource(cwd, "https://studio.local:5173/a")).resolves.toBe(
      "https://localhost:5173",
    );
    target = { kind: "external" };
    await expect(publicLinkSource(cwd, "http://printer.local/")).rejects.toThrow(
      "Office PC does not share this address.",
    );
  });
});

describe("links of a project on this computer", () => {
  it("opens directly", async () => {
    await openWorkspaceUrl("C:\\app", "http://localhost:5173/page", "session");
    await openWorkspaceUrl("C:\\app", "http://0.0.0.0:5173/page");
    await openWorkspaceUrl(cwd, "https://example.com/docs");
    expect(openUrl.mock.calls).toEqual([
      ["http://localhost:5173/page"],
      ["http://127.0.0.1:5173/page"],
      ["https://example.com/docs"],
    ]);
    expect(featureHost).not.toHaveBeenCalled();
  });

  it.each(["http", "https"])("refuses a credentialed %s link", async (protocol) => {
    await expect(
      openWorkspaceUrl(cwd, `${protocol}://user:example@localhost:5173/`),
    ).rejects.toThrow("Choose an HTTP or HTTPS development server URL without credentials.");
    expect(featureHost).not.toHaveBeenCalled();
    expect(openUrl).not.toHaveBeenCalled();
    expect(openHostToolsWindow).not.toHaveBeenCalled();
  });
});
