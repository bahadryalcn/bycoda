import { expect, it } from "vitest";
import { desktopProviderOrder } from "../../src/shared/model/host-contracts/desktop-control";
import { selectDesktopProvider, resolveDesktopProviders } from "./desktop-provider-order";
import { EMPTY_DESKTOP_CONFIGURATION } from "./desktop-control-permission";

it("keeps the owner's revision and permission scope with a different prepared helper", async () => {
  const helper = {
    binaryPath: "helper",
    binarySha256: "digest",
    version: "1.2.3",
    allowAllApps: true,
  };
  const config = {
    ...EMPTY_DESKTOP_CONFIGURATION,
    version: 12,
    driver: "agent-desktop" as const,
    allowPhysicalInput: true,
  };
  const resolved = await resolveDesktopProviders(config, "Example Studio.exe", {
    prepared: async (driver) => (driver === "cua-driver" ? helper : undefined),
    chat: async () => "running",
    verify: async (c) => {
      if (!c.binaryPath) throw Error("missing");
      return c.binaryPath;
    },
  });
  expect(resolved.selected).toBe("chatgpt");
  expect(resolved.configuration).toMatchObject({
    version: 12,
    driver: "cua-driver",
    binaryPath: "helper",
    allowAllApps: false,
  });
});
it("uses a ready first-choice helper without probing ChatGPT or another executable", async () => {
  const probes: string[] = [];
  const result = await resolveDesktopProviders(
    {
      ...EMPTY_DESKTOP_CONFIGURATION,
      allowPhysicalInput: true,
      driver: "agent-desktop",
      providerOrder: ["cua-driver", "chatgpt", "agent-desktop"],
    },
    "winword",
    {
      prepared: async () => ({ binaryPath: "helper", binarySha256: "digest" }),
      verify: async (config) => {
        probes.push(config.driver);
        return "helper";
      },
      chat: async () => {
        probes.push("chatgpt");
        return "running";
      },
    },
  );
  expect(result.selected).toBe("cua-driver");
  expect(probes).toEqual(["cua-driver"]);
});

const installed = { chatgpt: "running" as const, "cua-driver": true, "agent-desktop": true };
it("prefers ChatGPT for eligible input and skips unavailable providers in owner order", () => {
  const order = desktopProviderOrder({ driver: "agent-desktop" });
  expect(selectDesktopProvider(order, installed, true)).toBe("chatgpt");
  expect(selectDesktopProvider(order, installed, false)).toBe("agent-desktop");
  expect(selectDesktopProvider(order, { ...installed, chatgpt: "closed" }, true)).toBe(
    "agent-desktop",
  );
  expect(selectDesktopProvider(order, { ...installed, "cua-driver": false }, true)).toBe(
    "agent-desktop",
  );
  expect(
    selectDesktopProvider(
      ["agent-desktop", "chatgpt", "cua-driver"],
      { ...installed, "agent-desktop": false },
      true,
    ),
  ).toBe("chatgpt");
  expect(selectDesktopProvider(["cua-driver", "chatgpt", "agent-desktop"], installed, true)).toBe(
    "cua-driver",
  );
  expect(
    selectDesktopProvider(
      order,
      { ...installed, "agent-desktop": false, "cua-driver": false },
      true,
    ),
  ).toBeUndefined();
});
