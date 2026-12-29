// @vitest-environment happy-dom
// Keep this as .ts because the project test glob intentionally excludes .test.tsx.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { getLanguagePreference, setLanguagePreference } from "../../shared/i18n";
import type { ProviderRateLimits } from "../../features/providers/model/rateLimits";
import { providerAccountSignedOut } from "../../features/providers/model/accountUsage";
import { openExternal } from "../../platform/tauri/openExternal";
import { UsageProviderChip } from "./UsageProviderChip";
import { saveShowRemainingUsage } from "../../features/settings/model/displayPrefs";
import { PROVIDER_ACCOUNT_PROVIDERS } from "../../features/providers/model/providerAccounts";
import { HARNESS_TITLE } from "../../features/sessions/model/session";
import {
  clearCachedRateLimits,
  setCachedRateLimits,
} from "../../features/providers/model/rateLimitsCache";
import { invalidateProviderAccountIdentities } from "../../features/providers/model/providerAccountIdentity";
import { tooltipText } from "../../shared/ui/testing/tooltipText.test-support";

vi.mock("../../platform/tauri/openExternal", () => ({ openExternal: vi.fn(async () => {}) }));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: vi.fn(async () => null),
}));

const now = Date.parse("2026-09-16T12:00:00Z");

function codexLimits(): ProviderRateLimits {
  return {
    provider: "codex",
    session: {
      usedPercent: 42,
      windowMinutes: 300,
      resetsAt: now + 2 * 3_600_000,
    },
    weekly: {
      usedPercent: 81,
      windowMinutes: 10_080,
      resetsAt: now + 2 * 86_400_000 + 23 * 3_600_000,
    },
    monthly: null,
    resetCredits: {
      availableCount: 2,
      credits: [
        {
          id: "reset-1",
          resetType: "codexRateLimits",
          status: "available",
          grantedAt: now - 86_400_000,
          expiresAt: now + 12 * 86_400_000,
          title: "Referral reward",
          description: "One Codex rate-limit reset",
        },
        {
          id: "reset-2",
          resetType: "codexRateLimits",
          status: "available",
          grantedAt: now - 43_200_000,
          expiresAt: now + 18 * 86_400_000,
          title: "Backup reset",
          description: "A second Codex rate-limit reset",
        },
      ],
    },
    updatedAt: now,
    error: null,
    status: "ok",
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(invoke).mockReset().mockResolvedValue(null);
  clearCachedRateLimits();
  invalidateProviderAccountIdentities();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  clearCachedRateLimits();
  invalidateProviderAccountIdentities();
  vi.unstubAllGlobals();
});

function button(label: string): HTMLButtonElement {
  const result = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === label,
  );
  expect(result, label).toBeDefined();
  return result!;
}

/** Opens the first "Details" link and returns the raw error text its popover shows. */
async function openDetails(): Promise<string> {
  const open = () => document.body.querySelector('[aria-label="Error details"]');
  if (!open())
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>("button")]
        .find((item) => item.getAttribute("aria-label")?.startsWith("Details"))
        ?.click(),
    );
  return open()?.textContent ?? "";
}

