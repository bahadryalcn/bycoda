// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ProviderDetailHeader } from "./ProviderStatusGroup";
import { ProviderList, providerMetaLine, type ProviderListEntry } from "./ProviderList";
import { clearCachedRateLimits, setCachedRateLimits } from "../model/rateLimitsCache";
import { idleRateLimits, type RateLimitStatus } from "../model/rateLimits";
const entry: ProviderListEntry = {
  harness: "codex",
  available: true,
  isDefault: true,
  inPicker: true,
  pickerLocked: false,
  version: "1.2.3",
  updateAvailable: false,
  auth: { tone: "ready", label: "Signed in" },
};
it("paints the provider selection and picker switch inside one shared row", () => {
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(
    createElement(ProviderList, {
      entries: [entry],
      active: "codex",
      probed: true,
      disabled: false,
      onSelect: vi.fn(),
      onPickerVisible: vi.fn(),
      onSetup: vi.fn(),
    }),
  );
  const row = root.querySelector(".provider-cli-item");
  expect(row?.hasAttribute("data-action-host")).toBe(true);
  expect(row?.hasAttribute("data-selected")).toBe(true);
  expect(row?.querySelector('[aria-current="true"]')).not.toBeNull();
  expect(row?.querySelector('[role="switch"]')?.closest("[data-action-inline]")).not.toBeNull();
  expect(row?.querySelector("button button")).toBeNull();
});
it("keeps CLI versions out of Accounts metadata and marks default and auth semantically", () => {
  expect(providerMetaLine(entry)).not.toContain("1.2.3");
  const html = renderToStaticMarkup(
    createElement(ProviderList, {
      entries: [entry],
      active: "codex",
      probed: true,
      disabled: false,
      onSelect: vi.fn(),
      onPickerVisible: vi.fn(),
      onSetup: vi.fn(),
    }),
  );
  expect(html).toContain('aria-label="Codex, Signed in, Default provider"');
  expect(html).toContain('aria-current="true"');
  expect(html).toContain("Show Codex in the model picker");
});

it("keeps a busy picker switch focusable with an accessible account-operation reason, blocks toggling, and restores toggling when cleared", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onPickerVisible = vi.fn();
  const hiddenEntry: ProviderListEntry = { ...entry, inPicker: false };
  try {
    await act(async () =>
      root.render(
        createElement(ProviderList, {
          entries: [hiddenEntry],
          active: "codex",
          probed: true,
          disabled: true,
          onSelect: vi.fn(),
          onPickerVisible,
        }),
      ),
    );
    const toggle = host.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle).not.toBeNull();
    // Focusable busy state, not natively disabled.
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute("aria-busy")).toBe("true");
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    const describedBy = toggle.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const reasonText = describedBy!
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    expect(reasonText).toContain("account operation");

    // Clicking while busy does not toggle visibility.
    await act(async () => toggle.click());
    expect(onPickerVisible).not.toHaveBeenCalled();

    // Clearing busy removes the busy state and lets a hidden provider be re-enabled.
    await act(async () =>
      root.render(
        createElement(ProviderList, {
          entries: [hiddenEntry],
          active: "codex",
          probed: true,
          disabled: false,
          onSelect: vi.fn(),
          onPickerVisible,
        }),
      ),
    );
    const readyToggle = host.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(readyToggle.getAttribute("aria-busy")).not.toBe("true");
    expect(readyToggle.getAttribute("aria-disabled")).not.toBe("true");
    expect(readyToggle.getAttribute("aria-describedby")).toBeNull();
    await act(async () => readyToggle.click());
    expect(onPickerVisible).toHaveBeenCalledWith("codex", true);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("shows standalone sign-in once in the header without inferring readiness from installation", () => {
  const unknown = renderToStaticMarkup(
    createElement(ProviderDetailHeader, { harness: "cursor", available: true }),
  );
  expect(unknown).not.toContain("Sign-in");
  expect(unknown).not.toContain("CLI detected");
  expect(unknown).not.toContain("Verified ready");
  const completed = renderToStaticMarkup(
    createElement(ProviderDetailHeader, {
      harness: "cursor",
      available: true,
      signInCompleted: true,
    }),
  );
  expect(completed).toContain("CLI sign-in completed");
  expect(completed).not.toContain("Unknown");
});

