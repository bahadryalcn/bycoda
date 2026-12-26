import { describe, expect, it, vi } from "vitest";
import type { MobileAccessStatus } from "../../src/integrations/mobile-access";
import { createEnvironmentRuntime } from "./environment";

const lanReady: MobileAccessStatus = {
  mode: "lan",
  state: "ready",
  endpoint: "http://192.168.1.20:25000",
  lanKey: "a".repeat(64),
  tls: {
    version: 1,
    environmentId: "env-test",
    endpoint: "wss://192.168.1.20:25001/ws",
    bulkBaseUrl: "https://192.168.1.20:25001",
    caSpkiPin: "sha256/lan-pin",
    caGeneration: 1,
    caCertificatePem: "-----BEGIN CERTIFICATE-----\nLAN\n-----END CERTIFICATE-----\n",
  },
};

const tailnetReady: MobileAccessStatus = {
  mode: "tailscale",
  state: "ready",
  endpoint: "http://100.64.0.10:25002",
  lanKey: "b".repeat(64),
  tls: {
    version: 1,
    environmentId: "env-test",
    endpoint: "wss://100.64.0.10:25003/ws",
    bulkBaseUrl: "https://100.64.0.10:25003",
    caSpkiPin: "sha256/tailnet-pin",
    caGeneration: 1,
    caCertificatePem: "-----BEGIN CERTIFICATE-----\nTAILNET\n-----END CERTIFICATE-----\n",
  },
};

function runtime(options: {
  lanStatus: () => Promise<MobileAccessStatus>;
  tailnetStatus: () => Promise<MobileAccessStatus>;
  publicPhoneUrls?: string[];
}) {
  return createEnvironmentRuntime({
    domainDispatcher: { methods: ["environment.describe"] },
    engine: {
      store: {
        environmentId: "env-test",
        deviceAuthorityByHash: async () => undefined,
        db: { persistenceHealth: () => ({ healthy: true }) },
      },
      supportsSteer: () => false,
      supportsItemStop: () => false,
      orchestratorOn: false,
      operatorOn: false,
    },
    webControl: undefined,
    mobileLan: { status: vi.fn(options.lanStatus) },
    mobileTailnet: { status: vi.fn(options.tailnetStatus) },
    tunnels: {
      publicPhoneUrls: () => options.publicPhoneUrls ?? [],
      publicHostUrl: () => undefined,
      publicHostOrigins: () => ["https://box.tail.ts.net"],
    },
    buildIdentity: undefined,
    providers: ["codex"],
    genericAcp: { list: async () => [] },
    managed: { exactGitRewind: { enabled: async () => false } },
    desktop: { live: { groupLock: { ready: () => false } } },
  } as never);
}

describe("createEnvironmentRuntime", () => {
  it("succeeds on environment.describe when mobileLan.status rejects", async () => {
    const { environmentService } = runtime({
      lanStatus: async () => {
        throw new Error("corrupt mobile-lan.json");
      },
      tailnetStatus: async () => tailnetReady,
      publicPhoneUrls: ["https://phone.example.com"],
    });
    const described = await environmentService.describe();
    expect(described.environmentId).toBe("env-test");
    expect(described.publicRoutes).toEqual(["https://box.tail.ts.net"]);
    expect(described.mobileRoutes).toEqual([
      { endpoint: tailnetReady.endpoint, lanKey: tailnetReady.lanKey },
      { endpoint: "https://phone.example.com", public: true },
    ]);
    expect(described.mobileTls).toBeUndefined();
    expect(described.mobileTlsTailnet).toEqual(tailnetReady.tls);
  });

  it("succeeds on environment.describe when mobileTailnet.status rejects", async () => {
    const { environmentService } = runtime({
      lanStatus: async () => lanReady,
      tailnetStatus: async () => {
        throw new Error("corrupt mobile-tailnet.json");
      },
    });
    const described = await environmentService.describe();
    expect(described.mobileRoutes).toEqual([
      { endpoint: lanReady.endpoint, lanKey: lanReady.lanKey },
    ]);
    expect(described.mobileTls).toEqual(lanReady.tls);
    expect(described.mobileTlsTailnet).toBeUndefined();
  });

  it("succeeds on environment.describe when both phone listeners reject", async () => {
    const { environmentService } = runtime({
      lanStatus: async () => {
        throw new Error("lan failed");
      },
      tailnetStatus: async () => {
        throw new Error("tailnet failed");
      },
      publicPhoneUrls: ["https://phone.example.com"],
    });
    const described = await environmentService.describe();
    expect(described.mobileRoutes).toEqual([
      { endpoint: "https://phone.example.com", public: true },
    ]);
    expect(described.mobileTls).toBeUndefined();
    expect(described.mobileTlsTailnet).toBeUndefined();
  });

  it("advertises decisionModels.v1 and inbox.bundle.v1 in environment.describe capabilities", async () => {
    const { environmentService } = runtime({
      lanStatus: async () => lanReady,
      tailnetStatus: async () => tailnetReady,
    });
    const described = await environmentService.describe();
    expect(described.capabilities).toContain("decisionModels.v1");
    expect(described.capabilities).toContain("decision.assist.v1");
    expect(described.capabilities).toContain("inbox.providers.desktop");
    expect(described.capabilities).toContain("inbox.bundle.v1");
    expect(described.capabilities).toEqual(
      expect.arrayContaining([
        "projects.clone.v1",
        "projects.clone.jobs.v1",
        "projects.clone.start",
        "projects.clone.status",
        "projects.clone.cancel",
      ]),
    );
    expect(described.capabilities).toContain("assistant.passiveProfile.v1");
    // Desktops gate SSH device sources on this exact wire string.
    expect(described.capabilities).toContain("devices.sources.ssh.v1");
  });
});
