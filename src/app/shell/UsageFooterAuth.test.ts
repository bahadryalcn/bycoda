// @vitest-environment happy-dom
import { withQueryClient } from "../../../tests/browser/support/queryTest";
// Keep this as .ts because the project test glob intentionally excludes .test.tsx.
import { focusManager } from "@tanstack/react-query";
import { act, createElement, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  loginHarness: vi.fn<(_harness: string) => Promise<void>>(),
}));
const rateLimitsFetch = vi.hoisted(() => ({
  consumeCodexRateLimitResetCredit: vi.fn(),
  fetchClaudeRateLimits: vi.fn(),
  fetchCodexRateLimits: vi.fn(),
}));

vi.mock("../../integrations/harness/core/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../integrations/harness/core/auth")>()),
  loginHarness: auth.loginHarness,
}));
vi.mock("../../features/providers/model/rateLimitsFetch", () => rateLimitsFetch);
vi.mock("../../features/providers/model/grokRateLimitsFetch", () => ({
  fetchGrokRateLimits: vi.fn(),
}));

import type {
  ProviderRateLimits,
  RateLimitProvider,
} from "../../features/providers/model/rateLimits";
import {
  clearCachedRateLimits,
  getCachedRateLimits,
  setCachedRateLimits,
} from "../../features/providers/model/rateLimitsCache";
import { UsageFooter as QueryComponent } from "./UsageFooter";
import {
  defaultProviderAccountId,
  removeProviderAccount,
  renameProviderAccount,
  saveProviderAccount,
} from "../../features/providers/model/providerAccounts";
import { setLanguagePreference } from "../../shared/i18n";

let container: HTMLDivElement;
let root: Root;

it("shows Grok plan headroom in the footer without profile selection", async () => {
  const limits = {
    ...connectedLimits("grok"),
    session: null,
    weekly: { usedPercent: 19, windowMinutes: 10080, resetsAt: null },
  };
  setCachedRateLimits("grok", "default", limits);
  await act(async () => root.render(createElement(UsageFooter, { providers: ["grok"] })));
  expect(button("Grok Build usage details").textContent).toContain("81%");
  await act(async () => button("Grok Build usage details").click());
  expect(document.body.textContent).toContain("19%");
  expect(document.body.textContent).not.toContain("Add account");
});

it("keeps quota refresh inside provider details, separate from workspace refresh", async () => {
  rateLimitsFetch.fetchClaudeRateLimits.mockResolvedValue(connectedLimits("claude"));
  rateLimitsFetch.fetchCodexRateLimits.mockResolvedValue(connectedLimits("codex"));
  await act(async () =>
    root.render(createElement(UsageFooter, { providers: ["claude", "codex"] })),
  );
  expect(container.querySelector('[aria-label="Refresh usage"]')).toBeNull();
  await act(async () => button("Claude Code usage details").click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.querySelector('[aria-label="Refresh usage"]')).not.toBeNull();
  const calls = rateLimitsFetch.fetchClaudeRateLimits.mock.calls.length;
  const codexCalls = rateLimitsFetch.fetchCodexRateLimits.mock.calls.length;
  rateLimitsFetch.fetchClaudeRateLimits.mockResolvedValueOnce({
    ...connectedLimits("claude"),
    status: "error",
    error: "offline",
  });
  await act(async () => button("Refresh usage").click());
  expect(button("Try again").disabled).toBe(false);
  expect(rateLimitsFetch.fetchClaudeRateLimits).toHaveBeenCalledTimes(calls + 1);
  expect(rateLimitsFetch.fetchCodexRateLimits).toHaveBeenCalledTimes(codexCalls);
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  auth.loginHarness.mockReset();
  rateLimitsFetch.consumeCodexRateLimitResetCredit.mockReset();
  rateLimitsFetch.fetchClaudeRateLimits.mockReset();
  rateLimitsFetch.fetchCodexRateLimits.mockReset();
  clearCachedRateLimits();
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function button(label: string): HTMLButtonElement {
  const result = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === label,
  );
  expect(result, label).toBeDefined();
  return result!;
}

function signedOutLimits(provider: RateLimitProvider): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    monthly: null,
    resetCredits: null,
    updatedAt: Date.now(),
    error: `${provider} is not signed in`,
    status: "error",
    reason: "signedOut",
  };
}

