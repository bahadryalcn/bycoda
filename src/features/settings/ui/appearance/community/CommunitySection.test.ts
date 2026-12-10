// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import {
  APPEARANCE_SCHEMA_VERSION,
  type AccountClient,
  type SharedAppearancePayload,
  type SharedAppearanceSummary,
} from "@bycoda/account-contracts";
import {
  APPEARANCE_DEFAULTS,
  normalizeAppearancePreferences,
} from "../../../model/appearancePreferences";
import { loadSavedThemes } from "../../../model/savedThemes";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import type { AccountState } from "../../../../account/model/accountState";

const mocks = vi.hoisted(() => ({
  accountState: { phase: "signed-out", notice: null, message: null } as AccountState,
  signIn: vi.fn(async () => undefined),
  openExternal: vi.fn(async () => undefined),
  copyText: vi.fn(async () => undefined),
  listPublicAppearances: vi.fn(),
  getSharedAppearance: vi.fn(),
  listMyAppearances: vi.fn(),
  publishAppearance: vi.fn(),
  updateMyAppearance: vi.fn(),
  deleteMyAppearance: vi.fn(),
  saveAppearance: vi.fn(),
  unsaveAppearance: vi.fn(),
}));

vi.mock("../../../../account/hooks/useAccount", () => ({
  useAccount: () => ({
    state: mocks.accountState,
    signIn: mocks.signIn,
    cancelSignIn: vi.fn(async () => undefined),
    signOut: vi.fn(async () => undefined),
    deactivate: vi.fn(async () => undefined),
    reactivate: vi.fn(async () => undefined),
    retry: vi.fn(async () => undefined),
  }),
  useAccountState: () => mocks.accountState,
}));

vi.mock("../../../../account/model/accountService", () => ({
  startAccount: vi.fn(async () => undefined),
}));

vi.mock("../../../../account/model/accountApi", () => ({
  accountApi: () =>
    ({
      listPublicAppearances: mocks.listPublicAppearances,
      getSharedAppearance: mocks.getSharedAppearance,
      listMyAppearances: mocks.listMyAppearances,
      publishAppearance: mocks.publishAppearance,
      updateMyAppearance: mocks.updateMyAppearance,
      deleteMyAppearance: mocks.deleteMyAppearance,
      saveAppearance: mocks.saveAppearance,
      unsaveAppearance: mocks.unsaveAppearance,
    }) as unknown as AccountClient,
  reportAccountFailure: vi.fn(async () => undefined),
}));

vi.mock("../../../../../platform/tauri/openExternal", () => ({
  openExternal: mocks.openExternal,
}));

vi.mock("../../../../../platform/tauri/clipboard", () => ({
  copyText: mocks.copyText,
}));

import { CommunitySection } from "../sections/CommunitySection";
import { AppearanceShareDialogs } from "./AppearanceShareDialogs";

const SAMPLE_PAYLOAD: SharedAppearancePayload = {
  schema: APPEARANCE_SCHEMA_VERSION,
  scheme: "dark",
  hue: 225,
  saturation: 38,
  darkLightness: 10,
  accent: "#a7bbff",
  canvasBackground: "tinted",
  contrast: 115,
};

function makeAppearance(overrides: Partial<SharedAppearanceSummary> = {}): SharedAppearanceSummary {
  return {
    id: overrides.id ?? "app-1",
    code: overrides.code ?? "blue_hour_1",
    name: overrides.name ?? "Blue Hour",
    description: overrides.description ?? "Calm indigo tones.",
    visibility: overrides.visibility ?? "public",
    tags: overrides.tags ?? [],
    saveCount: overrides.saveCount ?? 12,
    author: overrides.author === undefined ? { displayName: "Ada" } : overrides.author,
    showAuthor: overrides.showAuthor ?? true,
    createdAt: "2026-11-08T12:00:00.000Z",
    updatedAt: "2026-11-08T12:00:00.000Z",
    payload: overrides.payload ?? SAMPLE_PAYLOAD,
    ...(overrides.hiddenByStaff !== undefined ? { hiddenByStaff: overrides.hiddenByStaff } : {}),
    ...(overrides.hiddenReason !== undefined ? { hiddenReason: overrides.hiddenReason } : {}),
  };
}

