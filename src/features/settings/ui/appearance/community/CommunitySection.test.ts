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
import type { AccountState } from "../../../../account";

const mocks = vi.hoisted(() => ({
  accountState: { phase: "signed-out", notice: null, message: null } as AccountState,
  authProvider: "clerk" as "clerk" | "supabase",
  signIn: vi.fn(async () => undefined),
  signInWithProvider: vi.fn(async () => undefined),
  cancelSignIn: vi.fn(async () => undefined),
  requestEmailCode: vi.fn(async () => undefined),
  verifyEmailCode: vi.fn(async () => undefined),
  signInWithPassword: vi.fn(async () => undefined),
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
  uploadAppearanceImage: vi.fn(),
  deleteAppearanceImage: vi.fn(),
  downloadAppearanceImage: vi.fn(),
  addBackgroundLibraryImageBytes: vi.fn(),
  prepareAppearanceImageRenditions: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  convertFileSrc: (path: string) => `http://asset.localhost${path}`,
}));

vi.mock("../../../model/backgroundLibrary", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../model/backgroundLibrary")>()),
  addBackgroundLibraryImageBytes: mocks.addBackgroundLibraryImageBytes,
}));

vi.mock("../../../model/appearanceImageTransfer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../model/appearanceImageTransfer")>()),
  prepareAppearanceImageRenditions: mocks.prepareAppearanceImageRenditions,
}));

vi.mock("../../../../account/hooks/useAccount", () => ({
  useAccount: () => ({
    state: mocks.accountState,
    authProvider: mocks.authProvider,
    signIn: mocks.signIn,
    signInWithProvider: mocks.signInWithProvider,
    cancelSignIn: mocks.cancelSignIn,
    requestEmailCode: mocks.requestEmailCode,
    verifyEmailCode: mocks.verifyEmailCode,
    signInWithPassword: mocks.signInWithPassword,
    signOut: vi.fn(async () => undefined),
    deactivate: vi.fn(async () => undefined),
    reactivate: vi.fn(async () => undefined),
    retry: vi.fn(async () => undefined),
  }),
  useAccountState: () => mocks.accountState,
  useAccountAuthProvider: () => mocks.authProvider,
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
      uploadAppearanceImage: mocks.uploadAppearanceImage,
      deleteAppearanceImage: mocks.deleteAppearanceImage,
      downloadAppearanceImage: mocks.downloadAppearanceImage,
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
import { openImportAppearance, openShareAppearance } from "./shareBridge";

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
    ...(overrides.backgroundImage !== undefined
      ? { backgroundImage: overrides.backgroundImage }
      : {}),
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
  mocks.authProvider = "clerk";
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

  it("shows localized denial and failure notices in CommunitySection with retry and no raw error text", async () => {
    const appearance = createFakeAppearance();
    mocks.accountState = { phase: "signed-out", notice: "declined", message: null };
    act(() => {
      root.render(createElement(CommunitySection, { appearance }));
    });
    await flush();
    expect(container.textContent).toContain("Sign-in was cancelled in the browser.");
    const retryAfterDecline = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Sign in",
    )!;
    act(() => retryAfterDecline.click());
    expect(mocks.signIn).toHaveBeenCalledTimes(1);

    mocks.accountState = {
      phase: "signed-out",
      notice: "sign-in-failed",
      message: "native loopback bind failed on 127.0.0.1",
    };
    act(() => {
      root.render(createElement(CommunitySection, { appearance }));
    });
    await flush();
    expect(container.textContent).toContain("Sign-in did not finish. Try again.");
    expect(container.textContent).not.toContain("native loopback bind failed on 127.0.0.1");
    expect(
      Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent?.trim() === "Details",
      ),
    ).toBeUndefined();
    expect(document.body.textContent).not.toContain("native loopback bind failed on 127.0.0.1");
    const retryAfterFailure = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Sign in",
    )!;
    act(() => retryAfterFailure.click());
    expect(mocks.signIn).toHaveBeenCalledTimes(2);
  });

  it("renders Supabase sign-in flows and notices in CommunitySection without exposing raw native errors", async () => {
    const appearance = createFakeAppearance();
    mocks.authProvider = "supabase";
    mocks.accountState = {
      phase: "signed-out",
      notice: "sign-in-failed",
      message: "raw supabase backend error 500",
    };
    act(() => {
      root.render(createElement(CommunitySection, { appearance }));
    });
    await flush();

    expect(container.textContent).toContain("Sign-in did not finish. Try again.");
    expect(document.body.textContent).not.toContain("raw supabase backend error 500");
    expect(
      Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent?.trim() === "Details",
      ),
    ).toBeUndefined();

    mocks.accountState = { phase: "signed-out", notice: "declined", message: null };
    act(() => {
      root.render(createElement(CommunitySection, { appearance }));
    });
    await flush();

    expect(container.textContent).toContain("Sign-in was cancelled in the browser.");
    const googleButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Google",
    )!;
    expect(googleButton).toBeTruthy();
    act(() => googleButton.click());
    expect(mocks.signInWithProvider).toHaveBeenCalledWith("google");
    expect(mocks.signIn).not.toHaveBeenCalled();

    const emailInput = container.querySelector<HTMLInputElement>('input[type="email"]')!;
    expect(emailInput).toBeTruthy();
    act(() => setInputValue(emailInput, "ada@example.com"));
    const sendButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Send",
    )!;
    await act(async () => {
      sendButton.click();
    });
    expect(mocks.requestEmailCode).toHaveBeenCalledWith("ada@example.com");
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

    const openImport = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Import",
    )!;
    act(() => openImport.click());
    await flush();
    const importDialogInput =
      document.body.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    act(() => {
      setInputValue(
        importDialogInput,
        "https://account.bycoda.codes/appearances/blue_hour_1?lang=tr",
      );
    });
    const previewButton = Array.from(document.body.querySelectorAll('[role="dialog"] button')).find(
      (button) => button.textContent?.trim() === "Load preview",
    ) as HTMLButtonElement;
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
    await flush();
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
    await flush();
    const saved = loadSavedThemes();
    expect(saved).toHaveLength(1);
    expect(saved[0]!.name).toBe("Blue Hour");
    expect(saved[0]!.look.themeOnly).toBe(true);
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

    // A saved account appearance opens the Import dialog, so its categories are chosen before applying.
    mocks.getSharedAppearance.mockResolvedValueOnce({
      appearance: makeAppearance({
        id: "saved-1",
        code: "portal_saved_1",
        name: "Portal Forest",
        payload: { ...SAMPLE_PAYLOAD, scheme: "light", hue: 150, accent: "#10b981" },
      }),
    });
    const savedCardButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Portal Forest"),
    )!;
    act(() => savedCardButton.click());
    await flush();
    expect(appearance.onThemePreference).not.toHaveBeenCalled();
    expect(mocks.getSharedAppearance).toHaveBeenCalledWith({ params: { code: "portal_saved_1" } });
    const importDialog = document.body.querySelector('[role="dialog"]')!;
    expect(importDialog.textContent).toContain("What to apply");
    const applySaved = Array.from(importDialog.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Apply now",
    )!;
    act(() => applySaved.click());
    await flush();
    expect(appearance.onThemePreference).toHaveBeenCalledWith("light");
    expect(appearance.onAccentColor).toHaveBeenCalledWith("#10b981");
    expect(appearance.onClearChatBackground).not.toHaveBeenCalled();
    const closeImport = Array.from(importDialog.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Close",
    )!;
    act(() => closeImport.click());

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

