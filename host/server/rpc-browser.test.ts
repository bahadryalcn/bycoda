import { expect, it, vi } from "vitest";
import { handleBrowserRpc } from "./rpc-browser";

it.each(["startSignIn", "finishSignIn", "cancelSignIn"] as const)(
  "rejects remote browser profile %s before calling the sign-in service",
  async (action) => {
    const profiles = { startSignIn: vi.fn(), finishSignIn: vi.fn(), cancelSignIn: vi.fn() };
    const dependencies = { sharedBrowser: { profiles } } as unknown as Parameters<
      typeof handleBrowserRpc
    >[0];
    const request = {
      input: { method: "browser.profiles.update" },
      params: { action },
      thisComputer: false,
    } as unknown as Parameters<typeof handleBrowserRpc>[1];
    await expect(handleBrowserRpc(dependencies, request)).rejects.toThrow(
      "this computer's desktop app",
    );
    expect(profiles[action]).not.toHaveBeenCalled();
  },
);
