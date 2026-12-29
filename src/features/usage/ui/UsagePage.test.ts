// @vitest-environment happy-dom
import { Activity, act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
const { limits, filters, profiles, loadRateLimits, loadPolledRateLimits, runProviderOperation } =
  vi.hoisted(() => ({
    profiles: {
      empty: false,
      antigravity: false,
      antigravityAccounts: null as
        | { id: string; provider: string; label: string; color?: string }[]
        | null,
      limitsVisible: true,
      extra: false,
    },
    loadRateLimits: vi.fn(),
    loadPolledRateLimits: vi.fn(),
    runProviderOperation: vi.fn<
      (op: { name: string; accountId?: string }) => Promise<{ email?: string | null } | null>
    >(async () => null),
    filters: {
      provider: [] as string[],
      account: [] as string[],
      accountKind: [],
      actorKind: [],
      project: [],
      model: [],
      group: [],
      machine: [],
    },
    limits: {
      status: "ready",
      error: null as string | null,
      reason: undefined as string | undefined,
      session: { usedPercent: 42, windowMinutes: 300, resetsAt: null as number | null },
      weekly: null,
      monthly: null,
    },
  }));
vi.mock("../../providers/model/providerAccounts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../providers/model/providerAccounts")>()),
  providerAccounts: (provider: string) =>
    provider === "antigravity" && profiles.antigravityAccounts
      ? profiles.antigravityAccounts
      : profiles.empty
        ? []
        : [{ id: "default", provider, label: "Default account", color: "pink" }],
  subscribeProviderAccounts: () => () => {},
}));
vi.mock("../../../integrations/harness/core/hostOperation", () => ({
  runProviderOperation,
}));
vi.mock("../../providers/model/rateLimitsCache", () => ({
  useCachedRateLimits: (provider: string) =>
    provider === "antigravity" ? { ...limits, session: null, weekly: limits.session } : limits,
  loadRateLimits,
  loadPolledRateLimits,
}));
vi.mock("../../../integrations/harness/core/availabilityState", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../integrations/harness/core/availabilityState")
  >()),
  isHarnessAvailable: (provider: string) =>
    provider === "antigravity"
      ? profiles.antigravity
      : profiles.extra && ["pi", "opencode"].includes(provider),
}));
vi.mock("./UsageOverview", () => ({
  UsageOverview: ({
    activeTime,
    limits,
    onRefresh,
  }: {
    activeTime?: import("react").ReactNode;
    limits: (filters: import("../model/usageAnalytics").UsageFilters) => import("react").ReactNode;
    onRefresh: () => void;
  }) =>
    createElement(
      "div",
      null,
      activeTime,
      createElement("button", { onClick: onRefresh, "data-refresh": true }, "Refresh"),
      createElement(Activity, {
        mode: profiles.limitsVisible ? "visible" : "hidden",
        children: limits(filters),
      }),
    ),
}));
vi.mock("./GrokLimits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./GrokLimits")>()),
  GrokLimits: () => createElement("div", null, "Grok quota"),
}));
vi.mock("./UsageActiveTime", () => ({
  UsageActiveTime: () => createElement("div", null, "Active time card"),
}));
import { UsagePage } from "./UsagePage";
import { RevealedSetting } from "../../../shared/ui/settings";
import { invalidateProviderAccountIdentities } from "../../providers/model/providerAccountIdentity";
import { loadMaskEmails, saveMaskEmails } from "../../settings/model/displayPrefs";

it("includes installed OpenCode and both Pi quota sources and respects the provider filter", () => {
  profiles.extra = true;
  try {
    const markup = () => renderToStaticMarkup(createElement(UsagePage));
    expect(markup()).toContain("OpenCode, Default account");
    filters.provider = ["pi"];
    expect(markup()).toContain("Pi, Anthropic");
    expect(markup()).toContain("Pi, OpenAI Codex");
    expect(markup()).not.toContain("OpenCode, Default account");
  } finally {
    profiles.extra = false;
    filters.provider = [];
  }
});