function connectedLimits(provider: RateLimitProvider): ProviderRateLimits {
  return {
    ...signedOutLimits(provider),
    error: null,
    status: "ok",
    reason: undefined,
  };
}

describe("UsageFooter provider authentication", () => {
  it("refreshes the default Codex usage when the conversation's account was removed", async () => {
    rateLimitsFetch.fetchCodexRateLimits.mockResolvedValue({
      ...connectedLimits("codex"),
      weekly: { usedPercent: 8, resetsAt: null, windowMinutes: 10080 },
    });
    const session = { harness: "codex" as const, providerAccountId: "removed-codex-account" };
    const onSelectAccount = vi.fn();
    await act(async () =>
      root.render(createElement(UsageFooter, { providers: ["codex"], session, onSelectAccount })),
    );
    await act(async () => button("Codex usage details").click());
    await act(async () => button("Refresh usage").click());
    expect(rateLimitsFetch.fetchCodexRateLimits.mock.calls).toEqual([["default"], ["default"]]);
    expect(onSelectAccount).not.toHaveBeenCalled();
  });

  it("keeps Antigravity usage visible on the local default account when a session pins a removed or remote account", async () => {
    setCachedRateLimits("claude", "default", {
      ...connectedLimits("claude"),
      weekly: { usedPercent: 77, resetsAt: null, windowMinutes: 10080 },
    });
    setCachedRateLimits("codex", "default", {
      ...connectedLimits("codex"),
      weekly: { usedPercent: 73, resetsAt: null, windowMinutes: 10080 },
    });
    setCachedRateLimits("antigravity", "default", {
      ...connectedLimits("antigravity"),
      weekly: { usedPercent: 14, resetsAt: null, windowMinutes: 10080 },
    });
    const session = {
      harness: "antigravity" as const,
      providerAccountId: "account-remote-only",
    };
    await act(async () =>
      root.render(
        createElement(UsageFooter, {
          embedded: true,
          providers: ["claude", "codex", "antigravity"],
          session,
        }),
      ),
    );
    await act(async () => button("Claude Code usage details").click());
    const dialog = document.querySelector('[role="dialog"]')!;
    const tabs = Array.from(dialog.querySelectorAll("button[aria-pressed]"));
    expect(tabs).toHaveLength(3);
    expect(tabs[2]?.textContent).toContain("86%");
    await act(async () => (tabs[2] as HTMLButtonElement).click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Antigravity");
  });

  it("persists the displayed account without changing session pins or defaults, refreshes it, and falls back after removal", async () => {
    renameProviderAccount("claude", "default", "personal");
    saveProviderAccount({ provider: "claude", id: "account-work", label: "work" });
    renameProviderAccount("codex", "default", "codex-personal");
    saveProviderAccount({ provider: "codex", id: "account-work", label: "codex-work" });
    rateLimitsFetch.fetchClaudeRateLimits.mockImplementation(async (accountId) => ({
      ...connectedLimits("claude"),
      weekly: {
        usedPercent: accountId === "account-work" ? 13 : 81,
        resetsAt: null,
        windowMinutes: 10080,
      },
    }));
    rateLimitsFetch.fetchCodexRateLimits.mockResolvedValue({
      ...connectedLimits("codex"),
      weekly: { usedPercent: 40, resetsAt: null, windowMinutes: 10080 },
    });
    const onSelectAccount = vi.fn();
    const session = { harness: "claude" as const, providerAccountId: "default" };
    const props = {
      providers: ["claude", "codex"] as RateLimitProvider[],
      session,
      onSelectAccount,
    };
    await act(async () => root.render(createElement(UsageFooter, props)));
    await act(async () => button("Claude Code usage details").click());
    await act(async () => button("work").click());
    expect(button("Claude Code usage details").textContent).toContain("work");
    expect(button("Claude Code usage details").textContent).toContain("87%");
    expect(button("Codex usage details").textContent).toContain("codex-personal");
    expect(button("work").getAttribute("aria-pressed")).toBe("true");
    expect(defaultProviderAccountId("claude")).toBe("default");
    expect(session.providerAccountId).toBe("default");
    expect(onSelectAccount).not.toHaveBeenCalled();
    await act(async () => button("Refresh usage").click());
    expect(rateLimitsFetch.fetchClaudeRateLimits).toHaveBeenLastCalledWith("account-work", false);
    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => root.render(createElement(UsageFooter, props)));
    expect(button("Claude Code usage details").textContent).toContain("work");
    await act(async () => removeProviderAccount("claude", "account-work"));
    expect(button("Claude Code usage details").textContent).not.toContain("work");
    expect(button("Claude Code usage details").textContent).toContain("19%");
    await act(async () => button("Claude Code usage details").click());
    await act(async () => button("Refresh usage").click());
    expect(rateLimitsFetch.fetchClaudeRateLimits).toHaveBeenLastCalledWith("default", false);
  });

  it("keeps the selected account label visible when usage is unavailable", async () => {
    renameProviderAccount("claude", "default", "personal");
    saveProviderAccount({ provider: "claude", id: "account-work", label: "work" });
    rateLimitsFetch.fetchClaudeRateLimits.mockResolvedValue(signedOutLimits("claude"));
    await act(async () => root.render(createElement(UsageFooter, { providers: ["claude"] })));
    await act(async () => button("Claude Code usage details").click());
    await act(async () => button("work").click());
    expect(button("Claude Code usage details").textContent).toContain("work");
    await act(async () => button("Reconnect").click());
    expect(auth.loginHarness).toHaveBeenCalledWith("claude", "account-work", undefined, {
      createProfile: true,
    });
  });

  it("reuses usage on remount and supports manual Refresh", async () => {
    rateLimitsFetch.fetchCodexRateLimits.mockResolvedValue(connectedLimits("codex"));
    await act(async () => root.render(createElement(UsageFooter, { providers: ["codex"] })));
    expect(rateLimitsFetch.fetchCodexRateLimits).toHaveBeenCalledTimes(1);

    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => root.render(createElement(UsageFooter, { providers: ["codex"] })));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(rateLimitsFetch.fetchCodexRateLimits).toHaveBeenCalledTimes(1);

    await act(async () => button("Codex usage details").click());
    await act(async () => button("Refresh usage").click());
    expect(rateLimitsFetch.fetchCodexRateLimits).toHaveBeenCalledTimes(2);
  });

  it("backs off quota reads when inactive and stops on unmount", async () => {
    vi.useFakeTimers();
    rateLimitsFetch.fetchClaudeRateLimits.mockResolvedValue(connectedLimits("claude"));
    rateLimitsFetch.fetchCodexRateLimits.mockResolvedValue(connectedLimits("codex"));
    await act(async () =>
      root.render(createElement(UsageFooter, { providers: ["claude", "codex"] })),
    );

    await act(async () => vi.advanceTimersByTimeAsync(539_999));
    expect(rateLimitsFetch.fetchClaudeRateLimits).toHaveBeenCalledTimes(1);
    expect(rateLimitsFetch.fetchCodexRateLimits).toHaveBeenCalledTimes(1);

    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(rateLimitsFetch.fetchClaudeRateLimits).toHaveBeenCalledTimes(2);
    expect(rateLimitsFetch.fetchCodexRateLimits).toHaveBeenCalledTimes(1);

    await act(async () => vi.advanceTimersByTimeAsync(480_000));
    expect(rateLimitsFetch.fetchClaudeRateLimits).toHaveBeenCalledTimes(3);
    expect(rateLimitsFetch.fetchCodexRateLimits).toHaveBeenCalledTimes(1);

    await act(async () => vi.advanceTimersByTimeAsync(1_440_000));
    expect(rateLimitsFetch.fetchCodexRateLimits).toHaveBeenCalledTimes(2);

    act(() => root.unmount());
    root = createRoot(container);
    const claudeCalls = rateLimitsFetch.fetchClaudeRateLimits.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(rateLimitsFetch.fetchClaudeRateLimits).toHaveBeenCalledTimes(claudeCalls);
    expect(rateLimitsFetch.fetchCodexRateLimits).toHaveBeenCalledTimes(2);
  });

  it("keeps a healthy Grok provider label non-interactive", () => {
    act(() =>
      root.render(
        createElement(UsageFooter, {
          providers: [],
          session: {
            id: "grok-session",
            harness: "grok",
            authRequired: false,
          },
        }),
      ),
    );

    expect(container.textContent).toContain("grok");
    expect(container.textContent).not.toContain("Sign in");
    expect(container.querySelector("button")).toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("opens Grok sign-in from its footer provider popover", async () => {
    let finishLogin: (() => void) | undefined;
    auth.loginHarness.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishLogin = resolve;
        }),
    );
    act(() =>
      root.render(
        createElement(UsageFooter, {
          providers: [],
          session: {
            id: "grok-session",
            harness: "grok",
            authRequired: true,
          },
        }),
      ),
    );

    expect(container.textContent).toContain("grok");
    expect(container.textContent).toContain("Sign in");
    act(() => button("Grok Build sign-in required").click());

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Authentication required");
    expect(dialog?.querySelector(".size-9")).not.toBeNull();

    act(() => button("Sign in to Grok Build").click());
    expect(auth.loginHarness).toHaveBeenCalledWith("grok", undefined);
    expect(dialog?.textContent).toContain("Waiting for browser…");

    await act(async () => finishLogin?.());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).not.toContain("Sign in");
  });

  it("starts a waiting recovery after another provider login fails", async () => {
    let rejectClaude: ((error: Error) => void) | undefined;
    auth.loginHarness.mockImplementation((harness) => {
      if (harness === "claude") {
        return new Promise<void>((_resolve, reject) => {
          rejectClaude = reject;
        });
      }
      return Promise.resolve();
    });
    rateLimitsFetch.fetchClaudeRateLimits.mockResolvedValue(signedOutLimits("claude"));
    rateLimitsFetch.fetchCodexRateLimits
      .mockResolvedValueOnce(signedOutLimits("codex"))
      .mockResolvedValueOnce(connectedLimits("codex"));

    await act(async () => {
      root.render(
        createElement(UsageFooter, {
          providers: ["claude", "codex"],
        }),
      );
    });

    act(() => button("Claude Code usage details").click());
    act(() => button("Reconnect").click());
    await vi.waitFor(() => expect(auth.loginHarness).toHaveBeenCalledWith("claude"));

    act(() => button("Codex usage details").click());
    act(() => button("Reconnect").click());
    expect(auth.loginHarness).not.toHaveBeenCalledWith("codex");

    await act(async () => rejectClaude?.(new Error("Claude login failed")));
    await vi.waitFor(() => expect(auth.loginHarness).toHaveBeenCalledWith("codex"));
  });
});