function createFakeAppearance(): AppearanceSettings {
  const preferences = normalizeAppearancePreferences({
    ...APPEARANCE_DEFAULTS,
    wordWrap: true,
    chatWidth: "wide",
    controlDensity: "touch",
  });
  return {
    preferencesUnavailable: false,
    preferencesDirty: false,
    retryPreferenceRead: vi.fn(),
    preferences,
    onPreferences: vi.fn(),
    themePreference: "dark",
    accentColor: "#a3acb8",
    opacity: 1,
    mainOpacity: 1,
    blur: 24,
    themeHue: 216,
    themeSaturation: 24,
    themeDarkLightness: 4,
    bodyGlass: false,
    windowGlass: false,
    showExcludedFiles: false,
    chatBackgroundPath: "/local/my-wallpaper.png",
    chatBackgroundEmptyOpacity: 0.24,
    chatBackgroundSessionOpacity: 0.24,
    chatBackgroundScope: "all",
    diffPalette: "default",
    chatBackgroundBlur: 0,
    newThreadBackgroundEffect: "none",
    chatBackgroundBusy: false,
    chatBackgroundOperation: null,
    chatBackgroundError: null,
    uiScale: 1.25,
    collapsedProjectRailMode: "icons",
    onThemePreference: vi.fn(),
    onAccentColor: vi.fn(),
    onOpacity: vi.fn(),
    onMainOpacity: vi.fn(),
    onBlur: vi.fn(),
    onTint: vi.fn(),
    onDarkLightness: vi.fn(),
    onBodyGlass: vi.fn(),
    onWindowGlass: vi.fn(),
    onShowExcludedFiles: vi.fn(),
    onChooseChatBackground: vi.fn(async () => null),
    onClearChatBackground: vi.fn(async () => undefined),
    onChatBackgroundEmptyOpacity: vi.fn(),
    onChatBackgroundSessionOpacity: vi.fn(),
    onChatBackgroundScope: vi.fn(),
    onDiffPalette: vi.fn(),
    onChatBackgroundBlur: vi.fn(),
    onNewThreadBackgroundEffect: vi.fn(),
    onUiScale: vi.fn(),
    onCollapsedProjectRailMode: vi.fn(),
    restoreDefaults: vi.fn(async () => undefined),
  } as unknown as AppearanceSettings;
}

const signedInState: AccountState = {
  phase: "signed-in",
  context: {
    user: {
      id: "user-1",
      email: "ada@bycoda.test",
      displayName: "Ada Lovelace",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    organizations: [],
  } as unknown as Extract<AccountState, { phase: "signed-in" }>["context"],
  deviceId: "dev-1",
  verifiedAt: Date.now(),
  stale: false,
};

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.stubEnv("VITE_BYCODA_ACCOUNT_PORTAL_URL", "https://account.bycoda.codes");
  mocks.accountState = { phase: "signed-out", notice: null, message: null };
  mocks.listPublicAppearances.mockResolvedValue({ items: [makeAppearance()], nextCursor: null });
  mocks.getSharedAppearance.mockResolvedValue({ appearance: makeAppearance() });
  mocks.listMyAppearances.mockResolvedValue({ published: [], saved: [] });
  mocks.publishAppearance.mockResolvedValue({
    appearance: makeAppearance({ id: "pub-1", code: "my_pub_1", name: "Midnight Mint" }),
  });
  mocks.updateMyAppearance.mockResolvedValue({ appearance: makeAppearance() });
  mocks.deleteMyAppearance.mockResolvedValue(undefined);
  mocks.saveAppearance.mockResolvedValue({ appearance: makeAppearance({ saveCount: 13 }) });
  mocks.unsaveAppearance.mockResolvedValue(undefined);

  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.render(null));
  container.remove();
  vi.unstubAllEnvs();
});