const ABC_SHA256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

function imageLook(): SharedAppearanceSummary {
  return makeAppearance({
    id: "img-1",
    code: "img_look_1",
    name: "Harbor Glow",
    payload: {
      ...SAMPLE_PAYLOAD,
      background: { media: "image", sessionOpacity: 0.3 },
      layout: { uiScale: 1.1, controlDensity: "comfortable" },
      transcript: { chatWidth: "full", wordWrap: false },
    },
    backgroundImage: {
      version: ABC_SHA256,
      width: 2560,
      height: 1440,
      bytes: 3,
      contentType: "image/png",
    },
  });
}

function dialogEl(): HTMLElement {
  return document.body.querySelector<HTMLElement>('[role="dialog"]')!;
}

function buttonIn(root: ParentNode, label: string): HTMLButtonElement {
  return Array.from(root.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === label,
  )!;
}

function checkboxIn(root: ParentNode, label: string): HTMLInputElement {
  return Array.from(root.querySelectorAll("label"))
    .find((entry) => entry.textContent?.includes(label))!
    .querySelector<HTMLInputElement>('input[type="checkbox"]')!;
}

describe("Community appearance images and categories", () => {
  it("imports the verified shared image and keeps scale and density unless opted in", async () => {
    mocks.getSharedAppearance.mockResolvedValue({ appearance: imageLook() });
    mocks.downloadAppearanceImage.mockResolvedValue(new Blob([new TextEncoder().encode("abc")]));
    mocks.addBackgroundLibraryImageBytes.mockResolvedValue({ id: "lib-9", path: "/lib/9.png" });
    const appearance = createFakeAppearance();
    vi.mocked(appearance.onChooseChatBackground).mockResolvedValue("/lib/9.png");
    act(() => root.render(createElement(AppearanceShareDialogs, { appearance })));
    act(() => openImportAppearance("img_look_1"));
    await flush();

    const dialog = dialogEl();
    expect(dialog.textContent).toContain("What to apply");
    expect(dialog.textContent).toContain("Scale 125% → 110%");
    expect(dialog.textContent).toContain("Density Touch → Comfortable");
    expect(checkboxIn(dialog, "Interface & layout").checked).toBe(false);
    expect(checkboxIn(dialog, "Background").checked).toBe(true);

    act(() => buttonIn(dialog, "Apply now").click());
    await vi.waitFor(() => expect(appearance.onPreferences).toHaveBeenCalled());

    expect(mocks.downloadAppearanceImage).toHaveBeenCalledWith(
      { code: "img_look_1", version: ABC_SHA256, size: "full" },
      { timeoutMs: 45_000 },
    );
    expect(mocks.addBackgroundLibraryImageBytes).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      "image/png",
      { name: "Harbor Glow" },
    );
    expect(appearance.onChooseChatBackground).toHaveBeenCalledWith("/lib/9.png", {
      libraryId: "lib-9",
    });
    expect(appearance.onUiScale).not.toHaveBeenCalled();
    expect(appearance.onPreferences).toHaveBeenLastCalledWith(
      expect.objectContaining({ chatWidth: "full", wordWrap: false, controlDensity: "touch" }),
    );
  });

  it("applies nothing when the image download fails and offers to apply without it", async () => {
    mocks.getSharedAppearance.mockResolvedValue({ appearance: imageLook() });
    mocks.downloadAppearanceImage.mockRejectedValue(new Error("offline"));
    const appearance = createFakeAppearance();
    act(() => root.render(createElement(AppearanceShareDialogs, { appearance })));
    act(() => openImportAppearance("img_look_1"));
    await flush();

    const dialog = dialogEl();
    act(() => buttonIn(dialog, "Apply now").click());
    await vi.waitFor(() =>
      expect(dialog.textContent).toContain(
        "Could not download the background image. Nothing was changed.",
      ),
    );
    expect(appearance.onThemePreference).not.toHaveBeenCalled();
    expect(appearance.onChooseChatBackground).not.toHaveBeenCalled();

    act(() => buttonIn(dialog, "Apply without image").click());
    await flush();
    expect(appearance.onThemePreference).toHaveBeenCalledWith("dark");
    expect(appearance.onChooseChatBackground).not.toHaveBeenCalled();
    expect(appearance.onClearChatBackground).not.toHaveBeenCalled();
  });

  it("disables applying and saving when no category is selected", async () => {
    mocks.getSharedAppearance.mockResolvedValue({ appearance: imageLook() });
    const appearance = createFakeAppearance();
    act(() => root.render(createElement(AppearanceShareDialogs, { appearance })));
    act(() => openImportAppearance("img_look_1"));
    await flush();

    const dialog = dialogEl();
    const all = checkboxIn(dialog, "All");
    act(() => all.click());
    expect(all.indeterminate).toBe(false);
    act(() => all.click());
    expect(buttonIn(dialog, "Apply now").getAttribute("aria-disabled")).toBe("true");
    expect(buttonIn(dialog, "Save to my themes").getAttribute("aria-disabled")).toBe("true");
    act(() => buttonIn(dialog, "Apply now").click());
    await flush();
    expect(appearance.onThemePreference).not.toHaveBeenCalled();
  });

  it("publishes privately, uploads both renditions with rights, then releases the look", async () => {
    mocks.accountState = signedInState;
    localStorage.setItem("bycoda.chatBackgroundPath", "/local/my-wallpaper.png");
    mocks.prepareAppearanceImageRenditions.mockResolvedValue({
      full: new Uint8Array([1, 2, 3]),
      thumb: new Uint8Array([4]),
      contentType: "image/jpeg",
      width: 2560,
      height: 1440,
    });
    mocks.uploadAppearanceImage.mockResolvedValue(makeAppearance({ id: "pub-1" }));
    mocks.updateMyAppearance.mockResolvedValue({
      appearance: makeAppearance({ id: "pub-1", code: "my_pub_1", name: "Harbor Glow" }),
    });
    const appearance = createFakeAppearance();
    act(() => root.render(createElement(AppearanceShareDialogs, { appearance })));
    act(() => openShareAppearance());
    await flush();

    const dialog = dialogEl();
    expect(dialog.textContent).toContain("What to include");
    expect(checkboxIn(dialog, "Colors & theme").disabled).toBe(true);
    expect(checkboxIn(dialog, "Include background image").checked).toBe(true);
    act(() => setInputValue(dialog.querySelector<HTMLInputElement>("input")!, "Harbor Glow"));
    expect(buttonIn(dialog, "Publish").getAttribute("aria-disabled")).toBe("true");

    act(() => checkboxIn(dialog, "I have the right to share this image").click());
    act(() => buttonIn(dialog, "Publish").click());
    await vi.waitFor(() => expect(mocks.updateMyAppearance).toHaveBeenCalled());

    expect(mocks.prepareAppearanceImageRenditions).toHaveBeenCalledWith(
      expect.stringMatching(/^http:\/\/asset\.localhost\/local\/my-wallpaper\.png\?v=\d+$/),
    );
    const body = mocks.publishAppearance.mock.calls[0]![0].body;
    expect(body.visibility).toBe("off");
    expect(body.payload.background.media).toBe("image");
    expect(mocks.uploadAppearanceImage).toHaveBeenCalledTimes(2);
    expect(mocks.uploadAppearanceImage.mock.calls.map(([input]) => input.size)).toEqual([
      "full",
      "thumb",
    ]);
    for (const [input] of mocks.uploadAppearanceImage.mock.calls)
      expect(input).toMatchObject({
        id: "pub-1",
        contentType: "image/jpeg",
        rightsConfirmed: true,
      });
    expect(mocks.updateMyAppearance).toHaveBeenCalledWith({
      params: { id: "pub-1" },
      body: { visibility: "public" },
    });
    await vi.waitFor(() => expect(dialogEl().textContent).toContain("Appearance shared"));
  });

  it("keeps a failed image upload private and can publish without the image", async () => {
    mocks.accountState = signedInState;
    localStorage.setItem("bycoda.chatBackgroundPath", "/local/my-wallpaper.png");
    mocks.prepareAppearanceImageRenditions.mockResolvedValue({
      full: new Uint8Array([1, 2, 3]),
      thumb: new Uint8Array([4]),
      contentType: "image/jpeg",
      width: 2560,
      height: 1440,
    });
    mocks.uploadAppearanceImage
      .mockResolvedValueOnce(makeAppearance({ id: "pub-1" }))
      .mockRejectedValueOnce(new Error("upload failed"));
    mocks.deleteAppearanceImage.mockResolvedValue(makeAppearance({ id: "pub-1" }));
    const appearance = createFakeAppearance();
    act(() => root.render(createElement(AppearanceShareDialogs, { appearance })));
    act(() => openShareAppearance());
    await flush();

    const dialog = dialogEl();
    act(() => setInputValue(dialog.querySelector<HTMLInputElement>("input")!, "Harbor Glow"));
    act(() => checkboxIn(dialog, "I have the right to share this image").click());
    act(() => buttonIn(dialog, "Publish").click());
    await vi.waitFor(() =>
      expect(dialog.textContent).toContain("Could not upload the background image."),
    );
    expect(mocks.updateMyAppearance).not.toHaveBeenCalled();
    expect(buttonIn(dialog, "Publish").getAttribute("aria-disabled")).toBe("true");

    act(() => buttonIn(dialog, "Publish without image").click());
    await vi.waitFor(() => expect(mocks.updateMyAppearance).toHaveBeenCalled());
    expect(mocks.deleteAppearanceImage).toHaveBeenCalledWith({ id: "pub-1" });
    const update = mocks.updateMyAppearance.mock.calls[0]![0];
    expect(update.params).toEqual({ id: "pub-1" });
    expect(update.body.visibility).toBe("public");
    expect(update.body.payload.background.media).toBe("omitted");
  });
});