const UsageFooter = withQueryClient(QueryComponent);

it("pauses usage polls and cache retries while hidden, then force refreshes on focus", async () => {
  vi.useFakeTimers();
  rateLimitsFetch.fetchCodexRateLimits.mockResolvedValue(signedOutLimits("codex"));
  await act(async () => root.render(createElement(UsageFooter, { providers: ["codex"] })));
  await act(async () => focusManager.setFocused(false));
  await act(async () => vi.advanceTimersByTimeAsync(660_000));
  expect(rateLimitsFetch.fetchCodexRateLimits).toHaveBeenCalledTimes(1);
  rateLimitsFetch.fetchCodexRateLimits.mockResolvedValue(connectedLimits("codex"));
  await act(async () => focusManager.setFocused(true));
  expect(rateLimitsFetch.fetchCodexRateLimits).toHaveBeenCalledTimes(2);
});

it("does not commit a usage render for an equal host cache payload", async () => {
  vi.useFakeTimers();
  const value = connectedLimits("codex");
  rateLimitsFetch.fetchCodexRateLimits.mockResolvedValue(value);
  const onRender = vi.fn();
  await act(async () =>
    root.render(
      createElement(
        Profiler,
        { id: "usage", onRender },
        createElement(UsageFooter, { providers: ["codex"] }),
      ),
    ),
  );
  await act(async () => vi.advanceTimersByTimeAsync(10));
  onRender.mockClear();
  await act(async () => {
    setCachedRateLimits("codex", "default", { ...value });
    await vi.advanceTimersByTimeAsync(10);
  });
  expect(onRender).not.toHaveBeenCalled();
});

