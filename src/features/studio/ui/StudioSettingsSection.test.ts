// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_STUDIO_SETTINGS,
  STUDIO_SURFACE_IDS,
  type StudioJob,
  type StudioSettings,
  type StudioStatusResponse,
} from "../../../shared/model/host-contracts/studio";
import { StudioSettingsSection } from "./StudioSettingsSection";

const mock = vi.hoisted(() => ({
  isTauri: vi.fn(() => true),
  studioSupported: vi.fn(),
  getStudioStatus: vi.fn(),
  updateStudioSettings: vi.fn(),
  listStudioJobs: vi.fn(),
  cancelStudioJob: vi.fn(),
  listStudioBrowserProfiles: vi.fn(),
  startPersistentGoogleSignIn: vi.fn(),
  finishPersistentGoogleSignIn: vi.fn(),
  cancelPersistentGoogleSignIn: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  isTauri: () => mock.isTauri(),
}));

vi.mock("../model/studioClient", () => ({
  studioSupported: mock.studioSupported,
  getStudioStatus: mock.getStudioStatus,
  updateStudioSettings: mock.updateStudioSettings,
  listStudioJobs: mock.listStudioJobs,
  cancelStudioJob: mock.cancelStudioJob,
  listStudioBrowserProfiles: mock.listStudioBrowserProfiles,
  startPersistentGoogleSignIn: mock.startPersistentGoogleSignIn,
  finishPersistentGoogleSignIn: mock.finishPersistentGoogleSignIn,
  cancelPersistentGoogleSignIn: mock.cancelPersistentGoogleSignIn,
}));

function makeStatus(overrides: Partial<StudioStatusResponse> = {}): StudioStatusResponse {
  const settings: StudioSettings = {
    ...DEFAULT_STUDIO_SETTINGS,
    surfaces: { ...DEFAULT_STUDIO_SETTINGS.surfaces },
    budget: { ...DEFAULT_STUDIO_SETTINGS.budget },
    api: { ...DEFAULT_STUDIO_SETTINGS.api },
    ...overrides.settings,
  };
  return {
    settings,
    browserDownloadsEnabled: true,
    profile: {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Google Ultra",
      kind: "persistent",
      agents: true,
    },
    geminiApiKeyConfigured: true,
    ffmpegAvailable: true,
    ffmpegPath: "/usr/bin/ffmpeg",
    surfaces: STUDIO_SURFACE_IDS.map((id) => ({
      id,
      enabled: settings.surfaces[id],
      available: id !== "google.musicfx.dj",
      transport: id.startsWith("google.api") ? "api" : id === "local.ffmpeg" ? "local" : "web",
      reason: id === "google.musicfx.dj" ? "Sign in required" : "Ready",
    })),
    credits: {
      day: "2026-12-18",
      usedToday: 45,
      dailyLimit: 2000,
      remainingToday: 1955,
      maxPerJob: 150,
    },
    activeJobs: [],
    ...overrides,
  };
}

