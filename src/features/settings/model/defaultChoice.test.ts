// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
vi.mock("../../../integrations/harness/core/availability", async (original) => ({
  ...(await original<typeof import("../../../integrations/harness/core/availability")>()),
  isHarnessAvailable: () => true,
  hasProbedHarnessAvailability: () => true,
}));
import {
  defaultProviderAccountId,
  saveProviderAccount,
  setDefaultProviderAccount,
} from "../../providers/model/providerAccounts";
import {
  defaultSessionChoice,
  loadDefaultModels,
  saveLastModelChoice,
} from "../../sessions/public/models";
import { savePickerProviderVisible, setHarnessModels } from "../../sessions/public/models";
import {
  loadOwnProjectProviderSettings,
  setProjectDefaultProvider,
  setProjectGroupChainReader,
  setProjectProviderAccount,
} from "../../sessions/public/projectProviders";
import {
  accountSessionDefaults,
  saveAccountSessionDefaults,
  saveGlobalSessionDefaults,
} from "../../sessions/public/providerSessionDefaults";
import {
  effectiveDefaultChoice,
  withDefaultAccount,
  withDefaultEffort,
  withDefaultModel,
  withDefaultProvider,
} from "./defaultChoice";
import { EMPTY_DRAFT, draftSize, type DefaultsTarget } from "./providerDefaultsDraft";
import { saveDefaultsDraft } from "./providerDefaultsSave";

const all: DefaultsTarget = { kind: "global" };
const shop: DefaultsTarget = { kind: "project", path: "/work/shop" };
const team: DefaultsTarget = { kind: "group", id: "team" };
const effort = {
  id: "effort",
  label: "Effort",
  kind: "select" as const,
  value: "medium",
  options: ["low", "medium", "high"].map((value) => ({ value, label: value })),
};

beforeEach(() => {
  localStorage.clear();
  setProjectGroupChainReader(undefined);
  for (const harness of ["claude", "codex"] as const)
    setHarnessModels(
      harness,
      ["a", "b"].map((id) => ({
        id: `${harness}:${id}`,
        harness,
        name: id,
        settings: [effort],
      })),
    );
  saveProviderAccount({ id: "work", provider: "claude", label: "Work" });
  saveProviderAccount({ id: "home", provider: "claude", label: "Home" });
  setDefaultProviderAccount("claude", "home");
  saveLastModelChoice("claude", "claude:b");
});

it("shows the account, model and effort a new chat really uses when nothing was picked", () => {
  expect(effectiveDefaultChoice(all, EMPTY_DRAFT)).toMatchObject({
    harness: "claude",
    accountId: "home",
    model: "claude:b",
    effort: undefined,
  });
  // The account's own defaults win over the provider's, as in a new chat.
  saveGlobalSessionDefaults("claude", { effort: "low" });
  saveAccountSessionDefaults("claude", "home", { model: "claude:a", effort: "high" });
  expect(effectiveDefaultChoice(all, EMPTY_DRAFT)).toMatchObject({
    model: defaultSessionChoice().model,
    effort: "high",
  });
  expect(defaultSessionChoice().model).toBe("claude:a");
});

it("follows the group and then all projects, and says which values a scope sets itself", () => {
  setProjectGroupChainReader((project) => (project === "/work/shop" ? ["team"] : []));
  expect(effectiveDefaultChoice(shop, EMPTY_DRAFT)).toMatchObject({
    harness: "claude",
    accountId: "home",
    own: { provider: false, account: false, model: false, effort: false },
  });
  setProjectProviderAccount("group:team", "claude", "work");
  expect(effectiveDefaultChoice(shop, EMPTY_DRAFT)).toMatchObject({
    accountId: "work",
    own: { account: false },
  });
  expect(effectiveDefaultChoice(team, EMPTY_DRAFT).own.account).toBe(true);
  setProjectDefaultProvider("/work/shop", "codex", "codex:b");
  expect(effectiveDefaultChoice(shop, EMPTY_DRAFT)).toMatchObject({
    harness: "codex",
    model: "codex:b",
    own: { provider: true },
  });
  // Resetting the scope follows the group again, before and after Save.
  const reset = withDefaultProvider(EMPTY_DRAFT, [shop], null);
  expect(effectiveDefaultChoice(shop, reset).harness).toBe("claude");
  expect(saveDefaultsDraft(reset, shop).state).toBe("saved");
  expect(loadOwnProjectProviderSettings("/work/shop").defaultHarness).toBeUndefined();
});