it("rotates embedded sidebar providers every 25s and opens a tabbed popover with banked resets", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const now = Date.now();
  const claudeLimits: ProviderRateLimits = {
    ...connectedLimits("claude"),
    session: { usedPercent: 40, windowMinutes: 300, resetsAt: now + 3_600_000 },
    weekly: { usedPercent: 60, windowMinutes: 10080, resetsAt: now + 86_400_000 },
    resetCredits: {
      availableCount: 2,
      credits: [
        {
          id: "c1",
          kind: "weekly",
          resetType: "unknown",
          status: "available",
          grantedAt: null,
          expiresAt: now + 2 * 86_400_000,
          title: null,
          description: null,
        },
        {
          id: "c2",
          kind: "session",
          resetType: "unknown",
          status: "available",
          grantedAt: null,
          expiresAt: now + 5 * 86_400_000,
          title: null,
          description: null,
        },
      ],
    },
  };
  const codexLimits: ProviderRateLimits = {
    ...connectedLimits("codex"),
    session: { usedPercent: 25, windowMinutes: 300, resetsAt: now + 7_200_000 },
    weekly: { usedPercent: 85, windowMinutes: 10080, resetsAt: now + 172_800_000 },
    resetCredits: {
      availableCount: 1,
      credits: [
        {
          id: "x1",
          resetType: "codexRateLimits",
          title: "Bonus reset",
          status: "available",
          grantedAt: null,
          expiresAt: now + 3 * 86_400_000,
          description: null,
        },
      ],
    },
  };
  setCachedRateLimits("claude", "default", claudeLimits);
  setCachedRateLimits("codex", "default", codexLimits);
  setCachedRateLimits("grok", "default", {
    ...connectedLimits("grok"),
    session: null,
    weekly: { usedPercent: 15, windowMinutes: 10080, resetsAt: null },
  });

  await act(async () =>
    root.render(
      createElement(UsageFooter, {
        embedded: true,
        providers: ["claude", "codex", "grok"],
      }),
    ),
  );

  // Initially starts on the fullest provider (Codex 85%) + next (Grok Build).
  const initialButtons = Array.from(container.querySelectorAll("button"));
  expect(initialButtons).toHaveLength(2);
  expect(initialButtons[0]?.getAttribute("aria-label")).toBe("Codex usage details");
  expect(initialButtons[1]?.getAttribute("aria-label")).toBe("Grok Build usage details");

  // After 25s, rotates forward to Grok Build + Claude Code.
  await act(async () => vi.advanceTimersByTimeAsync(25_000));
  const rotatedButtons = Array.from(container.querySelectorAll("button"));
  expect(rotatedButtons[0]?.getAttribute("aria-label")).toBe("Grok Build usage details");
  expect(rotatedButtons[1]?.getAttribute("aria-label")).toBe("Claude Code usage details");

  // Clicking Claude opens the unified Popover with provider tabs and all Claude banked resets.
  await act(async () => rotatedButtons[1]?.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog).not.toBeNull();
  expect(dialog.textContent).toContain("Claude Code");
  expect(dialog.textContent).toContain("Banked resets");
  expect(dialog.textContent).toContain("Use reset");
  expect(dialog.textContent).toContain("Expires in");
  expect(dialog.querySelectorAll('[role="listitem"]')).toHaveLength(2);

  // While open, 25s rotation stays paused.
  await act(async () => vi.advanceTimersByTimeAsync(50_000));
  expect(container.querySelectorAll("button")[0]?.getAttribute("aria-label")).toBe(
    "Grok Build usage details",
  );

  // Switching to the Codex tab inside the Popover shows Codex's banked reset and expiration.
  const tabs = Array.from(dialog.querySelectorAll("button[aria-pressed]"));
  expect(tabs).toHaveLength(3);
  await act(async () => (tabs[1] as HTMLButtonElement).click());
  const updatedDialog = document.querySelector('[role="dialog"]')!;
  expect(updatedDialog.textContent).toContain("Codex");
  expect(updatedDialog.querySelectorAll('[role="listitem"]')).toHaveLength(1);
});

