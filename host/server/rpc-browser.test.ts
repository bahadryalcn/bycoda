import { expect, it, vi } from "vitest";
import { handleBrowserRpc, resolveBrowserScope } from "./rpc-browser";

it("only discovers a session browser after checking its project", async () => {
  const sessionActivity = vi.fn(() => ({ open: true, url: "https://example.com" }));
  const dependencies = {
    engine: { store: { project: vi.fn(), sessionAuthority: async () => ({ projectId: "p" }) } },
    sharedBrowser: { sessionActivity },
  } as unknown as Parameters<typeof handleBrowserRpc>[0];
  const status = (projectId: string) =>
    handleBrowserRpc(dependencies, {
      input: { method: "browser.status" },
      params: { projectId, sessionId: "s", activityOnly: true },
    } as unknown as Parameters<typeof handleBrowserRpc>[1]);
  await expect(status("other")).rejects.toMatchObject({ code: "BROWSER_SCOPE_CHANGED" });
  expect(sessionActivity).not.toHaveBeenCalled();
  await status("p");
  expect(sessionActivity).toHaveBeenCalledWith("p", "s");
});

it("checks browser session scope through the authority row and classifies a stale project", async () => {
  const store = {
    project: vi.fn(),
    sessionAuthority: vi.fn().mockResolvedValue({ projectId: "new-project" }),
    session: vi.fn(),
  };
  const dependencies = { engine: { store } } as unknown as Parameters<
    typeof resolveBrowserScope
  >[0];
  await expect(
    resolveBrowserScope(dependencies, { projectId: "old-project", sessionId: "session" }),
  ).rejects.toMatchObject({
    code: "BROWSER_SCOPE_CHANGED",
    delivery: "not-sent",
    message: "Browser belongs to another project",
  });
  await expect(resolveBrowserScope(dependencies, { sessionId: "session" })).resolves.toEqual({
    sessionId: "session",
    projectId: "new-project",
  });
  expect(store.session).not.toHaveBeenCalled();
});

it.each([
  "startSignIn",
  "finishSignIn",
  "cancelSignIn",
  "startPersistentSignIn",
  "finishPersistentSignIn",
  "cancelPersistentSignIn",
  "openProfileSettings",
] as const)(
  "rejects remote browser profile %s before calling the local service",
  async (action) => {
    const profiles = {
      startSignIn: vi.fn(),
      finishSignIn: vi.fn(),
      cancelSignIn: vi.fn(),
      startPersistentSignIn: vi.fn(),
      finishPersistentSignIn: vi.fn(),
      cancelPersistentSignIn: vi.fn(),
      openProfileSettings: vi.fn(),
    };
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

it("routes persistent sign-in actions on thisComputer and setBrowserDownloads updates", async () => {
  const profiles = {
    startPersistentSignIn: vi.fn(async () => ({ signInId: "p-1" })),
    finishPersistentSignIn: vi.fn(async () => ({ profiles: [{ id: "p-1", kind: "persistent" }] })),
    cancelPersistentSignIn: vi.fn(async () => undefined),
    update: vi.fn(async () => ({ browserDownloads: false })),
  };
  const dependencies = { sharedBrowser: { profiles } } as unknown as Parameters<
    typeof handleBrowserRpc
  >[0];

  const startReq = {
    input: { method: "browser.profiles.update" },
    params: {
      action: "startPersistentSignIn",
      value: { name: "Flow", url: "https://flow.google.com" },
    },
    thisComputer: true,
    result: undefined as unknown,
  };
  await handleBrowserRpc(
    dependencies,
    startReq as unknown as Parameters<typeof handleBrowserRpc>[1],
  );
  expect(profiles.startPersistentSignIn).toHaveBeenCalledWith({
    name: "Flow",
    url: "https://flow.google.com",
  });
  expect(startReq.result).toEqual({ signInId: "p-1" });

  const finishReq = {
    input: { method: "browser.profiles.update" },
    params: { action: "finishPersistentSignIn", value: "p-1" },
    thisComputer: true,
    result: undefined as unknown,
  };
  await handleBrowserRpc(
    dependencies,
    finishReq as unknown as Parameters<typeof handleBrowserRpc>[1],
  );
  expect(profiles.finishPersistentSignIn).toHaveBeenCalledWith("p-1");
  expect(finishReq.result).toEqual({ profiles: [{ id: "p-1", kind: "persistent" }] });

  const cancelReq = {
    input: { method: "browser.profiles.update" },
    params: { action: "cancelPersistentSignIn", value: "p-1" },
    thisComputer: true,
    result: undefined as unknown,
  };
  await handleBrowserRpc(
    dependencies,
    cancelReq as unknown as Parameters<typeof handleBrowserRpc>[1],
  );
  expect(profiles.cancelPersistentSignIn).toHaveBeenCalledWith("p-1");
  expect(cancelReq.result).toBeNull();

  const toggleReq = {
    input: { method: "browser.profiles.update" },
    params: { action: "setBrowserDownloads", value: false },
    thisComputer: false,
    result: undefined as unknown,
  };
  await handleBrowserRpc(
    dependencies,
    toggleReq as unknown as Parameters<typeof handleBrowserRpc>[1],
  );
  expect(profiles.update).toHaveBeenCalledWith("setBrowserDownloads", false);
  expect(toggleReq.result).toEqual({ browserDownloads: false });
});