it("uses the Grok row by itself when no Claude or Codex profiles exist", () => {
  profiles.empty = true;
  try {
    const markup = renderToStaticMarkup(createElement(UsagePage));
    expect(markup).toContain("Grok quota");
    expect(markup).not.toContain("No accounts match the filters.");
  } finally {
    profiles.empty = false;
  }
});

it("opens the Antigravity quota row when installed or explicitly filtered", () => {
  const markup = () => renderToStaticMarkup(createElement(UsagePage));
  try {
    expect(markup()).not.toContain('aria-label="Antigravity, Default account"');
    profiles.antigravity = true;
    expect(markup()).toContain('aria-label="Antigravity, Default account, Weekly, left"');
    filters.provider = ["codex"];
    expect(markup()).not.toContain('aria-label="Antigravity, Default account"');
    profiles.antigravity = false;
    filters.provider = ["antigravity"];
    filters.account = ["antigravity:default"];
    expect(markup()).toContain('aria-label="Antigravity, Default account"');
    filters.account = ["grok:default"];
    expect(markup()).toContain("No accounts match the filters.");
  } finally {
    profiles.antigravity = false;
    filters.provider = [];
    filters.account = [];
  }
});

it("uses the shared polling policy when opening Limits and only forces a live refresh", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  loadPolledRateLimits.mockClear();
  loadRateLimits.mockClear();
  const render = async () => act(() => root.render(createElement(UsagePage)));
  const refresh = async () =>
    act(() => host.querySelector<HTMLButtonElement>("[data-refresh]")!.click());
  try {
    profiles.antigravity = true;
    profiles.limitsVisible = false;
    await render();
    await refresh();
    expect(loadRateLimits).not.toHaveBeenCalled();

    profiles.limitsVisible = true;
    await render();
    expect(host.textContent).toContain("58%");
    expect(
      loadRateLimits.mock.calls.map(([provider, accountId, force]) => [provider, accountId, force]),
    ).toEqual([
      ["codex", "default", false],
      ["claude", "default", false],
      ["antigravity", "default", false],
    ]);
    loadRateLimits.mockClear();

    await refresh();
    expect(
      loadRateLimits.mock.calls.map(([provider, accountId, force]) => [provider, accountId, force]),
    ).toEqual([
      ["codex", "default", true],
      ["claude", "default", true],
      ["antigravity", "default", true],
    ]);
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
    profiles.limitsVisible = true;
    profiles.antigravity = false;
  }
});

it("shows remaining quota and does not invent reset times", () => {
  const markup = renderToStaticMarkup(createElement(UsagePage));
  expect(markup).toContain("58%");
  expect(markup).toContain('aria-valuenow="58"');
  expect(markup).toContain("Reset time unavailable");
});

it("claims no observation time when a failed check read no window", () => {
  const fixture = limits as { updatedAt?: number; session: unknown };
  const session = fixture.session;
  fixture.updatedAt = Date.now();
  try {
    expect(renderToStaticMarkup(createElement(UsagePage))).toContain("Last observed");
    fixture.session = null;
    limits.error = "Could not refresh limits";
    expect(renderToStaticMarkup(createElement(UsagePage))).not.toContain("Last observed");
  } finally {
    fixture.session = session;
    delete fixture.updatedAt;
    limits.error = null;
  }
});

it("keeps known quota visible when refresh fails", () => {
  limits.error = "Could not refresh limits";
  const markup = renderToStaticMarkup(createElement(UsagePage));
  expect(markup).toContain("58%");
  // The raw error sits behind the shared Details control; the row shows the translated title.
  // Known quota stays, so the row says the refresh failed, not that the limits are missing.
  expect(markup).not.toContain("Account limits unavailable.");
  expect(markup).toContain('aria-label="Details: Could not refresh. Showing the last reading."');
  expect(markup).toMatch(/role="alert"[^>]*class="[^"]*usage-account-error/);
  expect(markup).toContain("Retry: Default account");
  limits.error = null;
});