describe("UsageProviderChip", () => {
  it("shows the Grok period without a fabricated quota or error", async () => {
    const limits: ProviderRateLimits = {
      ...codexLimits(),
      provider: "grok",
      session: null,
      weekly: null,
      monthly: null,
      resetCredits: null,
      billingPeriod: { kind: "weekly", endsAt: now + 3600000 },
    };
    act(() => root.render(createElement(UsageProviderChip, { limits, now })));
    await act(async () => button("Grok Build usage details").click());
    expect(document.body.textContent).toContain("Grok did not report a usage percentage.");
    expect(document.body.textContent).toContain("Resets in 1h");
    expect(document.body.textContent).not.toContain("%");
  });

  it("shows Claude plan changes without a spend action", async () => {
    const limits: ProviderRateLimits = {
      ...codexLimits(),
      provider: "claude",
      resetCredits: null,
      resetInfo: "plan_changed",
    };
    act(() => root.render(createElement(UsageProviderChip, { limits, now })));
    await act(async () => button("Claude Code usage details").click());
    expect(document.body.textContent).toContain("Banked resets");
    expect(document.body.textContent).toContain("Plan changed");
    expect(document.body.textContent).not.toContain("0 available");
    await act(async () => button("Claude · Usage").click());
    expect(openExternal).toHaveBeenCalledWith("https://claude.ai/settings/usage");
    expect(document.body.textContent).not.toContain("Use reset");
  });

  it.each([
    ["claude", "Claude Code"],
    ["grok", "Grok Build"],
  ] as const)("keeps %s refresh in the title row", async (provider, name) => {
    const limits = { ...codexLimits(), provider, resetCredits: null };
    const onRefresh = vi.fn(async () => {});
    act(() => root.render(createElement(UsageProviderChip, { limits, now, onRefresh })));
    await act(async () => button(`${name} usage details`).click());

    const heading = document.querySelector('[role="dialog"] h2');
    const refresh = button("Refresh usage");
    expect(heading?.parentElement?.contains(refresh)).toBe(true);
    await act(async () => refresh.click());
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("keeps missing Codex quota distinct from a signed-out account", async () => {
    const limits: ProviderRateLimits = {
      ...codexLimits(),
      session: null,
      weekly: null,
      resetCredits: null,
      status: "unavailable",
      error: "No Codex usage data",
    };
    const onReconnect = vi.fn(async () => {});
    act(() => root.render(createElement(UsageProviderChip, { limits, now, onReconnect })));

    const trigger = button("Codex usage details");
    expect(trigger.textContent).not.toContain("not connected");
    await act(async () => trigger.click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Usage unavailable");
    expect(dialog?.textContent).not.toContain("Not connected");
    expect(await openDetails()).toContain(limits.error);
  });

  it("keeps the saved age quietly and hides a window after its reset", async () => {
    const limits: ProviderRateLimits = {
      ...codexLimits(),
      provider: "claude",
      updatedAt: now - 16 * 60_000,
      session: { usedPercent: 100, windowMinutes: 300, resetsAt: now },
      status: "error",
      error: "temporary quota failure",
    };
    act(() => root.render(createElement(UsageProviderChip, { limits, now })));

    await act(async () => button("Claude Code usage details").click());

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Updated 16m ago");
    expect(dialog?.textContent).not.toContain("Refresh failed");
    expect(dialog?.textContent).not.toContain("Resets now");
    expect(dialog?.textContent).toContain("—");
    expect(dialog?.textContent).not.toContain("100% used");
    expect(dialog?.textContent).toContain("81% used");
    expect(dialog?.textContent).toContain("Weekly limit");
  });

  it("briefly marks only a failed manual refresh and allows retry", async () => {
    const onRefresh = vi.fn(async () => {}).mockRejectedValueOnce(new Error("offline"));
    act(() =>
      root.render(createElement(UsageProviderChip, { limits: codexLimits(), now, onRefresh })),
    );
    await act(async () => button("Codex usage details").click());
    vi.useFakeTimers();
    try {
      await act(async () => button("Refresh usage").click());
      expect(button("Try again").disabled).toBe(false);
      act(() => vi.advanceTimersByTime(3000));
      await act(async () => button("Refresh usage").click());
      expect(onRefresh).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the details header to an icon-only refresh without a provider-usage link", async () => {
    const onRefresh = vi.fn(async () => {});
    act(() =>
      root.render(
        createElement(UsageProviderChip, {
          limits: codexLimits(),
          now,
          onRefresh,
        }),
      ),
    );
    await act(async () => button("Codex usage details").click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).not.toContain("Provider usage");
    expect(dialog.textContent).not.toContain("Refresh usage");
    await act(async () => button("Refresh usage").click());
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("keeps an unknown Claude quota distinct from zero capacity", async () => {
    const limits: ProviderRateLimits = {
      ...codexLimits(),
      provider: "claude",
      session: null,
      weekly: null,
      resetCredits: null,
      status: "error",
      error: "Claude usage will update when this account is used again",
    };
    act(() => root.render(createElement(UsageProviderChip, { limits, now })));
    const trigger = button("Claude Code usage details");
    expect(trigger.querySelector('[role="meter"]')).toBeNull();
    expect(trigger.textContent).not.toContain("0%");
    expect(await tooltipText(trigger)).toBe(limits.error);
    await act(async () => trigger.click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(await openDetails()).toContain(limits.error);
    expect(dialog?.querySelector('[role="meter"]')).toBeNull();
  });
  it("shows an idle Claude account's pending renewal as a note, not a failure", async () => {
    const note = "Usage updates the next time this account is used.";
    const limits: ProviderRateLimits = {
      ...codexLimits(),
      provider: "claude",
      session: null,
      weekly: null,
      resetCredits: null,
      status: "error",
      error: "Claude usage will update when this account is used again",
      renewalPending: true,
    };
    act(() => root.render(createElement(UsageProviderChip, { limits, now })));
    const trigger = button("Claude Code usage details");
    expect(await tooltipText(trigger)).toBe(note);
    await act(async () => trigger.click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain(note);
    expect(dialog?.textContent).not.toContain("Could not read the provider status.");
  });
  it("keeps usage selections independent across providers with the same account ids", async () => {
    const onSelectAccount = vi.fn();
    for (const provider of PROVIDER_ACCOUNT_PROVIDERS) {
      setCachedRateLimits(provider, "account-work", {
        ...codexLimits(),
        provider,
        resetCredits: null,
        weekly: {
          ...codexLimits().weekly!,
          usedPercent: provider === "claude" ? 13 : 27,
        },
      });
    }
    act(() =>
      root.render(
        createElement(
          "div",
          null,
          ...PROVIDER_ACCOUNT_PROVIDERS.map((provider) =>
            createElement(UsageProviderChip, {
              key: provider,
              limits: { ...codexLimits(), provider, resetCredits: null },
              now,
              usageOnly: true,
              accountId: "default",
              onSelectAccount,
              accounts: [
                { id: "default", provider, label: "personal" },
                { id: "account-work", provider, label: "work" },
              ],
            }),
          ),
        ),
      ),
    );
    for (const provider of PROVIDER_ACCOUNT_PROVIDERS) {
      await act(async () => button(`${HARNESS_TITLE[provider]} usage details`).click());
      await act(async () => button("work").click());
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
        provider === "claude" ? "13% used" : "27% used",
      );
      await act(async () => button(`${HARNESS_TITLE[provider]} usage details`).click());
    }
    await act(async () => button("Claude Code usage details").click());
    expect(button("work").getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("13% used");
    expect(onSelectAccount).not.toHaveBeenCalled();
  });

  it("hides reset actions for another account even during an existing confirmation", async () => {
    setCachedRateLimits("codex", "account-work", codexLimits());
    const onConsumeReset = vi.fn(async () => "reset" as const);
    act(() =>
      root.render(
        createElement(UsageProviderChip, {
          limits: codexLimits(),
          now,
          usageOnly: true,
          accountId: "default",
          accounts: [
            { id: "default", provider: "codex", label: "personal" },
            { id: "account-work", provider: "codex", label: "work" },
          ],
          onConsumeReset,
        }),
      ),
    );
    await act(async () => button("Codex usage details").click());
    const useReset = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent === "Use reset",
    )!;
    act(() => useReset.click());
    expect(document.body.textContent).toContain("Spend this reset now?");
    await act(async () => button("work").click());
    expect(document.body.textContent).not.toContain("Spend this reset now?");
    expect(document.body.textContent).not.toContain("Use reset");
    expect(onConsumeReset).not.toHaveBeenCalled();
  });

  it.each(PROVIDER_ACCOUNT_PROVIDERS)(
    "browses multiple %s accounts without changing the footer or session account",
    async (provider) => {
      const personal: ProviderRateLimits = {
        ...codexLimits(),
        provider,
        resetCredits: null,
      };
      const work: ProviderRateLimits = {
        ...personal,
        weekly: { ...personal.weekly!, usedPercent: 13 },
      };
      const secondary: ProviderRateLimits = {
        ...personal,
        weekly: { ...personal.weekly!, usedPercent: 27 },
      };
      setCachedRateLimits(provider, "account-work", work);
      setCachedRateLimits(provider, "account-secondary", secondary);
      const onSelectAccount = vi.fn();
      const onAddAccount = vi.fn();
      const onReconnect = vi.fn();
      const props = {
        limits: personal,
        now,
        usageOnly: true,
        accountId: "default",
        accounts: [
          { id: "default", provider, label: "personal" },
          { id: "account-work", provider, label: "work" },
          { id: "account-secondary", provider, label: "secondary" },
        ],
        onSelectAccount,
        onAddAccount,
        onReconnect,
      };
      act(() => root.render(createElement(UsageProviderChip, props)));
      const trigger = button(`${HARNESS_TITLE[provider]} usage details`);
      const originalChip = trigger.textContent;
      await act(async () => trigger.click());
      await act(async () => button("work").click());
      expect(button("work").getAttribute("aria-pressed")).toBe("true");
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain("13% used");
      expect(trigger.textContent).toBe(originalChip);
      await act(async () => button("secondary").click());
      expect(button("secondary").getAttribute("aria-pressed")).toBe("true");
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain("27% used");
      expect(trigger.textContent).toBe(originalChip);
      await act(async () => button("personal").click());
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain("81% used");
      await act(async () => button("work").click());
      await act(async () =>
        root.render(
          createElement(UsageProviderChip, {
            ...props,
            accounts: [props.accounts[0]],
          }),
        ),
      );
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain("81% used");
      expect(onSelectAccount).not.toHaveBeenCalled();
      expect(onAddAccount).not.toHaveBeenCalled();
      expect(onReconnect).not.toHaveBeenCalled();
    },
  );

  it("loads usage for the browsed account and does not offer sign-in for it", async () => {
    const personal: ProviderRateLimits = {
      ...codexLimits(),
      provider: "claude",
      resetCredits: null,
    };
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "fetch_claude_usage") {
        return { status: "error", error: "Claude sign-in expired" };
      }
      return null;
    });
    const onReconnect = vi.fn();
    act(() =>
      root.render(
        createElement(UsageProviderChip, {
          limits: personal,
          now,
          usageOnly: true,
          accountId: "default",
          accounts: [
            { id: "default", provider: "claude", label: "personal" },
            { id: "account-work", provider: "claude", label: "work" },
          ],
          onReconnect,
        }),
      ),
    );
    await act(async () => button("Claude Code usage details").click());
    expect(invoke).not.toHaveBeenCalledWith("fetch_claude_usage", expect.anything());
    await act(async () => button("work").click());
    expect(invoke).toHaveBeenCalledWith("fetch_claude_usage", {
      accountId: "account-work",
    });
    expect(await openDetails()).toContain("Claude sign-in expired");
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("Reconnect");
    await act(async () => button("personal").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("81% used");
    expect(onReconnect).not.toHaveBeenCalled();
  });

  it("keeps footer usage readable without offering account changes", async () => {
    const onSelectAccount = vi.fn();
    act(() =>
      root.render(
        createElement(UsageProviderChip, {
          limits: codexLimits(),
          now,
          usageOnly: true,
          accountId: "default",
          accounts: [
            { id: "default", provider: "codex", label: "personal" },
            { id: "account-work", provider: "codex", label: "work" },
          ],
          onSelectAccount,
          onAddAccount: vi.fn(),
        }),
      ),
    );
    await act(async () => button("Codex usage details").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Weekly limit");
    expect(document.querySelector('[aria-label="Switch Codex account"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Switch to work");
    expect(onSelectAccount).not.toHaveBeenCalled();
  });

  it("keeps the add-account metadata through a failed sign-in and selects the saved account", async () => {
    const onSelectAccount = vi.fn();
    const onAddAccount = vi
      .fn()
      .mockRejectedValueOnce(new Error("Sign-in failed"))
      .mockResolvedValueOnce(undefined);
    act(() =>
      root.render(
        createElement(UsageProviderChip, {
          limits: codexLimits(),
          now,
          accountId: "default",
          accounts: [{ id: "default", provider: "codex", label: "Default account" }],
          onSelectAccount,
          onAddAccount,
        }),
      ),
    );
    await act(async () => button("Codex usage details").click());
    await act(async () => button("Switch Codex account").click());
    await act(async () => button("Add account").click());
    const form = document.querySelector<HTMLFormElement>("[data-modal-placement] form")!;
    const input = form.querySelector<HTMLInputElement>('input[type="text"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "Office",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
      form.querySelector<HTMLInputElement>('input[value="work"]')!.click();
    });
    await act(async () =>
      form.querySelector<HTMLButtonElement>('button[aria-label^="Color for Office:"]')!.click(),
    );
    await act(async () => button("Blue").click());
    const submit = () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await act(async () => {
      submit();
    });
    expect(onAddAccount).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "codex", label: "Office", kind: "work", color: "blue" }),
      expect.any(AbortSignal),
    );
    expect(onSelectAccount).not.toHaveBeenCalled();
    expect(form.textContent).toContain("Could not save this account.");
    const language = getLanguagePreference();
    try {
      await act(async () => setLanguagePreference("tr"));
      expect(form.textContent).toContain("Bu hesap kaydedilemedi.");
      expect(input.value).toBe("Office");
    } finally {
      await act(async () => setLanguagePreference(language));
    }
    const account = onAddAccount.mock.calls[0][0];
    await act(async () => {
      submit();
    });
    expect(onAddAccount.mock.calls[1][0]).toEqual(account);
    expect(onSelectAccount).toHaveBeenCalledWith(account.id);
    expect(document.querySelector("[data-modal-placement]")).toBeNull();
  });

  it("updates the chip, tooltip and open cards when the usage preference changes", async () => {
    act(() => {
      saveShowRemainingUsage(false);
      root.render(createElement(UsageProviderChip, { limits: codexLimits(), now }));
    });
    const trigger = button("Codex usage details");
    const weekly = trigger.querySelector('[role="meter"][aria-label="wk"]');
    expect(weekly?.textContent).toBe("81%");
    expect(weekly?.getAttribute("data-tone")).toBe("warning");
    expect(
      trigger.querySelector('[role="meter"][aria-label="5h"]')?.getAttribute("data-tone"),
    ).toBe("accent");
    expect(trigger.textContent).not.toContain("wk ·");
    expect(await tooltipText(trigger)).toContain("81% used");
    await act(async () => trigger.click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("81% used");
    act(() => saveShowRemainingUsage(true));
    expect(weekly?.textContent).toBe("19%");
    expect(await tooltipText(trigger)).toContain("19% remaining");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("19% remaining");
  });

  it("offers the provider-owned login flow for an expired Claude session", async () => {
    const limits: ProviderRateLimits = {
      provider: "claude",
      session: null,
      weekly: null,
      monthly: null,
      resetCredits: null,
      updatedAt: now,
      error: "Claude sign-in expired",
      status: "error",
      reason: "signedOut",
    };
    const onReconnect = vi.fn(async () => undefined);
    act(() =>
      root.render(
        createElement(UsageProviderChip, {
          limits,
          now,
          onReconnect,
          accountId: "default",
          accounts: [
            { id: "default", provider: "claude", label: "Default account", isDefault: true },
          ],
          onSelectAccount: vi.fn(),
          onAddAccount: vi.fn(),
        }),
      ),
    );

    await act(async () => button("Claude Code usage details").click());
    expect(document.querySelector(".size-9")).not.toBeNull();
    const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
    const signInClasses = dialog().className;
    await act(async () => button("Switch account from Default account").click());
    expect(dialog().textContent).toContain("Claude Code accounts");
    expect(dialog().className).toBe(signInClasses);
    await act(async () => button("Back to usage").click());
    await act(async () => button("Reconnect").click());

    expect(onReconnect).toHaveBeenCalledOnce();
    expect(document.body.textContent).toContain("Signed in to Claude Code");
  });

  it("does not describe account-specific usage restrictions as login failures", () => {
    const limits: ProviderRateLimits = {
      provider: "claude",
      session: null,
      weekly: null,
      monthly: null,
      resetCredits: null,
      updatedAt: now,
      error: "Claude usage is unavailable for this account",
      status: "error",
    };
    expect(providerAccountSignedOut(limits)).toBe(false);
  });

  it("opens a column of detailed quota meters", async () => {
    act(() => root.render(createElement(UsageProviderChip, { limits: codexLimits(), now })));

    const trigger = button("Codex usage details");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(
      [...trigger.querySelectorAll('[role="meter"]')].map((bar) =>
        bar.getAttribute("aria-valuenow"),
      ),
    ).toEqual(["58", "19"]);
    await act(async () => trigger.click());

    const dialog = document.querySelector('[role="dialog"]');
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(dialog?.textContent).toContain("5-hour limit");
    expect(dialog?.textContent).toContain("Weekly limit");
    expect(dialog?.textContent).toContain("58% remaining");
    expect(dialog?.textContent).toContain("19% remaining");
    expect(dialog?.querySelectorAll('[role="meter"]')).toHaveLength(2);
    const sessionBar = dialog?.querySelector('[role="meter"][aria-label="5-hour limit remaining"]');
    const weeklyBar = dialog?.querySelector('[role="meter"][aria-label="Weekly limit remaining"]');
    expect(sessionBar?.getAttribute("aria-valuenow")).toBe("58");
    expect(sessionBar?.getAttribute("aria-valuenow")).toBe("58");
    expect(weeklyBar?.getAttribute("aria-valuenow")).toBe("19");
    expect(weeklyBar?.getAttribute("aria-valuenow")).toBe("19");
  });

  it("fills bars with used capacity when remaining usage is turned off", async () => {
    saveShowRemainingUsage(false);
    act(() => root.render(createElement(UsageProviderChip, { limits: codexLimits(), now })));

    const trigger = button("Codex usage details");
    expect(
      [...trigger.querySelectorAll('[role="meter"]')].map((bar) =>
        bar.getAttribute("aria-valuenow"),
      ),
    ).toEqual(["42", "81"]);
    await act(async () => trigger.click());

    const weeklyBar = document.querySelector(
      '[role="dialog"] [role="meter"][aria-label="Weekly limit used"]',
    );
    expect(weeklyBar?.getAttribute("aria-valuenow")).toBe("81");
    expect(weeklyBar?.getAttribute("aria-valuenow")).toBe("81");
  });

  it("shows a full bar before usage and an empty bar when exhausted", async () => {
    const limits = codexLimits();
    limits.session!.usedPercent = 0;
    limits.weekly!.usedPercent = 100;
    act(() => root.render(createElement(UsageProviderChip, { limits, now })));

    expect(
      [...button("Codex usage details").querySelectorAll('[role="meter"]')].map((bar) =>
        bar.getAttribute("aria-valuenow"),
      ),
    ).toEqual(["100", "0"]);
    await act(async () => button("Codex usage details").click());

    const dialog = document.querySelector('[role="dialog"]');
    const sessionBar = dialog?.querySelector('[role="meter"][aria-label="5-hour limit remaining"]');
    const weeklyBar = dialog?.querySelector('[role="meter"][aria-label="Weekly limit remaining"]');
    expect(sessionBar?.getAttribute("aria-valuenow")).toBe("100");
    expect(sessionBar?.getAttribute("aria-valuenow")).toBe("100");
    expect(weeklyBar?.getAttribute("aria-valuenow")).toBe("0");
    expect(weeklyBar?.getAttribute("aria-valuenow")).toBe("0");
  });

  it("switches between named accounts from the usage popover", async () => {
    const onSelectAccount = vi.fn();
    act(() =>
      root.render(
        createElement(UsageProviderChip, {
          limits: codexLimits(),
          now,
          accountId: "default",
          accounts: [
            {
              id: "default",
              provider: "codex",
              label: "Default account",
              isDefault: true,
            },
            { id: "account-work", provider: "codex", label: "Work" },
          ],
          onSelectAccount,
          onAddAccount: vi.fn(),
        }),
      ),
    );

    await act(async () => button("Codex usage details").click());
    await act(async () => button("Switch Codex account").click());
    expect(document.body.textContent).toContain("Codex accounts");
    expect(document.body.textContent).toContain("Default account");
    const accountRow = button("Default account").parentElement!;
    const accountBar = accountRow.querySelector('[role="meter"][aria-label="5h limit remaining"]');
    expect(accountRow.textContent).toContain("58% left");
    expect(accountBar?.getAttribute("aria-valuenow")).toBe("58");
    expect(accountBar?.getAttribute("aria-valuemax")).toBe("100");
    await act(async () => button("Work").click());

    expect(onSelectAccount).toHaveBeenCalledWith("account-work");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("keeps the usage popover width when switching to the accounts view", async () => {
    act(() =>
      root.render(
        createElement(UsageProviderChip, {
          limits: codexLimits(),
          now,
          accountId: "default",
          accounts: [
            {
              id: "default",
              provider: "codex",
              label: "Default account",
              isDefault: true,
            },
            { id: "account-work", provider: "codex", label: "Work" },
          ],
          onSelectAccount: vi.fn(),
          onAddAccount: vi.fn(),
        }),
      ),
    );

    await act(async () => button("Codex usage details").click());
    // The Popover pins its width on the frame around the dialog surface.
    const frameWidth = () =>
      document.querySelector<HTMLElement>('[role="dialog"]')!.parentElement!.style.width;
    expect(frameWidth()).toBe("340px");
    await act(async () => button("Switch Codex account").click());
    expect(document.body.textContent).toContain("Codex accounts");
    expect(frameWidth()).toBe("340px");
  });

  it("reveals emails independently of account switching and hides them on reopening", async () => {
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "provider_account_identity" ? { email: "user@example.com", plan: "Pro" } : null,
    );
    const onSelectAccount = vi.fn();
    await act(async () =>
      root.render(
        createElement(UsageProviderChip, {
          limits: codexLimits(),
          now,
          accountId: "default",
          accounts: [
            {
              id: "default",
              provider: "codex",
              label: "Main",
              isDefault: true,
            },
          ],
          onSelectAccount,
          onAddAccount: vi.fn(),
        }),
      ),
    );
    await act(async () => button("Codex usage details").click());

    const email = button("Reveal email");
    expect(email.querySelector("span[aria-hidden=true]")?.className).toContain("blur-[5px]");
    expect(email.querySelector("span[aria-hidden=true]")?.getAttribute("aria-hidden")).toBe("true");
    expect(document.body.textContent).toContain("Pro");
    await act(async () => email.click());
    expect(button("Hide email").querySelector("span")?.className).not.toContain("blur");
    expect(document.body.textContent).toContain("Codex usage");
    expect(document.body.textContent).not.toContain("Codex accounts");
    expect(onSelectAccount).not.toHaveBeenCalled();
    await act(async () => button("Hide email").click());
    expect(button("Reveal email").getAttribute("aria-pressed")).toBe("false");

    await act(async () => button("Reveal email").click());
    await act(async () => button("Codex usage details").click());
    await act(async () => button("Codex usage details").click());
    expect(button("Reveal email").getAttribute("aria-pressed")).toBe("false");

    await act(async () => button("Switch Codex account").click());
    expect(button("Reveal email").querySelector("span[aria-hidden=true]")?.className).toContain(
      "blur-[5px]",
    );
    expect(document.querySelector("button button")).toBeNull();
    expect(
      [...document.querySelectorAll("[title], [aria-label]")].some((element) =>
        [element.getAttribute("title"), element.getAttribute("aria-label")].some((label) =>
          label?.includes("user@example.com"),
        ),
      ),
    ).toBe(false);
    await act(async () => button("Reveal email").click());
    expect(onSelectAccount).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Codex accounts");
    await act(async () => button("Main").click());
    expect(onSelectAccount).toHaveBeenCalledWith("default");
  });

  it("keeps account switching available when the pinned account was removed", async () => {
    act(() =>
      root.render(
        createElement(UsageProviderChip, {
          limits: codexLimits(),
          now,
          accountId: "account-missing",
          accounts: [
            {
              id: "default",
              provider: "codex",
              label: "Default account",
              isDefault: true,
            },
            { id: "account-work", provider: "codex", label: "Work" },
          ],
          onSelectAccount: vi.fn(),
          onAddAccount: vi.fn(),
        }),
      ),
    );

    const trigger = button("Codex usage details");
    expect(trigger.textContent).not.toContain("Default account");
    await act(async () => trigger.click());
    expect(document.body.textContent).toContain("Removed account");
    await act(async () => button("Switch Codex account").click());
    expect(document.body.textContent).toContain("Default account");
    expect(document.body.textContent).toContain("Work");
  });

  it("shows and deliberately consumes a banked reset", async () => {
    const onConsumeReset = vi.fn(async () => "reset" as const);
    act(() =>
      root.render(
        createElement(UsageProviderChip, {
          limits: codexLimits(),
          now,
          onConsumeReset,
        }),
      ),
    );

    await act(async () => button("Codex usage details").click());
    // The available count appears once, as the section badge.
    expect(document.querySelector('[aria-label="2 available"]')?.textContent).toBe("2");
    expect(document.body.textContent).not.toContain("resets available");
    // Provider descriptions are not part of the normal view.
    expect(document.body.textContent).not.toContain("One Codex rate-limit reset");
    expect(document.body.textContent).not.toContain("A second Codex rate-limit reset");
    expect(document.body.textContent).toContain("Referral reward");
    expect(document.body.textContent).toContain("Backup reset");
    expect(document.body.textContent).toContain("Expires in 12d");

    const list = document.querySelector('[aria-label="Available banked resets"]');
    expect(list?.classList.contains("overflow-y-auto")).toBe(true);
    const useButtons = [...document.querySelectorAll<HTMLButtonElement>("button")].filter(
      (item) => item.textContent === "Use reset",
    );
    expect(useButtons).toHaveLength(2);
    expect(useButtons[0]?.getAttribute("data-button-variant")).toBe("secondary");
    act(() => useButtons[1]?.click());
    expect(document.body.textContent).toContain("Spend this reset now?");
    await act(async () => button("Confirm").click());

    expect(onConsumeReset).toHaveBeenCalledWith("reset-2");
    expect(document.body.textContent).toContain("Codex usage was reset.");
  });

  it("names Claude resets by kind and spends one from its own Use reset action", async () => {
    const limits = codexLimits();
    limits.provider = "claude";
    limits.resetCredits!.credits = [
      {
        ...limits.resetCredits!.credits![0]!,
        id: "full-reset-2611:0",
        kind: "full",
        title: "One full limit reset (November 2026)",
      },
      {
        ...limits.resetCredits!.credits![1]!,
        id: "fable-launch:0",
        kind: "fable",
        title: "New model launch: one Fable reset for Max, Team and Enterprise",
      },
    ];
    const onConsumeReset = vi.fn(async () => "reset" as const);
    act(() => root.render(createElement(UsageProviderChip, { limits, now, onConsumeReset })));

    await act(async () => button("Claude Code usage details").click());
    const items = [...document.querySelectorAll('[aria-label="Available banked resets"] article')];
    expect(document.querySelector("[data-quota-reset-icon]")).not.toBeNull();
    expect(items[0]?.querySelector("h4")?.textContent).toBe("Full limit reset");
    expect(items.map((item) => item.textContent)).toEqual([
      "Full limit resetExpires in 12dUse reset",
      "Fable limit resetExpires in 18dUse reset",
    ]);
    expect(document.body.textContent).not.toContain("New model launch");
    act(() => items[1]?.querySelector("button")?.click());
    await act(async () => button("Confirm").click());
    expect(onConsumeReset).toHaveBeenCalledWith("fable-launch:0");
    expect(document.body.textContent).toContain("Claude usage was reset.");
  });

  it("keeps each credit's own expiry beside its Use reset action and hides a repeated title", async () => {
    const limits = codexLimits();
    limits.resetCredits!.credits = limits.resetCredits!.credits!.map((credit) => ({
      ...credit,
      title: "Full reset",
    }));
    act(() =>
      root.render(
        createElement(UsageProviderChip, {
          limits,
          now,
          onConsumeReset: vi.fn(),
        }),
      ),
    );

    await act(async () => button("Codex usage details").click());
    expect(document.body.textContent).not.toContain("Full reset");
    const items = [...document.querySelectorAll('[aria-label="Available banked resets"] article')];
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toMatch(/Expires in 12dUse reset/);
    expect(items[1]?.textContent).toMatch(/Expires in 18dUse reset/);
  });

  it("labels a passed expiry as expired and lets a failed attempt be retried after confirmation", async () => {
    const limits = codexLimits();
    limits.resetCredits!.credits![0] = {
      ...limits.resetCredits!.credits![0]!,
      expiresAt: now - 1000,
    };
    const onConsumeReset = vi
      .fn<(id?: string) => Promise<"reset">>()
      .mockRejectedValueOnce(new Error("Host offline"))
      .mockResolvedValueOnce("reset");
    act(() => root.render(createElement(UsageProviderChip, { limits, now, onConsumeReset })));

    await act(async () => button("Codex usage details").click());
    expect(document.body.textContent).toContain("Expired");
    const useButtons = () =>
      [...document.querySelectorAll<HTMLButtonElement>("button")].filter(
        (item) => item.textContent === "Use reset" || item.textContent === "Try again",
      );
    act(() => useButtons()[0]?.click());
    expect(onConsumeReset).not.toHaveBeenCalled();
    await act(async () => button("Confirm").click());
    expect(await openDetails()).toContain("Host offline");
    expect(onConsumeReset).toHaveBeenCalledTimes(1);
    act(() =>
      useButtons()
        .find((item) => item.textContent === "Try again")
        ?.click(),
    );
    expect(onConsumeReset).toHaveBeenCalledTimes(1);
    await act(async () => button("Confirm").click());
    expect(onConsumeReset).toHaveBeenCalledTimes(2);
  });

  it("uses the banked reset icon in the Codex panel", async () => {
    act(() =>
      root.render(
        createElement(UsageProviderChip, {
          limits: codexLimits(),
          now,
        }),
      ),
    );

    await act(async () => button("Codex usage details").click());
    const icon = document.querySelector("[data-quota-reset-icon]");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
  });

  it.each(["codex", "claude", "grok", "opencode", "antigravity"] as const)(
    "does not invent a zero balance or spend action for %s without credits",
    async (provider) => {
      const limits = { ...codexLimits(), provider, resetCredits: null };
      act(() => root.render(createElement(UsageProviderChip, { limits, now })));
      await act(async () => button(`${HARNESS_TITLE[provider]} usage details`).click());
      expect(document.body.textContent).not.toContain("0 available");
      expect(document.body.textContent).not.toContain("Use reset");
      expect(document.body.textContent).toContain("Resets in");
    },
  );

  it("shows an explicit Codex zero without a spend action", async () => {
    const limits = codexLimits();
    limits.resetCredits = { availableCount: 0, credits: [] };
    act(() => root.render(createElement(UsageProviderChip, { limits, now })));

    await act(async () => button("Codex usage details").click());
    expect(document.body.textContent).toContain("0 available");
    expect(document.querySelector("[data-quota-reset-icon]")).toBeNull();
    expect(document.querySelector('[aria-label="Available banked resets"]')).toBeNull();
  });

  it("keeps aggregate-only resets visible as claimable rows", async () => {
    const limits = codexLimits();
    limits.resetCredits = {
      availableCount: 2,
      credits: limits.resetCredits?.credits?.slice(0, 1) ?? null,
    };
    const onConsumeReset = vi.fn(async () => "reset" as const);
    act(() =>
      root.render(
        createElement(UsageProviderChip, {
          limits,
          now,
          onConsumeReset,
        }),
      ),
    );

    await act(async () => button("Codex usage details").click());
    expect(document.body.textContent).toContain("Referral reward");
    // An unlisted reset has no title or date to invent.
    expect(document.body.textContent).toContain("Expiry not provided");
    const useButtons = [...document.querySelectorAll<HTMLButtonElement>("button")].filter(
      (item) => item.textContent === "Use reset",
    );
    expect(useButtons).toHaveLength(2);
  });
});