describe("CommunitySection", () => {
  it("does not fetch when hidden inside a [hidden] tab panel", async () => {
    const appearance = createFakeAppearance();
    act(() => {
      root.render(
        createElement("div", { hidden: true }, createElement(CommunitySection, { appearance })),
      );
    });
    await flush();
    expect(mocks.listPublicAppearances).not.toHaveBeenCalled();
    expect(mocks.listMyAppearances).not.toHaveBeenCalled();
  });

  it("loads public gallery while signed out, opens portal gallery, and prompts sign-in for account sync", async () => {
    const appearance = createFakeAppearance();
    act(() => {
      root.render(
        createElement(
          "div",
          null,
          createElement(CommunitySection, { appearance }),
          createElement(AppearanceShareDialogs, { appearance }),
        ),
      );
    });
    await flush();

    expect(mocks.listPublicAppearances).toHaveBeenCalledOnce();
    expect(mocks.listMyAppearances).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Blue Hour");
    expect(container.textContent).toContain("Sign in to share and sync");

    const openGalleryButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Open gallery"),
    )!;
    act(() => openGalleryButton.click());
    expect(mocks.openExternal).toHaveBeenCalledWith(
      "https://account.bycoda.codes/appearances?lang=en",
    );

    const signInButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Sign in",
    )!;
    act(() => signInButton.click());
    expect(mocks.signIn).toHaveBeenCalledOnce();
  });

  it("imports by link/code while signed out, applies without clearing local media, and saves locally", async () => {
    const appearance = createFakeAppearance();
    act(() => {
      root.render(
        createElement(
          "div",
          null,
          createElement(CommunitySection, { appearance }),
          createElement(AppearanceShareDialogs, { appearance }),
        ),
      );
    });
    await flush();

    const importInput = container.querySelector<HTMLInputElement>(
      'input[placeholder*="account.bycoda.codes"]',
    )!;
    act(() => {
      setInputValue(importInput, "https://account.bycoda.codes/appearances/blue_hour_1?lang=tr");
    });
    const previewButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Preview",
    )!;
    act(() => previewButton.click());
    await flush();

    expect(mocks.getSharedAppearance).toHaveBeenCalledWith({ params: { code: "blue_hour_1" } });
    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Blue Hour");
    expect(dialog.textContent).toContain("Calm indigo tones.");

    const applyButton = Array.from(dialog.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Apply now",
    )!;
    act(() => applyButton.click());
    expect(appearance.onThemePreference).toHaveBeenCalledWith("dark");
    expect(appearance.onTint).toHaveBeenCalledWith(225, 38);
    expect(appearance.onAccentColor).toHaveBeenCalledWith("#a7bbff");
    expect(appearance.onClearChatBackground).not.toHaveBeenCalled();
    expect(appearance.onUiScale).not.toHaveBeenCalled();
    expect(appearance.onPreferences).toHaveBeenCalledWith(
      expect.objectContaining({
        canvasBackground: "tinted",
        contrast: 115,
        wordWrap: true,
        chatWidth: "wide",
        controlDensity: "touch",
      }),
    );

    const saveLocalButton = Array.from(dialog.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Save to my themes",
    )!;
    act(() => saveLocalButton.click());
    const saved = loadSavedThemes();
    expect(saved).toHaveLength(1);
    expect(saved[0]!.name).toBe("Blue Hour");
  });

  it("renders published and saved account appearances when signed in and publishes a new look", async () => {
    mocks.accountState = signedInState;
    mocks.listMyAppearances.mockResolvedValue({
      published: [
        makeAppearance({
          id: "owned-1",
          code: "owned_code_1",
          name: "My Shared Dusk",
          visibility: "link",
          saveCount: 3,
        }),
      ],
      saved: [
        makeAppearance({
          id: "saved-1",
          code: "portal_saved_1",
          name: "Portal Forest",
          payload: { ...SAMPLE_PAYLOAD, scheme: "light", hue: 150, accent: "#10b981" },
        }),
      ],
    });
    const appearance = createFakeAppearance();
    act(() => {
      root.render(
        createElement(
          "div",
          null,
          createElement(CommunitySection, { appearance }),
          createElement(AppearanceShareDialogs, { appearance }),
        ),
      );
    });
    await flush();

    expect(mocks.listMyAppearances).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("Shared by you");
    expect(container.textContent).toContain("My Shared Dusk");
    expect(container.textContent).toContain("Link only");
    expect(container.textContent).toContain("Saved to your account");
    expect(container.textContent).toContain("Portal Forest");

    // One-click apply on a saved account appearance applies without clearing local wallpaper.
    const savedCardButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Portal Forest"),
    )!;
    act(() => savedCardButton.click());
    expect(appearance.onThemePreference).toHaveBeenCalledWith("light");
    expect(appearance.onAccentColor).toHaveBeenCalledWith("#10b981");
    expect(appearance.onClearChatBackground).not.toHaveBeenCalled();

    // Open Share dialog and publish.
    const shareButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Share current look"),
    )!;
    act(() => shareButton.click());
    await flush();

    const dialog = document.body.querySelector('[role="dialog"]')!;
    const nameInput = dialog.querySelector<HTMLInputElement>("input")!;
    act(() => setInputValue(nameInput, "Midnight Mint"));

    const publishButton = Array.from(dialog.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Publish",
    )!;
    act(() => publishButton.click());
    await flush();

    expect(mocks.publishAppearance).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          name: "Midnight Mint",
          visibility: "public",
          showAuthor: false,
        }),
      }),
    );
    expect(dialog.textContent).toContain("Midnight Mint");
    const linkInput = dialog.querySelector<HTMLInputElement>("input[readonly]")!;
    expect(linkInput.value).toBe("https://account.bycoda.codes/appearances/my_pub_1?lang=en");
  });

  it("isolates gallery load failures inside the Community tab with a working Retry action", async () => {
    mocks.listPublicAppearances
      .mockRejectedValueOnce(new Error("Network down"))
      .mockResolvedValueOnce({
        items: [makeAppearance({ name: "Recovered Look" })],
        nextCursor: null,
      });

    const appearance = createFakeAppearance();
    act(() => {
      root.render(createElement(CommunitySection, { appearance }));
    });
    await flush();

    expect(container.textContent).toContain("Could not load community appearances.");
    const retryButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Try again",
    )!;
    act(() => retryButton.click());
    await flush();

    expect(mocks.listPublicAppearances).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("Recovered Look");
  });

  it("shows a Hidden by staff badge and disables opening when a published look is hidden by staff", async () => {
    mocks.accountState = signedInState;
    mocks.listMyAppearances.mockResolvedValue({
      published: [
        makeAppearance({
          id: "hidden-1",
          code: "hidden_code_1",
          name: "Moderated Neon",
          visibility: "public",
          hiddenByStaff: true,
          hiddenReason: "spam",
        }),
      ],
      saved: [],
    });

    const appearance = createFakeAppearance();
    act(() => {
      root.render(createElement(CommunitySection, { appearance }));
    });
    await flush();

    expect(container.textContent).toContain("Moderated Neon");
    expect(container.textContent).toContain("Hidden by staff");
    const cardButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Moderated Neon"),
    )!;
    expect(cardButton.getAttribute("aria-disabled")).toBe("true");
  });
});