it("loads filtered Antigravity identities with masked subtitles, fallback and remount reuse", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  let root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const previousMask = loadMaskEmails();
  saveMaskEmails(true);
  invalidateProviderAccountIdentities();
  runProviderOperation.mockReset();
  runProviderOperation.mockImplementation(async (op) => {
    if (op.name === "antigravity.identity" && op.accountId === "default")
      return { email: "ada@example.com" };
    return null;
  });
  profiles.antigravity = true;
  profiles.antigravityAccounts = [
    { id: "default", provider: "antigravity", label: "Work", color: "pink" },
    { id: "second", provider: "antigravity", label: "Backup", color: "blue" },
  ];
  filters.provider = ["antigravity"];
  try {
    await act(async () => root.render(createElement(UsagePage)));
    await vi.waitFor(() => {
      expect(host.querySelectorAll("section.usage-account")).toHaveLength(2);
      expect(host.querySelector('button[aria-label="Reveal email"]')).not.toBeNull();
    });
    const reveal = host.querySelector<HTMLButtonElement>('button[aria-label="Reveal email"]')!;
    expect(reveal.getAttribute("aria-pressed")).toBe("false");
    expect(reveal.querySelector('span[aria-hidden="true"]')?.textContent).toBe("ada@example.com");
    expect(host.querySelectorAll('button[aria-label="Reveal email"]')).toHaveLength(1);
    expect(host.textContent).toContain("Work");
    expect(host.textContent).toContain("Backup");
    expect(runProviderOperation).toHaveBeenCalledTimes(2);
    expect(runProviderOperation).toHaveBeenCalledWith({
      name: "antigravity.identity",
      accountId: "default",
    });
    expect(runProviderOperation).toHaveBeenCalledWith({
      name: "antigravity.identity",
      accountId: "second",
    });

    // Remounting with the same accounts reuses the cached identities without repeating probes.
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(createElement(UsagePage)));
    expect(host.querySelector('button[aria-label="Reveal email"]')).not.toBeNull();
    expect(runProviderOperation).toHaveBeenCalledTimes(2);

    // Explicit refresh invalidates cached identities and probes again.
    await act(async () => host.querySelector<HTMLButtonElement>("[data-refresh]")!.click());
    await vi.waitFor(() => {
      expect(runProviderOperation).toHaveBeenCalledTimes(4);
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    saveMaskEmails(previousMask);
    profiles.antigravity = false;
    profiles.antigravityAccounts = null;
    filters.provider = [];
    invalidateProviderAccountIdentities();
  }
});

it("keeps emails masked for accounts whose stored label is an id or generated id", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const previousMask = loadMaskEmails();
  saveMaskEmails(true);
  invalidateProviderAccountIdentities();
  runProviderOperation.mockReset();
  runProviderOperation.mockImplementation(async (op) => {
    if (op.accountId === "custom-id") return { email: "private-one@example.com" };
    if (op.accountId === "gen-id") return { email: "private-two@example.com" };
    return null;
  });
  profiles.antigravity = true;
  profiles.antigravityAccounts = [
    { id: "custom-id", provider: "antigravity", label: "custom-id", color: "pink" },
    {
      id: "gen-id",
      provider: "antigravity",
      label: "account-ee4f0373-d06c-406a-9eb3-135f622ab501",
      color: "blue",
    },
  ];
  filters.provider = ["antigravity"];
  limits.error = "Could not refresh limits";
  try {
    await act(async () => root.render(createElement(UsagePage)));
    await vi.waitFor(() => {
      expect(host.querySelectorAll('button[aria-label="Reveal email"]')).toHaveLength(2);
    });
    const headings = Array.from(host.querySelectorAll(".usage-account-name")).map(
      (node) => node.textContent,
    );
    expect(headings).toEqual(["Account 1", "Account 2"]);
    const sections = Array.from(host.querySelectorAll("section.usage-account"));
    for (const section of sections) {
      expect(section.getAttribute("aria-label")).not.toContain("@example.com");
    }
    const labeled = Array.from(host.querySelectorAll("[aria-label], [title]"));
    for (const node of labeled) {
      expect(node.getAttribute("aria-label") ?? "").not.toContain("@example.com");
      expect(node.getAttribute("title") ?? "").not.toContain("@example.com");
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    saveMaskEmails(previousMask);
    profiles.antigravity = false;
    profiles.antigravityAccounts = null;
    filters.provider = [];
    limits.error = null;
    invalidateProviderAccountIdentities();
  }
});