function makeJob(overrides: Partial<StudioJob> = {}): StudioJob {
  return {
    id: "job-1",
    sessionId: null,
    projectId: null,
    surface: "google.flow.video",
    action: "generate_video",
    status: "running",
    estimatedCredits: 30,
    actualCredits: null,
    outputPaths: [],
    metadata: {},
    needsHumanReason: null,
    needsHumanScreenshot: null,
    error: null,
    createdAt: "2026-12-18T12:00:00Z",
    updatedAt: "2026-12-18T12:00:00Z",
    finishedAt: null,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  mock.isTauri.mockReturnValue(true);
  mock.studioSupported.mockResolvedValue(true);
  mock.getStudioStatus.mockResolvedValue(makeStatus());
  mock.listStudioJobs.mockResolvedValue([]);
  mock.listStudioBrowserProfiles.mockResolvedValue({
    agentAccess: true,
    browserDownloads: true,
    defaultProfileId: null,
    profiles: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        name: "Google Ultra",
        kind: "persistent",
        agents: true,
      },
    ],
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("StudioSettingsSection", () => {
  it("renders settings groups, surfaces, credit summary, and updates switches on the Host", async () => {
    let current = makeStatus();
    mock.getStudioStatus.mockImplementation(() => Promise.resolve(current));
    mock.updateStudioSettings.mockImplementation(async (patch) => {
      current = makeStatus({
        settings: {
          ...current.settings,
          ...patch,
          surfaces: { ...current.settings.surfaces, ...patch.surfaces },
          budget: { ...current.settings.budget, ...patch.budget },
          api: { ...current.settings.api, ...patch.api },
        },
      });
      return current.settings;
    });

    await act(async () => root.render(createElement(StudioSettingsSection)));

    expect(container.querySelector('[data-setting-id="google-ai-ultra-studio"]')).not.toBeNull();
    expect(container.textContent).toContain("Gemini Web (Deep Think, Deep Research, Canvas)");
    expect(container.textContent).toContain("Google Flow Video (Omni Flash & Veo Lite)");
    expect(container.textContent).toContain("Local FFmpeg Compose");
    expect(container.textContent).toContain("45 / 2,000 credits");

    const desktopSwitch = container.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Allow desktop control"]',
    )!;
    expect(desktopSwitch.getAttribute("aria-checked")).toBe("false");
    await act(async () => desktopSwitch.click());
    expect(mock.updateStudioSettings).toHaveBeenCalledWith({ allowDesktop: true });
    expect(desktopSwitch.getAttribute("aria-checked")).toBe("true");

    const musicSwitch = container.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Google Flow Music (Lyria 4)"]',
    )!;
    await act(async () => musicSwitch.click());
    expect(mock.updateStudioSettings).toHaveBeenCalledWith({
      surfaces: { "google.flow.music": false },
    });
  });

  it("validates and commits Flow credit budget limits", async () => {
    const status = makeStatus();
    mock.getStudioStatus.mockResolvedValue(status);
    mock.updateStudioSettings.mockResolvedValue({
      ...status.settings,
      budget: { ...status.settings.budget, maxCreditsPerJob: 300 },
    });

    await act(async () => root.render(createElement(StudioSettingsSection)));

    const input = container.querySelector<HTMLInputElement>(
      '[data-setting-id="studio-max-credits-per-job"] input',
    )!;

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "99999",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(mock.updateStudioSettings).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Enter a whole number between 0 and 25,000.");

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "300");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(mock.updateStudioSettings).toHaveBeenCalledWith({
      budget: { maxCreditsPerJob: 300 },
    });
  });

  it("runs inline persistent Google AI sign-in and saves the profile", async () => {
    const newProfileId = "22222222-2222-4222-8222-222222222222";
    mock.startPersistentGoogleSignIn.mockResolvedValue({ signInId: newProfileId });
    mock.finishPersistentGoogleSignIn.mockResolvedValue({
      agentAccess: true,
      defaultProfileId: null,
      profiles: [
        {
          id: newProfileId,
          name: "Google AI",
          kind: "persistent",
          agents: true,
        },
      ],
    });
    mock.updateStudioSettings.mockResolvedValue({
      ...DEFAULT_STUDIO_SETTINGS,
      profileId: newProfileId,
    });

    await act(async () => root.render(createElement(StudioSettingsSection)));

    const startButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find((node) =>
      node.textContent?.includes("Sign in with Google AI"),
    )!;
    await act(async () => startButton.click());

    expect(mock.startPersistentGoogleSignIn).toHaveBeenCalledWith(
      "Google AI",
      "https://flow.google.com",
    );
    expect(container.textContent).toContain("Save sign-in");

    const saveButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent?.trim() === "Save sign-in",
    )!;
    await act(async () => saveButton.click());

    expect(mock.finishPersistentGoogleSignIn).toHaveBeenCalledWith(newProfileId);
    expect(mock.updateStudioSettings).toHaveBeenCalledWith({ profileId: newProfileId });
  });

  it("lists active jobs and cancels a running job", async () => {
    const runningJob = makeJob({
      id: "job-active",
      status: "needs_human",
      needsHumanReason: "Complete 2FA",
    });
    mock.listStudioJobs.mockResolvedValue([runningJob]);
    mock.cancelStudioJob.mockResolvedValue({ ...runningJob, status: "cancelled" });

    await act(async () => root.render(createElement(StudioSettingsSection)));

    expect(container.textContent).toContain("Active & Recent Jobs");
    expect(container.textContent).toContain("Needs input");
    expect(container.textContent).toContain("Complete 2FA");

    const cancelButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent?.trim() === "Cancel",
    )!;
    await act(async () => cancelButton.click());

    expect(mock.cancelStudioJob).toHaveBeenCalledWith("job-active");
    expect(container.textContent).toContain("Cancelled");
  });

  it("adds finished pictures and videos to the Social library, and can retry a failed copy", async () => {
    mock.listStudioJobs.mockResolvedValue([
      makeJob({ id: "video", status: "completed", outputPaths: ["out/clip.mp4"] }),
      makeJob({ id: "speech", status: "completed", outputPaths: ["out/voice.wav"] }),
      makeJob({ id: "running", outputPaths: ["out/half.mp4"] }),
    ]);
    const add = vi.fn(async (_jobId: string) => {});
    add.mockRejectedValueOnce(new Error("clip.mp4 is no longer in the project folder."));
    const addButtons = () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")].filter(
        (node) => node.textContent?.trim() === "Add to Social library",
      );
    await act(async () => root.render(createElement(StudioSettingsSection)));
    expect(addButtons()).toHaveLength(0);

    await act(async () =>
      root.render(createElement(StudioSettingsSection, { onAddToLibrary: add })),
    );
    expect(addButtons()).toHaveLength(1);
    await act(async () => addButtons()[0].click());
    expect(container.textContent).toContain("Could not add this to the Social library.");

    await act(async () => addButtons()[0].click());
    expect(add.mock.calls).toEqual([["video"], ["video"]]);
    expect(container.textContent).toContain("Added to the Social library.");
    expect(addButtons()).toHaveLength(0);
  });

  it("renders the anchor group cleanly when Host lacks studio.v1 or outside Tauri", async () => {
    mock.studioSupported.mockResolvedValue(false);
    await act(async () => root.render(createElement(StudioSettingsSection)));
    expect(container.querySelector('[data-setting-id="google-ai-ultra-studio"]')).not.toBeNull();
    expect(container.textContent).toContain(
      "Update bycoda Host on this computer to use Google AI.",
    );

    mock.isTauri.mockReturnValue(false);
    await act(async () => root.render(createElement(StudioSettingsSection)));
    expect(container.querySelector('[data-setting-id="google-ai-ultra-studio"]')).not.toBeNull();
  });

  it("does not repeat off switches or setting values as redundant status badges", async () => {
    const status = makeStatus({
      settings: {
        ...DEFAULT_STUDIO_SETTINGS,
        enabled: true,
        surfaces: {
          ...DEFAULT_STUDIO_SETTINGS.surfaces,
          "google.flow.music": false,
        },
      },
    });
    status.surfaces = status.surfaces.map((entry) =>
      entry.id === "google.flow.music"
        ? {
            ...entry,
            enabled: false,
            available: false,
            reason: "Surface is disabled in Studio settings.",
          }
        : entry,
    );
    mock.getStudioStatus.mockResolvedValue(status);
    await act(async () => root.render(createElement(StudioSettingsSection)));

    // Header inset keeps credit usage without repeating tier, profile, FFmpeg or TTS badges.
    const creditSummary = container.querySelector("#studio-credit-usage")?.parentElement;
    expect(creditSummary?.textContent).toContain("45 / 2,000 credits");
    expect(creditSummary?.textContent).not.toContain("Google AI Ultra");
    expect(creditSummary?.textContent).not.toContain("Local FFmpeg Compose");
    expect(creditSummary?.textContent).not.toContain("Gemini TTS API (v1beta)");

    // An off surface switch says off; no Disabled badge or redundant disabled reason repeats it.
    const cards = [...container.querySelectorAll("ul.studio-grid > li")];
    const musicCard = cards.find((card) =>
      card.textContent?.includes("Google Flow Music (Lyria 4)"),
    )!;
    expect(musicCard.textContent).not.toContain("Disabled");
    expect(musicCard.textContent).not.toContain("Surface is disabled in Studio settings.");

    // An enabled but unavailable surface still explains why it is unavailable.
    const djCard = cards.find((card) => card.textContent?.includes("MusicFX DJ"))!;
    expect(djCard.textContent).toContain("Unavailable");
    expect(djCard.textContent).toContain("Sign in required");
  });
});