it("uses sign-in metadata without repeated installation filler", () => {
  expect(providerMetaLine(entry)).toBe("Signed in");
  expect(providerMetaLine({ ...entry, auth: null })).toBe("");
  expect(providerMetaLine({ ...entry, accountSummary: "3 accounts · 1 signed out" })).toBe(
    "3 accounts · 1 signed out",
  );
});

it.each([
  ["ok", "Signed in"],
  ["unavailable", "Signed out"],
  ["fetching", "Checking…"],
  ["error", "Not checked"],
] satisfies [RateLimitStatus, string][])(
  "shows Grok %s cache state in header and rail",
  (status, label) => {
    // Only the fetch layer's structured reason proves a sign-out; an unavailable status alone does not.
    setCachedRateLimits("grok", "default", {
      ...idleRateLimits("grok"),
      status,
      ...(status === "unavailable" ? { reason: "signedOut" as const } : {}),
    });
    try {
      const header = renderToStaticMarkup(
        createElement(ProviderDetailHeader, {
          harness: "grok",
          available: true,
          signInCompleted: true,
        }),
      );
      expect(header).toContain(`Sign-in: ${label}`);
      const rail = renderToStaticMarkup(
        createElement(ProviderList, {
          entries: [{ ...entry, harness: "grok", auth: null }],
          active: "grok",
          probed: true,
          disabled: false,
          onSelect: vi.fn(),
          onPickerVisible: vi.fn(),
          onSetup: vi.fn(),
        }),
      );
      expect(rail).toContain(label);
      expect(rail).not.toContain('data-button-layout="stacked"');
      if (status === "error" || status === "fetching")
        expect(rail).toContain('data-tone="secondary"');
    } finally {
      clearCachedRateLimits("grok");
    }
  },
);

it("keeps installed, installable and ACP provider icons beside their labels", () => {
  const html = renderToStaticMarkup(
    createElement(ProviderList, {
      entries: [
        entry,
        { ...entry, harness: "cursor", available: false },
        { ...entry, harness: "acp", available: false },
      ],
      active: "cursor",
      probed: true,
      disabled: false,
      onSelect: vi.fn(),
      onPickerVisible: vi.fn(),
      onSetup: vi.fn(),
    }),
  );
  expect(html).not.toContain('data-button-layout="stacked"');
  expect(html.match(/provider-cli-option-copy/g)).toHaveLength(3);
});

it("says a CLI nobody answered for is being checked or not checked, never not installed", () => {
  const checking = { ...entry, available: false, unknown: "checking" } as const;
  expect(providerMetaLine(checking)).toBe("Checking CLI…");
  expect(providerMetaLine({ ...checking, unknown: "unchecked" })).toBe("Not checked");
  expect(providerMetaLine({ ...entry, available: false })).toBe("Not installed");
  const render = (probed: boolean) =>
    renderToStaticMarkup(
      createElement(ProviderList, {
        entries: [
          entry,
          { ...entry, harness: "codex", available: false, unknown: "unchecked" },
          { ...entry, harness: "cursor", available: false },
        ],
        active: "claude",
        probed,
        disabled: false,
        onSelect: vi.fn(),
        onPickerVisible: vi.fn(),
      }),
    );
  // Settled: the one known-missing CLI moves to "Available to install"; the unchecked one stays up.
  const settled = render(true);
  expect(settled).toContain("Available to install");
  expect(settled.indexOf("Not checked")).toBeLessThan(settled.indexOf("Available to install"));
  // Not settled: the order is not final, so nothing is grouped away yet.
  expect(render(false)).not.toContain("Available to install");
});

it.each(["low", "exhausted"] as const)("keeps %s visible with several accounts", (tone) => {
  const label = tone === "low" ? "Running low" : "Exhausted";
  expect(providerMetaLine({ ...entry, accountSummary: "2 accounts", auth: { tone, label } })).toBe(
    `2 accounts, ${label}`,
  );
});

it("says a low-limit state once when one account's summary is its own label", () => {
  const low = { tone: "low", label: "Running low" } as const;
  expect(providerMetaLine({ ...entry, auth: low, accountSummary: "Running low" })).toBe(
    "Running low",
  );
  expect(providerMetaLine({ ...entry, auth: low, accountSummary: "2 accounts" })).toBe(
    "2 accounts, Running low",
  );
});
