// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shouldShowOnboarding } from "../model/onboarding";
import OnboardingDialog from "./OnboardingDialog";
import { setDiagnosticsMode } from "../../diagnostics";

type State = Record<string, unknown>;
const account = vi.hoisted(() => ({
  state: { phase: "signed-out", notice: null, message: null } as State,
  signIn: vi.fn(() => Promise.resolve()),
  cancelSignIn: vi.fn(() => Promise.resolve()),
  stats: "off" as "on" | "off" | null,
}));
vi.mock("../../account", () => ({
  getStatsChoice: () => account.stats,
  statsDisclosure: () => "Shared statistics disclosure",
  getStatisticsMode: () => "off",
  setStatisticsMode: vi.fn(),
  subscribeStatisticsMode: () => () => undefined,
  useAccountState: () => account.state,
  signInFailure: (message: string | null) => ({
    title: "Sign-in did not finish. Try again.",
    detail: message ?? undefined,
  }),
  useAccount: () => ({
    state: account.state,
    signIn: account.signIn,
    cancelSignIn: account.cancelSignIn,
  }),
}));
vi.mock("../../../shared/ui/Modal", () => ({
  Modal: ({ children }: { children: unknown }) => children,
  ModalFooter: ({ children }: { children: unknown }) => children,
  ModalActions: ({ start, children }: { start?: React.ReactNode; children?: React.ReactNode }) =>
    createElement("div", { "data-modal-actions": "" }, start, children),
}));
vi.mock("../../connections/ui/ConnectionsSettings", () => ({ ConnectionsSettings: () => null }));
vi.mock("../../connections/ui/AddRemoteProjectDialog", () => ({
  AddRemoteProjectDialog: () => null,
}));
vi.mock("../../connections/model/connections", () => ({
  useRemoteMachines: () => ({ machines: [] }),
}));
vi.mock("../../sessions/ui/HarnessIcon", () => ({ HarnessIcon: () => null }));
vi.mock("../../sessions/ui/ProviderSignInDialog", () => ({ ProviderSignInDialog: () => null }));
vi.mock("./OnboardingCrewPreview", () => ({ OnboardingCrewPreview: () => null }));
vi.mock("./OnboardingAgents", () => ({ OnboardingAgents: () => null }));
vi.mock("./OnboardingPreferences", () => ({
  OnboardingWorkspace: () => createElement("h3", null, "Workspace body"),
  OnboardingAppearance: () => null,
}));
vi.mock("../../../platform/tauri/sessionImport", () => ({
  discoverImportableSessions: () => Promise.resolve({ candidates: [] }),
}));
vi.mock("../../sessions/import/importRunner", () => ({
  isUsableProjectFolder: () => true,
  runSessionImport: vi.fn(),
}));
vi.mock("../../sessions/data/sessionStore", () => ({
  importedSessionKeys: () => Promise.resolve([]),
}));
vi.mock("../../../platform/tauri/fs", () => ({ pickFolders: vi.fn() }));
vi.mock("../../projects/model/recents", () => ({ rememberProject: vi.fn() }));

let root: Root;
let container: HTMLDivElement;
const KEY = "bycoda.onboarding.account.v1";
const text = () => container.textContent ?? "";
async function render() {
  await act(async () =>
    root.render(
      createElement(OnboardingDialog, {
        onFinish: vi.fn(),
        onImported: vi.fn(),
        onOpenProject: vi.fn(),
      }),
    ),
  );
}
async function click(label: string) {
  const found = [...container.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === label,
  );
  if (!found) throw new Error(`Button not found: ${label}`);
  await act(async () => found.click());
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  setDiagnosticsMode("ask");
  vi.clearAllMocks();
  account.state = { phase: "signed-out", notice: null, message: null };
  account.stats = "off";
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("onboarding account step", () => {
  it("leads the first run with one secondary sign-in beside the footer Continue", async () => {
    await render();
    expect(text()).toContain("Sign in with browser");
    expect(text()).not.toContain("Continue as guest");
    expect(
      [...container.querySelectorAll("button")].find((item) => item.textContent === "Continue"),
    ).toBeTruthy();
  });

  it("continues without an account, persists the choice and moves on to the local setup", async () => {
    await render();
    await click("Continue");
    expect(text()).toContain("Workspace body");
    expect(localStorage.getItem(KEY)).not.toBeNull();
    expect(account.signIn).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    root = createRoot(container);
    await render();
    expect(text()).not.toContain("Sign in with browser");
  });

  it("asks about anonymous statistics after the account step until answered", async () => {
    account.stats = null;
    await render();
    await click("Continue");
    expect(text()).toContain("Privacy & data");
    expect(text()).toContain("Share anonymous usage statistics");
    expect(text()).toContain("Share diagnostic logs");
    await click("Continue");
    expect(text()).toContain("Workspace body");
  });

  it("starts the browser sign-in", async () => {
    await render();
    await click("Sign in with browser");
    expect(account.signIn).toHaveBeenCalledOnce();
  });

  it("offers cancel while waiting for the browser", async () => {
    account.state = { phase: "signing-in" };
    await render();
    await click("Stop");
    expect(account.cancelSignIn).toHaveBeenCalledOnce();
  });

  it("shows success after sign-in and lets setup continue", async () => {
    account.state = {
      phase: "signed-in",
      context: { user: { displayName: "Ada", email: "ada@example.com" } },
    };
    await render();
    expect(text()).toContain("Signed in as Ada");
    await click("Continue");
    expect(text()).toContain("Workspace body");
  });

  it("returns to the step with the error and keeps Continue on failure", async () => {
    account.state = { phase: "signed-out", notice: "sign-in-failed", message: "Network down" };
    await render();
    // The translated title leads; a short plain host reason reads under it, not behind Details.
    expect(text()).toContain("Sign-in did not finish. Try again.");
    expect(text()).toContain("Network down");
    expect(text()).toContain("Continue");
    account.state = { phase: "signed-out", notice: "declined", message: null };
    await render();
    // The user stopped it themselves, so no notice repeats that.
    expect(text()).not.toContain("Sign-in was cancelled.");
    expect(text()).toContain("Sign in with browser");
  });

  it("is hidden when accounts are not available in the build", async () => {
    account.state = { phase: "unavailable" };
    await render();
    expect(text()).not.toContain("Sign in with browser");
    expect(text()).toContain("Workspace body");
  });

  it("does not interrupt users who already completed onboarding", () => {
    localStorage.setItem("bycoda.onboarding.v1", "complete");
    expect(
      shouldShowOnboarding({ projects: 0, sessions: 0, restored: false, transferred: false }),
    ).toBe(false);
  });
});
