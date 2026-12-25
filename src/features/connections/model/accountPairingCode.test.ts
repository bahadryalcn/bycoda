import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileAccessStatus } from "../../../integrations/mobile-access";
import { createAccountPairingCode } from "./accountPairingCode";
import { readDesktopPairingCode } from "./connectSchemePairing";
import type { PhonePairingApi } from "./phonePairingTypes";
import type { RemoteMachine } from "./protocol";

const { remoteRequest } = vi.hoisted(() => ({ remoteRequest: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));
vi.mock("./connections", () => ({ remoteRequest, refreshRemoteMachines: vi.fn() }));
vi.mock("./remoteHealth", () => ({ notifyRemoteRecovered: vi.fn() }));

const machine = {
  id: "m1",
  name: "This computer (local sync)",
  environmentId: "env-1",
  endpoint: "http://127.0.0.1:3776",
} as RemoteMachine;
const KEY = "ab".repeat(32);
const caPin = `sha256/${"A".repeat(43)}=`;
const expiresAt = () => new Date(Date.now() + 60_000).toISOString();
const tailscale: MobileAccessStatus = {
  state: "ready",
  mode: "tailscale",
  endpoint: "http://100.101.102.103:3778",
  lanKey: KEY,
};
const lan: MobileAccessStatus = {
  state: "ready",
  mode: "lan",
  endpoint: "http://192.168.1.5:4000",
  lanKey: KEY,
};

function api(access: Record<string, MobileAccessStatus | Error>) {
  return {
    access: vi.fn(async (_m, mode = "lan") => {
      const value = access[mode]!;
      if (value instanceof Error) throw value;
      return value;
    }),
    enable: vi.fn(async (_m, mode = "lan") => (mode === "lan" ? lan : tailscale)),
    create: vi.fn(async () => ({
      pairingId: "p1",
      ticket: "t".repeat(43),
      environmentId: "env-1",
      expiresAt: expiresAt(),
    })),
    cancel: vi.fn(async () => undefined),
    status: vi.fn(async () => ({ state: "pending" as const })),
  } satisfies PhonePairingApi;
}

describe("for a phone that asked through the account", () => {
  const phone = { requester: "phone" } as const;

  it("carries home and Tailscale, turning on what is off", async () => {
    const mocked = api({ lan: { state: "setup-required" }, tailscale });
    const { code } = await createAccountPairingCode(machine, phone, mocked);
    expect(code).toMatchObject({
      endpoint: lan.endpoint,
      lanKey: KEY,
      routes: [{ endpoint: tailscale.endpoint, lanKey: KEY }],
    });
    expect(mocked.enable.mock.calls.map(([, mode]) => mode)).toEqual(["lan", "tailscale"]);
  });

  it("uses home alone when Tailscale fails, and says what to do when neither works", async () => {
    const homeOnly = api({ tailscale: new Error("x"), lan });
    homeOnly.enable.mockImplementation(homeOnly.access);
    const { code } = await createAccountPairingCode(machine, phone, homeOnly);
    expect(code).toMatchObject({ endpoint: lan.endpoint });
    const none = api({ tailscale: { state: "unavailable" }, lan: { state: "unavailable" } });
    none.enable.mockImplementation(none.access);
    await expect(createAccountPairingCode(machine, phone, none)).rejects.toThrow(
      "This computer is not on a network your phone can reach.",
    );
    expect(none.create).not.toHaveBeenCalled();
  });
});

describe("for a computer that asked through the account", () => {
  const answers: Record<string, unknown> = {};
  beforeEach(() => {
    for (const key of Object.keys(answers)) delete answers[key];
    answers["environment.describe"] = { name: "Studio" };
    answers["mobile.pairing.create"] = {
      pairingId: "p1",
      environmentId: "env-1",
      ticket: "t".repeat(43),
      expiresAt: expiresAt(),
    };
    answers["mobile.pairing.cancel"] = {};
    remoteRequest.mockReset().mockImplementation(async (_id: string, method: string) => {
      if (!(method in answers)) throw new Error(`Unsupported host method: ${method}`);
      return answers[method];
    });
  });

  it("gives its private addresses with the certificate pin, not the phone listener", async () => {
    answers["desktop.access.status"] = {
      enabled: true,
      state: "ready",
      caPin,
      lan: { address: "192.168.1.5", port: 3778, endpoint: "https://192.168.1.5:3778" },
      tailscale: { address: "100.64.1.2", port: 3778, endpoint: "https://100.64.1.2:3778" },
    };
    const mocked = api({ lan, tailscale });
    const { code, cancel } = await createAccountPairingCode(
      machine,
      { requester: "desktop", readAllFiles: false },
      mocked,
    );
    expect(mocked.access).not.toHaveBeenCalled();
    expect(remoteRequest).toHaveBeenCalledWith(
      "m1",
      "mobile.pairing.create",
      { kind: "desktop", name: "Studio", readAllFiles: false },
      false,
      true,
      "env-1",
    );
    expect(readDesktopPairingCode(JSON.stringify(code))).toMatchObject({
      name: "Studio",
      environmentId: "env-1",
      caPin,
      routes: [
        { url: "https://192.168.1.5:3778", kind: "lan" },
        { url: "https://100.64.1.2:3778", kind: "tailscale" },
      ],
    });
    await cancel();
    expect(remoteRequest).toHaveBeenLastCalledWith("m1", "mobile.pairing.cancel", {
      pairingId: "p1",
    });
  });

  it("asks for no ticket and names the switch when no computer can reach it", async () => {
    answers["desktop.access.status"] = { enabled: false, state: "disabled" };
    await expect(createAccountPairingCode(machine, { requester: "desktop" })).rejects.toThrow(
      "turn on Allow my computers to connect",
    );
    expect(remoteRequest.mock.calls.some(([, method]) => method === "mobile.pairing.create")).toBe(
      false,
    );
  });
});