it("keeps the rail still in background and updates the same trigger after focus returns", async () => {
  vi.useFakeTimers();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  for (const provider of ["claude", "codex"] as const) {
    setCachedRateLimits(provider, "default", {
      ...connectedLimits(provider),
      weekly: { usedPercent: provider === "codex" ? 92 : 30, windowMinutes: 10080, resetsAt: null },
    });
  }
  await act(async () =>
    root.render(
      createElement(UsageFooter, { embedded: true, rail: true, providers: ["claude", "codex"] }),
    ),
  );
  const trigger = button("Codex usage details");
  await act(async () => vi.advanceTimersByTimeAsync(36_000));
  expect(button("Codex usage details")).toBe(trigger);
  focus.mockReturnValue(true);
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  await act(async () => vi.advanceTimersByTimeAsync(12_000));
  expect(button("Claude Code usage details")).toBe(trigger);
  focus.mockReturnValue(false);
  act(() => {
    window.dispatchEvent(new Event("blur"));
  });
  await act(async () => vi.advanceTimersByTimeAsync(12_000));
  expect(button("Claude Code usage details")).toBe(trigger);
  await act(async () => trigger.click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Claude Code");
});

it("opens a tabbed popover from the single collapsed rail button without rotating", async () => {
  vi.useFakeTimers();
  setCachedRateLimits("claude", "default", {
    ...connectedLimits("claude"),
    weekly: { usedPercent: 30, windowMinutes: 10080, resetsAt: null },
  });
  setCachedRateLimits("codex", "default", {
    ...connectedLimits("codex"),
    weekly: { usedPercent: 92, windowMinutes: 10080, resetsAt: null },
  });

  await act(async () =>
    root.render(
      createElement(UsageFooter, {
        embedded: true,
        single: true,
        providers: ["claude", "codex"],
      }),
    ),
  );

  // Collapsed rail renders one static icon button for the fullest provider (Codex).
  expect(container.querySelectorAll("button")).toHaveLength(1);
  expect(container.querySelector("button")?.getAttribute("aria-label")).toBe("Codex usage details");
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(container.querySelector("button")?.getAttribute("aria-label")).toBe("Codex usage details");

  // Clicking opens the tabbed Popover with both providers reachable.
  await act(async () => container.querySelector("button")?.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog).not.toBeNull();
  expect(dialog.querySelectorAll("button[aria-pressed]")).toHaveLength(2);
});

it("localizes the removed-Claude fallback reason", async () => {
  await act(async () => {
    await setLanguagePreference("de");
  });
  try {
    const session = { harness: "claude" as const, providerAccountId: "removed-claude-account" };
    await act(async () =>
      root.render(createElement(UsageFooter, { providers: ["claude"], session })),
    );
    await act(async () => container.querySelector("button")!.click());
    const removedDialog = document.querySelector('[role="dialog"]')!;
    const removedDetails = [...removedDialog.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) =>
        item.getAttribute("aria-haspopup") === "dialog" || item.textContent?.includes("Details"),
    );
    if (removedDetails) await act(async () => removedDetails.click());
    expect(document.body.textContent).not.toContain("This conversation uses a removed account");
    expect(document.body.textContent).toContain("entferntes Konto");
  } finally {
    await act(async () => {
      await setLanguagePreference("en");
    });
  }
});