it("reports an account that no longer exists and the one used instead", () => {
  setProjectProviderAccount("/work/shop", "claude", "removed");
  expect(effectiveDefaultChoice(shop, EMPTY_DRAFT)).toMatchObject({
    accountId: "home",
    accountMissing: true,
  });
});

it("saves provider, account, model and effort for all projects only with Save", () => {
  let draft = withDefaultProvider(EMPTY_DRAFT, [all], "codex");
  draft = withDefaultModel(draft, [all], { harness: "codex", accountId: "default" }, "codex:b");
  draft = withDefaultAccount(draft, [all], "claude", "work");
  draft = withDefaultEffort(draft, [all], { harness: "codex", accountId: "default" }, "high");
  expect(draftSize(draft)).toBe(4);
  expect(defaultSessionChoice().harness).toBe("claude");
  expect(defaultProviderAccountId("claude")).toBe("home");
  expect(effectiveDefaultChoice(all, draft)).toMatchObject({
    harness: "codex",
    model: "codex:b",
    effort: "high",
  });
  expect(saveDefaultsDraft(draft, all).state).toBe("saved");
  expect(defaultSessionChoice()).toEqual({ harness: "codex", model: "codex:b" });
  expect(defaultProviderAccountId("claude")).toBe("work");
  // Choosing the stored values again leaves nothing to save.
  let same = withDefaultProvider(EMPTY_DRAFT, [all], "codex");
  same = withDefaultAccount(same, [all], "claude", "work");
  expect(same).toEqual(EMPTY_DRAFT);
});

it("edits the account's own override when that is what new chats use", () => {
  saveAccountSessionDefaults("claude", "home", { model: "claude:a" });
  const choice = effectiveDefaultChoice(all, EMPTY_DRAFT);
  const draft = withDefaultModel(EMPTY_DRAFT, [all], choice, "claude:b");
  expect(effectiveDefaultChoice(all, draft).model).toBe("claude:b");
  expect(saveDefaultsDraft(draft, all).state).toBe("saved");
  expect(accountSessionDefaults("claude", "home").model).toBe("claude:b");
  expect(loadDefaultModels().claude).toBe("claude:b");
  expect(effectiveDefaultChoice(all, EMPTY_DRAFT).model).toBe("claude:b");
});

it("uses a project's account over its group's pinned one, before and after Save", () => {
  setProjectGroupChainReader((project) => (project === "/work/shop" ? ["team"] : []));
  setProjectDefaultProvider("group:team", "claude", "claude:b", "home");
  const draft = withDefaultAccount(EMPTY_DRAFT, [shop], "claude", "work");
  expect(effectiveDefaultChoice(shop, draft).accountId).toBe("work");
  expect(saveDefaultsDraft(draft, shop).state).toBe("saved");
  expect(effectiveDefaultChoice(shop, EMPTY_DRAFT).accountId).toBe("work");
});

it("returns effort to Automatic, not to the provider's level under the account's own", () => {
  saveGlobalSessionDefaults("claude", { effort: "low" });
  saveAccountSessionDefaults("claude", "home", { effort: "high" });
  const choice = effectiveDefaultChoice(all, EMPTY_DRAFT);
  const draft = withDefaultEffort(EMPTY_DRAFT, [all], choice, null);
  expect(effectiveDefaultChoice(all, draft).effort).toBeUndefined();
  expect(saveDefaultsDraft(draft, all).state).toBe("saved");
  expect(effectiveDefaultChoice(all, EMPTY_DRAFT).effort).toBeUndefined();
});

it("keeps the accounts of all projects out of a project's draft and store", () => {
  const draft = withDefaultAccount(EMPTY_DRAFT, [shop], "claude", "work");
  expect(draft.defaultAccounts).toBeUndefined();
  expect(saveDefaultsDraft(draft, shop).state).toBe("saved");
  expect(loadOwnProjectProviderSettings("/work/shop").accounts).toEqual({ claude: "work" });
  expect(defaultProviderAccountId("claude")).toBe("home");
});

it("never shows a provider that was turned off as the default", () => {
  savePickerProviderVisible("claude", false);
  expect(effectiveDefaultChoice(all, EMPTY_DRAFT).harness).toBe(defaultSessionChoice().harness);
  expect(effectiveDefaultChoice(all, EMPTY_DRAFT).harness).not.toBe("claude");
});
