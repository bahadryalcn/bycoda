// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  editProviderAccount,
  renameProviderAccount,
  saveProviderAccount,
  saveSharedCliAccount,
} from "../../../providers/model/providerAccounts";
import { entryAccountKind, useEntryAccount, type EntryAccount } from "./useEntryAccount";
import { LOCAL_MODEL_SOURCE, ModelSourceContext } from "../../../sessions/public/modelSource";

/**
 * Regression for #1230: each order row used to JSON.parse a fresh copy of the provider
 * accounts on every render. Rows now read the shared store snapshot, so the account list keeps
 * its identity while nothing changed and the selected account still follows store writes.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Entry = Parameters<typeof useEntryAccount>[0];

let root: Root;
let container: HTMLElement;
let renders: EntryAccount[];

function Probe({ entry }: { entry: Entry }) {
  renders.push(useEntryAccount(entry));
  return null;
}

const render = (entry: Entry) => act(() => root.render(createElement(Probe, { entry })));

beforeEach(() => {
  localStorage.clear();
  renders = [];
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));

it("keeps the account list identity across unrelated store notifications", () => {
  act(() => void saveProviderAccount({ id: "account-a", provider: "claude", label: "A" }));
  render({ harness: "claude", providerAccountId: "account-a" });
  const first = renders.at(-1)!;
  expect(first.account?.label).toBe("A");

  act(() => void window.dispatchEvent(new Event("bycoda-provider-accounts-changed")));
  render({ harness: "claude", providerAccountId: "account-a" });
  expect(renders.at(-1)!.accounts).toBe(first.accounts);
});

it("follows store writes to the selected account", () => {
  act(() => void saveProviderAccount({ id: "account-a", provider: "claude", label: "A" }));
  render({ harness: "claude", providerAccountId: "account-a" });

  act(() => renameProviderAccount("claude", "account-a", "Alpha"));
  expect(renders.at(-1)!.account?.label).toBe("Alpha");
  expect(renders.at(-1)!.accounts.find((account) => account.id === "account-a")?.label).toBe(
    "Alpha",
  );
});

it("tracks Personal, Work and Shared kinds for Antigravity, OpenCode and profile accounts", () => {
  const entry: Entry = { harness: "antigravity", providerAccountId: "account-studio" };
  act(
    () =>
      void saveProviderAccount({
        id: "account-studio",
        provider: "antigravity",
        label: "Studio",
        kind: "work",
      }),
  );
  render(entry);
  expect(renders.at(-1)!.supported).toBe(true);
  expect(renders.at(-1)!.account?.label).toBe("Studio");
  expect(renders.at(-1)!.kind).toBe("work");
  expect(entryAccountKind(entry)).toBe("work");
  act(
    () =>
      void editProviderAccount("antigravity", "account-studio", {
        label: "Studio",
        kind: "shared",
      }),
  );
  expect(renders.at(-1)!.kind).toBeUndefined();
  expect(entryAccountKind(entry)).toBeUndefined();

  render({ harness: "opencode" });
  expect(renders.at(-1)!.supported).toBe(false);
  expect(renders.at(-1)!.kind).toBe("personal");
  expect(entryAccountKind({ harness: "opencode" })).toBe("personal");

  act(() => saveSharedCliAccount({ provider: "opencode", kind: "work" }));
  expect(renders.at(-1)!.kind).toBe("work");
  expect(entryAccountKind({ harness: "opencode" })).toBe("work");

  act(() => saveSharedCliAccount({ provider: "opencode", kind: "shared" }));
  expect(renders.at(-1)!.kind).toBeUndefined();
  expect(entryAccountKind({ harness: "opencode" })).toBeUndefined();

  act(() => void saveProviderAccount({ id: "account-s", provider: "claude", label: "Shared" }));
  act(() => void editProviderAccount("claude", "account-s", { label: "Shared", kind: "shared" }));
  expect(entryAccountKind({ harness: "claude", providerAccountId: "account-s" })).toBeUndefined();
});

it("uses the selected Host's account identity and leaves unreported accounts unknown", () => {
  act(() => void saveProviderAccount({ id: "work", provider: "claude", label: "Local" }));
  const entry: Entry = { harness: "claude", providerAccountId: "work" };
  const renderWithAccounts = (known: boolean) =>
    act(() =>
      root.render(
        createElement(
          ModelSourceContext.Provider,
          {
            value: {
              ...LOCAL_MODEL_SOURCE,
              id: "remote",
              accounts: known ? { claude: [{ id: "work", label: "Remote", kind: "work" }] } : {},
              accountsKnown: () => known,
            },
          },
          createElement(Probe, { entry }),
        ),
      ),
    );
  renderWithAccounts(false);
  expect(renders.at(-1)).toMatchObject({ known: false, account: undefined, accounts: [] });
  renderWithAccounts(true);
  expect(renders.at(-1)).toMatchObject({ known: true, kind: "work", account: { label: "Remote" } });
});