it("localizes non-Error reset failures and keeps refresh blocked across tabs while pending", async () => {
  await act(async () => {
    await setLanguagePreference("de");
  });
  try {
    let rejectReset!: (reason: unknown) => void;
    rateLimitsFetch.consumeCodexRateLimitResetCredit.mockImplementationOnce(
      () =>
        new Promise<never>((_resolve, reject) => {
          rejectReset = reject;
        }),
    );
    const now = Date.now();
    setCachedRateLimits("codex", "default", {
      ...connectedLimits("codex"),
      weekly: { usedPercent: 80, windowMinutes: 10080, resetsAt: now + 3_600_000 },
      resetCredits: {
        availableCount: 1,
        credits: [
          {
            id: "r1",
            resetType: "codexRateLimits",
            title: "Bonus reset",
            status: "available",
            grantedAt: null,
            expiresAt: now + 86_400_000,
            description: null,
          },
        ],
      },
    });
    setCachedRateLimits("claude", "default", {
      ...connectedLimits("claude"),
      weekly: { usedPercent: 20, windowMinutes: 10080, resetsAt: now + 3_600_000 },
    });
    await act(async () =>
      root.render(createElement(UsageFooter, { embedded: true, providers: ["codex", "claude"] })),
    );
    const embeddedButtons = Array.from(container.querySelectorAll("button"));
    await act(async () => embeddedButtons[0]!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    const useResetBtn = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Reset verwenden"),
    )!;
    expect(useResetBtn).toBeDefined();
    await act(async () => useResetBtn.click());
    const confirmBtn = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.includes("Jetzt verwenden") || b.textContent?.trim() === "Bestätigen",
    );
    if (confirmBtn) await act(async () => confirmBtn.click());

    // Switch to the other tab (Claude) while Codex reset is still pending: Refresh stays blocked.
    const otherTab = () =>
      Array.from(
        document
          .querySelector('[role="dialog"]')!
          .querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
      ).find((b) => b.getAttribute("aria-pressed") === "false")!;
    await act(async () => otherTab().click());
    const refreshBtn = document
      .querySelector('[role="dialog"]')!
      .querySelector<HTMLButtonElement>('button[aria-label="Nutzung aktualisieren"]')!;
    expect(refreshBtn).toBeDefined();
    expect(refreshBtn.disabled || refreshBtn.getAttribute("aria-disabled") === "true").toBe(true);
    await act(async () => refreshBtn.click());
    expect(rateLimitsFetch.fetchClaudeRateLimits).not.toHaveBeenCalled();

    // Reject reset with a non-Error value: cached error is localized and refresh unblocks.
    await act(async () => rejectReset("non-error-reset-failure"));
    expect(getCachedRateLimits("codex", "default")?.error).toBe(
      "Diese Zurücksetzung konnte nicht verwendet werden",
    );
    expect(refreshBtn.disabled || refreshBtn.getAttribute("aria-disabled") === "true").toBe(false);

    // Triggering a non-Error reset failure while staying on Codex shows the localized chip fallback.
    rateLimitsFetch.consumeCodexRateLimitResetCredit.mockRejectedValueOnce({});
    await act(async () => otherTab().click());
    const codexDialog = document.querySelector('[role="dialog"]')!;
    const useResetAgain = [...codexDialog.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Reset verwenden"),
    )!;
    await act(async () => useResetAgain.click());
    const confirmAgain = [...codexDialog.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.includes("Jetzt verwenden") || b.textContent?.trim() === "Bestätigen",
    );
    if (confirmAgain) await act(async () => confirmAgain.click());
    const detailsBtn = [...codexDialog.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.getAttribute("aria-haspopup") === "dialog" || b.textContent?.includes("Details"),
    );
    if (detailsBtn) await act(async () => detailsBtn.click());
    expect(document.body.textContent).not.toContain("Could not use this reset");
    expect(document.body.textContent).toContain(
      "Diese Zurücksetzung konnte nicht verwendet werden",
    );
  } finally {
    await act(async () => {
      await setLanguagePreference("en");
    });
  }
});

