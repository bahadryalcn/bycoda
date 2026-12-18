import { beforeEach, describe, expect, it, vi } from "vitest";
import { STUDIO_CAPABILITY } from "../../../shared/model/host-contracts/studio";
import {
  cancelPersistentGoogleSignIn,
  cancelStudioJob,
  finishPersistentGoogleSignIn,
  getStudioCapabilities,
  getStudioSettings,
  getStudioStatus,
  listStudioBrowserProfiles,
  listStudioJobs,
  startPersistentGoogleSignIn,
  studioSupported,
  updateStudioSettings,
} from "./studioClient";

const mock = vi.hoisted(() => ({
  request: vi.fn(),
  supports: vi.fn(),
}));

vi.mock("../../connections/public/hostFeatureClient", () => ({
  hostToolRequest: mock.request,
  hostToolSupports: mock.supports,
}));

beforeEach(() => {
  vi.resetAllMocks();
});

describe("studioClient", () => {
  it("checks local Host support for studio.v1", async () => {
    mock.supports.mockResolvedValue(true);
    await expect(studioSupported()).resolves.toBe(true);
    expect(mock.supports).toHaveBeenCalledWith("", { kind: "local" }, STUDIO_CAPABILITY);
  });

  it("forwards Studio status, capabilities, settings, and job RPCs to the local Host", async () => {
    mock.request.mockResolvedValueOnce({ ok: "status" });
    await getStudioStatus();
    expect(mock.request).toHaveBeenLastCalledWith(
      "",
      STUDIO_CAPABILITY,
      "studio.status",
      {},
      { kind: "local" },
    );

    mock.request.mockResolvedValueOnce({ ok: "capabilities" });
    await getStudioCapabilities();
    expect(mock.request).toHaveBeenLastCalledWith(
      "",
      STUDIO_CAPABILITY,
      "studio.capabilities",
      {},
      { kind: "local" },
    );

    mock.request.mockResolvedValueOnce({ enabled: true });
    await getStudioSettings();
    expect(mock.request).toHaveBeenLastCalledWith(
      "",
      STUDIO_CAPABILITY,
      "studio.settings.get",
      {},
      { kind: "local" },
    );

    mock.request.mockResolvedValueOnce({ enabled: false });
    await updateStudioSettings({ enabled: false, budget: { maxCreditsPerJob: 200 } });
    expect(mock.request).toHaveBeenLastCalledWith(
      "",
      STUDIO_CAPABILITY,
      "studio.settings.update",
      { enabled: false, budget: { maxCreditsPerJob: 200 } },
      { kind: "local" },
    );

    mock.request.mockResolvedValueOnce({ jobs: [{ id: "job-1" }] });
    await expect(listStudioJobs()).resolves.toEqual([{ id: "job-1" }]);
    expect(mock.request).toHaveBeenLastCalledWith(
      "",
      STUDIO_CAPABILITY,
      "studio.jobs.list",
      {},
      { kind: "local" },
    );

    mock.request.mockResolvedValueOnce([{ id: "job-2" }]);
    await expect(listStudioJobs()).resolves.toEqual([{ id: "job-2" }]);

    mock.request.mockResolvedValueOnce({ id: "job-1", status: "cancelled" });
    await cancelStudioJob("job-1");
    expect(mock.request).toHaveBeenLastCalledWith(
      "",
      STUDIO_CAPABILITY,
      "studio.jobs.cancel",
      { id: "job-1" },
      { kind: "local" },
    );
  });

  it("forwards persistent Google sign-in actions to browser.profiles.update", async () => {
    mock.request.mockResolvedValueOnce({ profiles: [] });
    await listStudioBrowserProfiles();
    expect(mock.request).toHaveBeenLastCalledWith(
      "",
      "browser.profiles.v1",
      "browser.profiles.list",
      {},
      { kind: "local" },
    );

    mock.request.mockResolvedValueOnce({ signInId: "signin-1" });
    await expect(
      startPersistentGoogleSignIn("Google AI Ultra", "https://flow.google.com"),
    ).resolves.toEqual({ signInId: "signin-1" });
    expect(mock.request).toHaveBeenLastCalledWith(
      "",
      "browser.profiles.v1",
      "browser.profiles.update",
      {
        action: "startPersistentSignIn",
        value: { name: "Google AI Ultra", url: "https://flow.google.com" },
      },
      { kind: "local" },
    );

    mock.request.mockResolvedValueOnce({ profiles: [{ id: "signin-1" }] });
    await finishPersistentGoogleSignIn("signin-1");
    expect(mock.request).toHaveBeenLastCalledWith(
      "",
      "browser.profiles.v1",
      "browser.profiles.update",
      {
        action: "finishPersistentSignIn",
        value: "signin-1",
      },
      { kind: "local" },
    );

    mock.request.mockResolvedValueOnce(null);
    await cancelPersistentGoogleSignIn("signin-1");
    expect(mock.request).toHaveBeenLastCalledWith(
      "",
      "browser.profiles.v1",
      "browser.profiles.update",
      {
        action: "cancelPersistentSignIn",
        value: "signin-1",
      },
      { kind: "local" },
    );
  });
});
