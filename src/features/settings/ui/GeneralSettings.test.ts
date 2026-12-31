// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { GeneralPage, HelpSettings, UpdateRow } from "./GeneralSettings";
import { LANGUAGE_STORAGE_KEY, DOMAIN_LANGUAGE_STORAGE_KEYS } from "../../../shared/i18n";
const mocks = vi.hoisted(() => ({
  reset: null as null | (() => Promise<void>),
  session: vi.fn(),
  language: vi.fn(),
  domain: vi.fn(),
  version: vi.fn(),
  enabled: vi.fn(),
  confirmed: vi.fn(async (_key: string, _value: unknown) => true),
  updateFlow: vi.fn(),
}));
vi.mock("../model/agentDefaults", async (original) => {
  const actual = await original<object>();
  const { acceptAgentDefaults } = await import("../model/agentDefaultsStore");
  const { DEFAULT_AGENT_DEFAULTS } = await import("../../tasks/model/hostSettings");
  let record = { ...DEFAULT_AGENT_DEFAULTS, version: 1 };
  return {
    ...actual,
    saveAgentDefaultConfirmed: async (key: string, value: unknown) => {
      if (!(await mocks.confirmed(key, value))) return false;
      record = { ...record, [key]: value };
      acceptAgentDefaults({ agentDefaults: record });
      return true;
    },
  };
});
vi.mock("../../../app/model/updater", async (original) => ({
  ...(await original<object>()),
  readAppVersion: mocks.version,
  isUpdaterEnabled: mocks.enabled,
  knownAppVersionState: () => undefined,
  knownUpdaterEnabledState: () => undefined,
  runUpdateFlow: mocks.updateFlow,
}));
vi.mock("../../../shared/ui/settings", async (original) => ({
  ...(await original<object>()),
  useSettingsPageReset: (reset: () => Promise<void>) => {
    mocks.reset = reset;
  },
}));
vi.mock("../../../shared/i18n", async (original) => ({
  ...(await original<object>()),
  setLanguagePreference: mocks.language,
  setDomainLanguagePreference: mocks.domain,
}));
vi.mock("./SessionFolderSettings", () => ({
  SessionFolderRow: () => null,
  restoreSessionFolderDefault: mocks.session,
}));
vi.mock("./GeneralProductDetails", () => ({
  ProductDetails: () => createElement("div", { "data-testid": "product-details" }),
}));
it("restores language preferences without resetting workspace folders", async () => {
  mocks.language.mockResolvedValue(undefined);
  mocks.domain.mockResolvedValue(undefined);
  renderToStaticMarkup(createElement(GeneralPage, { onOpenWhatsNew: () => {} }));
  await expect(mocks.reset!()).resolves.toBeUndefined();
  expect(mocks.language).toHaveBeenCalledWith("system");
  expect(mocks.domain).toHaveBeenCalledWith("git", "en");
  expect(mocks.domain).toHaveBeenCalledWith("technical", "en");
  expect(mocks.session).not.toHaveBeenCalled();
});

it("does not hide a rejected durable preference write behind partial reset success", async () => {
  mocks.confirmed.mockRejectedValueOnce(new Error("Host rejected write"));
  mocks.session.mockResolvedValue(undefined);
  renderToStaticMarkup(createElement(GeneralPage, { onOpenWhatsNew: () => {} }));
  await expect(mocks.reset!()).rejects.toThrow("Some settings could not be reset");
  expect(mocks.session).not.toHaveBeenCalled();
});

it("shows retry for unknown build metadata and keeps a verified fork disabled", async () => {
  mocks.version.mockRejectedValueOnce(new Error("read failed")).mockResolvedValue("0.5.70-test");
  mocks.enabled.mockRejectedValueOnce(new Error("read failed")).mockResolvedValue(false);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  try {
    await act(async () => root.render(createElement(UpdateRow, { onOpenWhatsNew: () => {} })));
    expect(container.textContent).toContain("Could not read update information.");
    expect(container.textContent).not.toContain("0.0.0");
    const retry = [...container.querySelectorAll("button")].find(
      (node) => node.textContent === "Retry",
    )!;
    await act(async () => retry.click());
    expect(container.textContent).toContain("0.5.70-test");
    expect(container.textContent).toContain("Automatic updates are disabled in this build.");
    expect(container.textContent).not.toContain("Could not read update information.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("reports session-only language resets when persisted preferences remain unchanged", async () => {
  mocks.session.mockResolvedValue(undefined);
  const keys = [
    LANGUAGE_STORAGE_KEY,
    DOMAIN_LANGUAGE_STORAGE_KEYS.git,
    DOMAIN_LANGUAGE_STORAGE_KEYS.technical,
  ];
  for (const key of keys) {
    localStorage.setItem(key, key === LANGUAGE_STORAGE_KEY ? "tr" : "app");
    try {
      renderToStaticMarkup(createElement(GeneralPage, { onOpenWhatsNew: () => {} }));
      await expect(mocks.reset!()).rejects.toThrow("Some settings could not be reset");
    } finally {
      localStorage.removeItem(key);
    }
  }
});

it("does not restate sleep and screen labels as row descriptions", () => {
  const markup = renderToStaticMarkup(createElement(GeneralPage, { onOpenWhatsNew: () => {} }));
  expect(markup).not.toContain("Choose when this computer can sleep again");
  expect(markup).not.toContain("Keep the display awake while sleep prevention is active.");
  expect(markup).not.toContain("Keep this computer awake while an agent is working.");
  expect(markup).not.toContain("Applies to this computer, not remote computers running agents.");
});

it("keeps feedback privacy guidance without repeating the action as a description", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(HelpSettings)));
    const row = container.querySelector('[data-setting-id="send-feedback"]')!;
    expect(row.textContent).not.toContain("Report a problem or suggest an improvement.");
    const help = row.querySelector<HTMLElement>('[role="img"][aria-label="Help"]')!;
    await act(async () => help.focus());
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
      "Nothing from your sessions, code, logs",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not repeat the update action as an idle status line", () => {
  const markup = renderToStaticMarkup(createElement(UpdateRow, { onOpenWhatsNew: () => {} }));
  expect(markup).toContain("Check for updates");
  expect(markup).not.toContain("Check for a newer version.");
});