it("localizes a signedOut reconnect fallback when no error detail is returned", async () => {
  await act(async () => {
    await setLanguagePreference("de");
  });
  try {
    auth.loginHarness.mockResolvedValueOnce(undefined);
    rateLimitsFetch.fetchCodexRateLimits
      .mockResolvedValueOnce({ ...signedOutLimits("codex"), error: "" })
      .mockResolvedValueOnce({ ...signedOutLimits("codex"), error: "" });
    await act(async () => root.render(createElement(UsageFooter, { providers: ["codex"] })));
    await act(async () => container.querySelector("button")!.click());
    const reconnectDialog = document.querySelector('[role="dialog"]')!;
    const reconnectBtn = [...reconnectDialog.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.includes("Erneut verbinden"),
    )!;
    expect(reconnectBtn).toBeDefined();
    await act(async () => reconnectBtn.click());
    const reconnectDetails = [
      ...reconnectDialog.querySelectorAll<HTMLButtonElement>("button"),
    ].find(
      (b) => b.getAttribute("aria-haspopup") === "dialog" || b.textContent?.includes("Details"),
    );
    if (reconnectDetails) await act(async () => reconnectDetails.click());
    expect(document.body.textContent).not.toContain("Codex sign-in could not be verified");
    expect(document.body.textContent).toContain(
      "Die Anmeldung bei Codex konnte nicht überprüft werden.",
    );
  } finally {
    await act(async () => {
      await setLanguagePreference("en");
    });
  }
});