it("offers sign-in on the selected provider account when its quota reader reports signed out", () => {
  limits.status = "unavailable";
  limits.reason = "signedOut";
  limits.error = "Claude not signed in on this computer";
  filters.provider = ["claude"];
  try {
    const markup = renderToStaticMarkup(createElement(UsagePage));
    // The sign-in action states the signed-out state; no separate "Signed out" label repeats it.
    expect(markup).not.toContain("Signed out");
    expect(markup).toContain("Sign in to Claude Code");
    expect(markup).not.toContain("Retry: Default account");
  } finally {
    filters.provider = [];
    limits.status = "ready";
    limits.reason = undefined;
    limits.error = null;
  }
});

it("keeps every provider account in the comparison with its own quota", () => {
  const markup = renderToStaticMarkup(createElement(UsagePage, { limitsOnly: true }));
  expect(markup).toContain('aria-label="Codex, Default account"');
  expect(markup).toContain('aria-label="Claude Code, Default account"');
  expect(markup.match(/class="usage-account-identity"/g)).toHaveLength(2);
  expect(markup.match(/aria-valuenow="58"/g)).toHaveLength(2);
});

it("uses account colors for limits and exposes usage preferences", () => {
  const markup = renderToStaticMarkup(createElement(UsagePage));
  expect(markup).toContain("hsl(330 70% 62%)");
  expect(markup).toContain("Account color");
  expect(markup).not.toContain("Display preferences");
  expect(markup).toContain("Show remaining usage");
  const revealed = renderToStaticMarkup(
    createElement(
      RevealedSetting.Provider,
      { value: "show-remaining-usage" },
      createElement(UsagePage),
    ),
  );
  expect(revealed).toContain("Show remaining usage");
});

it("shows the active time card except on the limits-only page", () => {
  expect(renderToStaticMarkup(createElement(UsagePage))).toContain("Active time card");
  expect(renderToStaticMarkup(createElement(UsagePage, { limitsOnly: true }))).not.toContain(
    "Active time card",
  );
});

it("shows Grok limits only within its provider and account filters", () => {
  const markup = () => renderToStaticMarkup(createElement(UsagePage));
  try {
    expect(markup()).toContain("Grok quota");
    filters.provider = ["codex"];
    expect(markup()).not.toContain("Grok quota");
    filters.provider = ["grok"];
    filters.account = ["codex:default"];
    expect(markup()).not.toContain("Grok quota");
    filters.account = ["grok:default"];
    expect(markup()).toContain("Grok quota");
  } finally {
    filters.provider = [];
    filters.account = [];
  }
});

it("shows a known reset as a visible countdown, with the exact time left to its tooltip", () => {
  const resetsAt = Date.UTC(2027, 2, 19, 14, 35, 0);
  limits.session.resetsAt = resetsAt;
  try {
    const markup = renderToStaticMarkup(createElement(UsagePage));
    expect(markup).toMatch(/Resets in \d+d/);
    expect(markup).not.toContain("Reset time unavailable");
    expect(markup).toContain('aria-label="Codex, Default account, 5-hour, left"');
  } finally {
    limits.session.resetsAt = null;
  }
});

it("counts reset countdowns down from the shared minute clock", () => {
  // Regression for #599: each account used to own a 30 s interval re-rendering its whole section.
  // Server rendering reads the clock's empty snapshot, so the countdown falls back to Date.now().
  limits.session.resetsAt = Date.now() + 2 * 3_600_000 + 33 * 60_000;
  try {
    const markup = renderToStaticMarkup(createElement(UsagePage));
    expect(markup).toContain("Resets in 2h");
  } finally {
    limits.session.resetsAt = null;
  }
});