describe("CommunitySection outcomes", () => {
  const buttons = (label: string) =>
    Array.from(container.querySelectorAll("button")).filter(
      (button) => button.textContent?.trim() === label,
    );
  const render = async () => {
    act(() => {
      root.render(createElement(CommunitySection, { appearance: createFakeAppearance() }));
    });
    await flush();
  };

  it("states a failed account read once, with one retry", async () => {
    mocks.accountState = signedInState;
    mocks.listMyAppearances.mockRejectedValue(new Error("Offline"));
    await render();
    await vi.waitFor(() => expect(buttons("Try again")).toHaveLength(1));
    expect(container.textContent!.split("Could not load your shared and saved").length).toBe(2);
    expect(container.textContent).not.toContain("You have not shared any appearances yet.");
  });

  it("retries the next page, not the first, after Load more fails", async () => {
    mocks.listPublicAppearances
      .mockResolvedValueOnce({ items: [makeAppearance()], nextCursor: "next" })
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce({
        items: [makeAppearance({ id: "app-2", code: "two", name: "Second Page" })],
        nextCursor: null,
      });
    await render();
    await act(async () => buttons("Load more")[0]!.click());
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Could not load more appearances."),
    );
    expect(buttons("Load more")).toHaveLength(0);
    await act(async () => buttons("Try again")[0]!.click());
    await vi.waitFor(() => expect(container.textContent).toContain("Second Page"));
    expect(mocks.listPublicAppearances.mock.calls[2]![0].query.cursor).toBe("next");
  });

  it("offers no sign-in while the session is still being read", async () => {
    mocks.accountState = { phase: "starting" };
    await render();
    expect(container.textContent).not.toContain("Sign in to share and sync");
  });
});