it("keeps the update button on the running install and says it is downloading once", async () => {
  mocks.version.mockResolvedValue("0.5.70");
  mocks.enabled.mockResolvedValue(true);
  mocks.updateFlow.mockImplementationOnce(
    (_interactive: boolean, report: (snapshot: object) => void) => {
      report({ phase: "downloading", currentVersion: "0.5.70", progress: 42 });
      return new Promise(() => {});
    },
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  try {
    await act(async () => root.render(createElement(UpdateRow, { onOpenWhatsNew: () => {} })));
    const button = (label: string) =>
      [...container.querySelectorAll("button")].find((node) => node.textContent?.includes(label));
    await act(async () => button("Check for updates")!.click());
    expect(button("Check for updates")).toBeUndefined();
    // Unavailable without a spinner of its own: the bar is the one moving indicator.
    expect(button("Install and restart")!.getAttribute("aria-disabled")).toBe("true");
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();
    expect(container.querySelector('[data-state="loading"]')).toBeNull();
    expect(container.textContent!.match(/Downloading/g)).toHaveLength(1);
    expect(container.querySelector('[role="progressbar"]')!.getAttribute("aria-valuenow")).toBe(
      "42",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("names a failed install as such and leaves one retry on the button", async () => {
  mocks.version.mockResolvedValue("0.5.70");
  mocks.enabled.mockResolvedValue(true);
  mocks.updateFlow.mockImplementationOnce(
    async (_interactive: boolean, report: (snapshot: object) => void) => {
      report({
        phase: "error",
        currentVersion: "0.5.70",
        availableVersion: "0.6.0",
        error: "disk full",
      });
    },
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  try {
    await act(async () => root.render(createElement(UpdateRow, { onOpenWhatsNew: () => {} })));
    const buttons = () => [...container.querySelectorAll("button")];
    await act(async () =>
      buttons()
        .find((node) => node.textContent?.includes("Check for updates"))!
        .click(),
    );
    expect(container.textContent).toContain("Couldn't install the update.");
    expect(container.textContent).not.toContain("Update check failed.");
    expect(buttons().some((node) => node.textContent === "Retry")).toBe(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("stops showing a loading version once it could not be read", async () => {
  mocks.version.mockRejectedValue(new Error("read failed"));
  mocks.enabled.mockResolvedValue(true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  try {
    await act(async () => root.render(createElement(UpdateRow, { onOpenWhatsNew: () => {} })));
    expect(container.textContent).toContain("Unknown");
    expect(container.textContent).not.toContain("Loading…");
  } finally {
    mocks.version.mockReset();
    await act(async () => root.unmount());
    container.remove();
  }
});

it("labels the post-agent sleep delay clearly and explains disabled sleep sub-rows", async () => {
  mocks.version.mockResolvedValue("0.5.70");
  mocks.enabled.mockResolvedValue(true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  try {
    await act(async () => root.render(createElement(GeneralPage, { onOpenWhatsNew: () => {} })));
    const durationRow = container.querySelector('[data-setting-id="keep-awake-duration"]')!;
    const screenRow = container.querySelector('[data-setting-id="keep-awake-screen"]')!;
    expect(durationRow.textContent).toContain("Stay awake after agents finish");
    expect(durationRow.textContent).toContain("No extra time");
    expect(
      durationRow.querySelector('button[aria-label^="Stay awake after agents finish:"]'),
    ).not.toBeNull();

    const keepAwakeSwitch = container.querySelector<HTMLButtonElement>(
      '[data-setting-id="keep-awake"] [role="switch"]',
    )!;
    if (keepAwakeSwitch.getAttribute("aria-checked") === "true") {
      await act(async () => keepAwakeSwitch.click());
    }
    expect(durationRow.getAttribute("aria-disabled")).toBe("true");
    expect(screenRow.getAttribute("aria-disabled")).toBe("true");
    expect(durationRow.textContent).toContain("Turn on Prevent sleep while agents work first");
    expect(screenRow.textContent).toContain("Turn on Prevent sleep while agents work first");

    // Restore default on state for sibling tests.
    await act(async () => keepAwakeSwitch.click());
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("places Build details last under About", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  try {
    await act(async () => root.render(createElement(HelpSettings)));
    const product = container.querySelector('[data-testid="product-details"]')!;
    const build = container.querySelector('[data-testid="build-identity-details"]')!;
    expect(product.compareDocumentPosition(build) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
