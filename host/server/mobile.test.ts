import { expect, it, vi } from "vitest";
import { createMobileRuntime } from "./mobile";

function runtime(
  options: {
    address?: unknown;
    delegated?: boolean;
    tunnelsOverride?: Record<string, unknown>;
  } = {},
) {
  const externalMcp = vi.fn(async (mcpUrl?: string) =>
    mcpUrl ? { externalMcp: { servers: [{ name: "fake-a" }] } } : undefined,
  );
  const address =
    "address" in options ? options.address : { address: "127.0.0.1", family: "IPv4", port: 4321 };
  const mobile = createMobileRuntime({
    engine: {
      store: { environmentId: "env-test", ready: Promise.resolve(), db: { exec: async () => {} } },
    },
    server: { address: () => address },
    featureDirectory: "unused",
    tunnelsOverride: options.tunnelsOverride ?? {},
    mcpHub: { externalMcp, setDiscoveryRedactor: vi.fn() },
    social: { isDelegated: async () => options.delegated ?? false },
  } as never);
  return { externalMcp, describe: mobile.mcpBridgeMetadata, mobile };
}

it("publishes hub servers in the conversation describe only for the local broker url", async () => {
  const { externalMcp, describe } = runtime();
  const conversation = await describe("conversation");
  expect(conversation).toMatchObject({
    mcpUrl: "http://127.0.0.1:4321/mcp/conversation",
    externalMcp: { servers: [{ name: "fake-a" }] },
  });
  expect(externalMcp).toHaveBeenCalledWith("http://127.0.0.1:4321/mcp/conversation");
});

it("leaves runtime-logs and social describes without hub servers", async () => {
  const { externalMcp, describe } = runtime();
  expect(await describe("runtime-logs")).not.toHaveProperty("externalMcp");
  expect(await describe("social")).not.toHaveProperty("externalMcp");
  expect(externalMcp).not.toHaveBeenCalled();
});

it("omits the mcp url and hub servers when the host is not on loopback", async () => {
  const { externalMcp, describe } = runtime({
    address: { address: "192.168.1.5", family: "IPv4", port: 4321 },
  });
  const result = await describe("conversation");
  expect(result).not.toHaveProperty("mcpUrl");
  expect(result).not.toHaveProperty("externalMcp");
  expect(externalMcp).not.toHaveBeenCalled();
});

it("includes and deduplicates the Host Quick Tunnel origin in proofOrigins", async () => {
  let hostTunnel: string | undefined = "https://desk.trycloudflare.com";
  let phoneTunnels: string[] = [];
  const { mobile } = runtime({
    tunnelsOverride: {
      publicHostUrl: () => hostTunnel,
      publicPhoneUrls: () => phoneTunnels,
      allowsPhonesOverPublic: () => phoneTunnels.length > 0,
    },
  });
  const proofOrigins = (
    mobile.mobilePairing as unknown as { store: { proofOrigins: () => Promise<string[]> } }
  ).store.proofOrigins;

  // Included even when phonesOverPublic is off (publicPhoneUrls is empty).
  expect(await proofOrigins()).toEqual([
    "http://127.0.0.1:4321",
    "http://localhost:4321",
    "http://[::1]:4321",
    "https://desk.trycloudflare.com",
  ]);

  // Deduplicated when phonesOverPublic is on and publicPhoneUrls also lists it.
  phoneTunnels = ["https://desk.trycloudflare.com", "https://box.tail.ts.net"];
  expect(await proofOrigins()).toEqual([
    "http://127.0.0.1:4321",
    "http://localhost:4321",
    "http://[::1]:4321",
    "https://desk.trycloudflare.com",
    "https://box.tail.ts.net",
  ]);

  // Non-HTTPS values are ignored.
  hostTunnel = "http://desk.trycloudflare.com";
  phoneTunnels = [];
  expect(await proofOrigins()).toEqual([
    "http://127.0.0.1:4321",
    "http://localhost:4321",
    "http://[::1]:4321",
  ]);
});
