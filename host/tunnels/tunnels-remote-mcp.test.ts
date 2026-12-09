import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExternalTunnels } from "./tunnels";
import type { TunnelEvent } from "./tunnel-providers";

const directories: string[] = [];
afterEach(async () => {
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});
async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-tunnels-remote-mcp-"));
  directories.push(directory);
  const callbacks: ((event: TunnelEvent) => void)[] = [];
  const launch = vi.fn((_command, emit: (event: TunnelEvent) => void) => {
    callbacks.push(emit);
    return { stop: vi.fn(async () => emit({ type: "exit" })) };
  });
  const service = new ExternalTunnels(directory, "host-a", origin, {
    credentials: { get: vi.fn(async () => undefined), set: vi.fn(), delete: vi.fn() },
    executable: vi.fn(async () => "/test/provider"),
    probe: vi.fn(async () => true),
    install: vi.fn(async () => "/x"),
    funnelPort: vi.fn(async () => 8443),
    launch,
  });
  return { service, directory, callbacks };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const origin = () => "http://127.0.0.1:3776";

describe("remote MCP access (opt-in)", () => {
  it("is off by default, off after damaged or foreign state, and persists the owner's choice", async () => {
    const s = await setup();
    await s.service.status();
    expect(s.service.allowsRemoteMcp()).toBe(false);
    expect(await s.service.setRemoteMcp({ enabled: true })).toEqual({ remoteMcp: true });
    expect(JSON.parse(await readFile(join(s.directory, "remote-mcp.json"), "utf8"))).toEqual({
      environmentId: "host-a",
      enabled: true,
    });
    const reloaded = new ExternalTunnels(s.directory, "host-a", origin);
    // Unread state counts as off until the service has loaded it.
    expect(reloaded.allowsRemoteMcp()).toBe(false);
    await reloaded.status();
    expect(reloaded.allowsRemoteMcp()).toBe(true);
    await writeFile(join(s.directory, "remote-mcp.json"), "{not json");
    const damaged = new ExternalTunnels(s.directory, "host-a", origin);
    await damaged.status();
    expect(damaged.allowsRemoteMcp()).toBe(false);
    await writeFile(
      join(s.directory, "remote-mcp.json"),
      JSON.stringify({ environmentId: "other-host", enabled: true }),
    );
    const foreign = new ExternalTunnels(s.directory, "host-a", origin);
    await foreign.status();
    expect(foreign.allowsRemoteMcp()).toBe(false);
    // The owner can set it again after the damage.
    expect(await foreign.setRemoteMcp({ enabled: false })).toEqual({ remoteMcp: false });
  });

  it("accepts only a boolean", async () => {
    const s = await setup();
    for (const enabled of ["true", 1, undefined, null])
      await expect(s.service.setRemoteMcp({ enabled })).rejects.toThrow("invalid-target");
    expect(s.service.allowsRemoteMcp()).toBe(false);
  });

  it("admits the origins of live https Host tunnels only while on", async () => {
    const s = await setup();
    await s.service.start({ provider: "cloudflare", target: "host" });
    s.callbacks[0]({ type: "ready", publicUrl: "https://a-b.trycloudflare.com" });
    await s.service.start({ provider: "tailscale", target: "host" });
    s.callbacks[1]({ type: "ready", publicUrl: "https://bab.tail.ts.net:8443" });
    await settle();
    expect(s.service.remoteMcpOrigins()).toEqual([]);
    await s.service.setRemoteMcp({ enabled: true });
    expect(s.service.remoteMcpOrigins()).toEqual([
      "https://a-b.trycloudflare.com",
      "https://bab.tail.ts.net:8443",
    ]);
    // Phones over public tunnels is a separate choice.
    expect(s.service.publicPhoneUrls()).toEqual([]);
    const tunnels = (await s.service.status()).tunnels;
    await s.service.stop({ id: tunnels[0].id });
    expect(s.service.remoteMcpOrigins()).toEqual(["https://bab.tail.ts.net:8443"]);
    await s.service.setRemoteMcp({ enabled: false });
    expect(s.service.remoteMcpOrigins()).toEqual([]);
    await s.service.close();
    expect(s.service.remoteMcpOrigins()).toEqual([]);
  });
});
