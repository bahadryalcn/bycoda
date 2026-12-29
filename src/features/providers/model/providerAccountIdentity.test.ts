// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  duplicateAccountSignIns,
  invalidateProviderAccountIdentities,
  refreshProviderAccountIdentity,
  useProviderAccountIdentities,
} from "./providerAccountIdentity";
import {
  editProviderAccount,
  providerAccounts,
  refreshProviderAccountChoices,
  saveProviderAccount,
  type ProviderAccount,
} from "./providerAccounts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

beforeEach(() => {
  localStorage.clear();
  vi.mocked(invoke).mockReset();
});

const account = (id: string, label = id): ProviderAccount => ({
  id,
  provider: "claude",
  label,
});

describe("duplicateAccountSignIns", () => {
  it("flags only the later account with the same email", () => {
    const accounts = [account("a"), account("b"), account("c")];
    const duplicates = duplicateAccountSignIns(accounts, {
      "claude:a": { email: "Me@Example.com" },
      "claude:b": { email: "me@example.com" },
      "claude:c": { email: "other@example.com" },
    });
    expect(Object.keys(duplicates)).toEqual(["claude:b"]);
    expect(duplicates["claude:b"]?.id).toBe("a");
  });

  it("keeps different organizations of one email apart and ignores signed-out profiles", () => {
    const accounts = [account("a"), account("b"), account("c"), account("d")];
    expect(
      duplicateAccountSignIns(accounts, {
        "claude:a": { email: "me@example.com", organization: "Acme" },
        "claude:b": { email: "me@example.com", organization: "Other" },
        "claude:c": null,
        "claude:d": {},
      }),
    ).toEqual({});
  });
});

it.each([
  ["claude", " Team ", "work"],
  ["codex", "Team", "work"],
  ["codex", "Business", "work"],
  ["claude", "Max", undefined],
  ["grok", null, undefined],
  ["grok", "Team", undefined],
] as const)(
  "assigns a legacy %s %s account only from a supported plan",
  async (provider, plan, kind) => {
    const profile = { id: "account-legacy", provider, label: "Work office" };
    saveProviderAccount(profile);
    vi.mocked(invoke).mockResolvedValue({ plan, organization: "Work office" });
    await refreshProviderAccountIdentity(provider, profile.id);
    expect(providerAccounts(provider).find((entry) => entry.id === profile.id)?.kind).toBe(kind);
  },
);

it("keeps an explicit Personal choice made while a Team lookup is pending", async () => {
  let resolve!: (identity: { plan: string }) => void;
  vi.mocked(invoke).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const read = refreshProviderAccountIdentity("claude", "default");
  editProviderAccount("claude", "default", { label: "Family", kind: "personal" });
  resolve({ plan: "Team" });
  await read;
  expect(providerAccounts("claude")[0]).toMatchObject({ label: "Family", kind: "personal" });
});

it("clears cached identities for accounts hidden by a filter when refreshing", async () => {
  invalidateProviderAccountIdentities();
  const host = document.createElement("div");
  const root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let generation = 1;
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    const { accountId } = args as { accountId: string };
    return { email: `${accountId}-v${generation}@example.com` };
  });
  let latest: Record<string, { email?: string | null } | null> = {};
  function Harness({ accounts, refreshKey }: { accounts: ProviderAccount[]; refreshKey: number }) {
    latest = useProviderAccountIdentities(accounts, refreshKey);
    return null;
  }
  const first = account("first");
  const hidden = account("hidden");
  try {
    await act(async () =>
      root.render(createElement(Harness, { accounts: [first, hidden], refreshKey: 0 })),
    );
    await vi.waitFor(() => {
      expect(latest["claude:first"]?.email).toBe("first-v1@example.com");
      expect(latest["claude:hidden"]?.email).toBe("hidden-v1@example.com");
    });

    generation = 2;
    // Refresh while `hidden` is filtered out.
    await act(async () =>
      root.render(createElement(Harness, { accounts: [first], refreshKey: 1 })),
    );
    await vi.waitFor(() => {
      expect(latest["claude:first"]?.email).toBe("first-v2@example.com");
    });

    // Clear the filter without another refresh: `hidden` must not return stale v1 from cache.
    await act(async () =>
      root.render(createElement(Harness, { accounts: [first, hidden], refreshKey: 1 })),
    );
    await vi.waitFor(() => {
      expect(latest["claude:hidden"]?.email).toBe("hidden-v2@example.com");
    });
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    invalidateProviderAccountIdentities();
  }
});

it("invalidates cached identities when saved accounts change while unmounted and never flashes stale data", async () => {
  invalidateProviderAccountIdentities();
  const host = document.createElement("div");
  let root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let resolveNext: ((identity: { email: string }) => void) | undefined;
  let generation = 1;
  vi.mocked(invoke).mockImplementation(async () => {
    if (generation === 1) return { email: "old@example.com" };
    return new Promise((resolve) => {
      resolveNext = resolve;
    });
  });
  const observed: Array<string | null | undefined> = [];
  function Harness({ accounts }: { accounts: ProviderAccount[] }) {
    const identities = useProviderAccountIdentities(accounts, 0);
    observed.push(identities["claude:first"]?.email);
    return null;
  }
  const first = account("first");
  try {
    await act(async () => root.render(createElement(Harness, { accounts: [first] })));
    await vi.waitFor(() => {
      expect(observed.at(-1)).toBe("old@example.com");
    });

    await act(async () => root.unmount());
    generation = 2;
    observed.length = 0;
    refreshProviderAccountChoices();

    root = createRoot(host);
    await act(async () => root.render(createElement(Harness, { accounts: [first] })));
    // Initial render after unmounted account change must not expose the stale cached email.
    expect(observed).not.toContain("old@example.com");

    await act(async () => {
      resolveNext?.({ email: "fresh@example.com" });
    });
    await vi.waitFor(() => {
      expect(observed.at(-1)).toBe("fresh@example.com");
    });
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    invalidateProviderAccountIdentities();
  }
});
