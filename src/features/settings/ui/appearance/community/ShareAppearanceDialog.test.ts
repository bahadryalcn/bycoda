// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountState } from "../../../../account";
import type { SavedTheme } from "../../../model/savedThemes";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  accountState: { phase: "signed-out", notice: null, message: null } as AccountState,
  authProvider: "clerk" as "clerk" | "supabase",
  signIn: vi.fn(async () => undefined),
  signInWithProvider: vi.fn(async () => undefined),
  cancelSignIn: vi.fn(async () => undefined),
  requestEmailCode: vi.fn(async () => undefined),
  verifyEmailCode: vi.fn(async () => undefined),
  signInWithPassword: vi.fn(async () => undefined),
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
  accountApi: () => ({}),
  reportAccountFailure: vi.fn(async () => undefined),
}));

vi.mock("../../../../../platform/tauri/openExternal", () => ({
  openExternal: vi.fn(async () => undefined),
}));

vi.mock("../../../../../platform/tauri/clipboard", () => ({
  copyText: vi.fn(async () => undefined),
}));

import { ShareAppearanceDialog } from "./ShareAppearanceDialog";

const SAVED_THEME: SavedTheme = {
  id: "saved-1",
  name: "Midnight Indigo",
  createdAt: 1,
  updatedAt: 1,
  look: {
    themePreference: "dark",
    themeHue: 225,
    themeSaturation: 38,
    themeDarkLightness: 10,
    accentColor: "#a7bbff",
    canvasBackground: "tinted",
  },
};

const SIGNED_IN_STATE: AccountState = {
  phase: "signed-in",
  context: {
    user: {
      id: "user-1",
      email: "ada@example.com",
      displayName: "Ada",
      status: "active",
      createdAt: "2026-01-01T00:00:00Z",
    },
    organizations: [],
  } as unknown as Extract<AccountState, { phase: "signed-in" }>["context"],
  deviceId: "dev-1",
  verifiedAt: Date.now(),
  stale: false,
};

let container: HTMLDivElement;
let root: Root;

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function buttonNamed(text: string): HTMLButtonElement | undefined {
  return [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (button) => button.textContent?.trim() === text,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.accountState = { phase: "signed-out", notice: null, message: null };
  mocks.authProvider = "clerk";
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("ShareAppearanceDialog sign-in flow", () => {
  it("shows localized denial and failure notices for Clerk with retry and keeps cancellation intact", async () => {
    const onClose = vi.fn();
    mocks.accountState = { phase: "signed-out", notice: "declined", message: null };
    await act(async () =>
      root.render(
        createElement(ShareAppearanceDialog, {
          target: { kind: "saved", theme: SAVED_THEME },
          onClose,
        }),
      ),
    );
    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Sign-in was cancelled in the browser.");
    await act(async () => buttonNamed("Sign in")?.click());
    expect(mocks.signIn).toHaveBeenCalledTimes(1);

    mocks.accountState = {
      phase: "signed-out",
      notice: "sign-in-failed",
      message: "raw native token exchange failure",
    };
    await act(async () =>
      root.render(
        createElement(ShareAppearanceDialog, {
          target: { kind: "saved", theme: SAVED_THEME },
          onClose,
        }),
      ),
    );
    expect(dialog.textContent).toContain("Sign-in did not finish. Try again.");
    expect(dialog.textContent).not.toContain("raw native token exchange failure");
    expect(dialog.textContent).toContain("Details");
    await act(async () => buttonNamed("Sign in")?.click());
    expect(mocks.signIn).toHaveBeenCalledTimes(2);

    mocks.accountState = { phase: "signing-in" };
    await act(async () =>
      root.render(
        createElement(ShareAppearanceDialog, {
          target: { kind: "saved", theme: SAVED_THEME },
          onClose,
        }),
      ),
    );
    await act(async () => buttonNamed("Cancel")?.click());
    expect(mocks.cancelSignIn).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("offers the Supabase sign-in flow with notices and preserves the share target after signing in", async () => {
    const onClose = vi.fn();
    mocks.authProvider = "supabase";
    mocks.accountState = {
      phase: "signed-out",
      notice: "sign-in-failed",
      message: "raw supabase oauth error",
    };
    await act(async () =>
      root.render(
        createElement(ShareAppearanceDialog, {
          target: { kind: "saved", theme: SAVED_THEME },
          onClose,
        }),
      ),
    );

    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Sign-in did not finish. Try again.");
    expect(dialog.textContent).not.toContain("raw supabase oauth error");
    expect(dialog.textContent).toContain("Details");

    const google = buttonNamed("Google");
    expect(google).toBeTruthy();
    await act(async () => google?.click());
    expect(mocks.signInWithProvider).toHaveBeenCalledWith("google");
    expect(mocks.signIn).not.toHaveBeenCalled();

    const emailInput = dialog.querySelector<HTMLInputElement>('input[type="email"]')!;
    expect(emailInput).toBeTruthy();
    await act(async () => setInputValue(emailInput, "ada@example.com"));
    await act(async () => buttonNamed("Send")?.click());
    expect(mocks.requestEmailCode).toHaveBeenCalledWith("ada@example.com");

    mocks.accountState = { phase: "signing-in" };
    await act(async () =>
      root.render(
        createElement(ShareAppearanceDialog, {
          target: { kind: "saved", theme: SAVED_THEME },
          onClose,
        }),
      ),
    );
    await act(async () => buttonNamed("Stop")?.click());
    expect(mocks.cancelSignIn).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();

    mocks.accountState = SIGNED_IN_STATE;
    await act(async () =>
      root.render(
        createElement(ShareAppearanceDialog, {
          target: { kind: "saved", theme: SAVED_THEME },
          onClose,
        }),
      ),
    );
    const nameInput = dialog.querySelector<HTMLInputElement>("input[maxlength]")!;
    expect(nameInput.value).toBe("Midnight Indigo");
    expect(buttonNamed("Publish")).toBeTruthy();
  });
});
