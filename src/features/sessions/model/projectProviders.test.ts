import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearProjectModelChoice,
  clearProjectProviders,
  groupProviderKey,
  isProviderHidden,
  loadOwnProjectProviderSettings,
  loadProjectProviderSettings,
  setProjectGroupChainReader,
  setProjectProviderAccount,
  projectProviderSettingsPersisted,
  projectProvidersRevision,
  storedProjectAccountId,
  rebaseProjectProviders,
  setProjectSessionDefaults,
  setProjectDefaultModel,
  setProjectDefaultProvider,
  setProjectProviderHidden,
} from "./projectProviders";

describe("project provider settings", () => {
  let storage: Map<string, string>;

  beforeEach(() => {
    storage = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is empty by default and falls back to global", () => {
    expect(loadProjectProviderSettings("/repo/a")).toEqual({});
    expect(loadProjectProviderSettings(undefined)).toEqual({});
  });

  it("stores a project default provider and model", () => {
    setProjectDefaultProvider("/repo/a", "claude", "claude:opus-5");
    expect(loadProjectProviderSettings("/repo/a")).toEqual({
      defaultHarness: "claude",
      defaultModel: "claude:opus-5",
    });
  });

  it("stores per-provider models and hidden providers", () => {
    setProjectDefaultModel("/repo/a", "cursor", "cursor:composer-2.5");
    setProjectProviderHidden("/repo/a", "grok", true);
    setProjectProviderHidden("/repo/a", "omp", true);
    setProjectProviderHidden("/repo/a", "grok", false);
    expect(loadProjectProviderSettings("/repo/a")).toEqual({
      models: { cursor: "cursor:composer-2.5" },
      hidden: ["omp"],
    });
  });

  it("scopes settings to the project path", () => {
    setProjectProviderHidden("/repo/a", "cursor", true);
    expect(loadProjectProviderSettings("/repo/b")).toEqual({});
  });

  it("treats trailing slashes as the same project", () => {
    setProjectProviderHidden("/repo/a/", "cursor", true);
    expect(loadProjectProviderSettings("/repo/a").hidden).toEqual(["cursor"]);
  });

  it("drops the project entry once nothing is overridden", () => {
    setProjectProviderHidden("/repo/a", "cursor", true);
    setProjectProviderHidden("/repo/a", "cursor", false);
    expect(storage.get("bycoda.projectProviderSettings.v1")).toBe("{}");
  });

  it("clears and rebases project entries", () => {
    setProjectProviderHidden("/repo/a", "cursor", true);
    clearProjectProviders("/repo/a");
    expect(loadProjectProviderSettings("/repo/a")).toEqual({});

    setProjectProviderHidden("/repo/a", "codex", true);
    rebaseProjectProviders("/repo/a", "/repo/renamed");
    expect(loadProjectProviderSettings("/repo/a")).toEqual({});
    expect(loadProjectProviderSettings("/repo/renamed").hidden).toEqual(["codex"]);
  });

  it("ignores malformed storage", () => {
    storage.set("bycoda.projectProviderSettings.v1", "{not json");
    expect(loadProjectProviderSettings("/repo/a")).toEqual({});
    storage.set("bycoda.projectProviderSettings.v1", JSON.stringify([1, 2]));
    expect(loadProjectProviderSettings("/repo/a")).toEqual({});
  });

  it("bumps the revision on writes", () => {
    const before = projectProvidersRevision();
    setProjectProviderHidden("/repo/a", "cursor", true);
    expect(projectProvidersRevision()).toBeGreaterThan(before);
  });

  it("returns one provider's model to global without clearing other overrides", () => {
    setProjectDefaultProvider("/repo/a", "claude", "claude:opus-5");
    setProjectDefaultModel("/repo/a", "claude", "claude:sonnet-5");
    setProjectDefaultModel("/repo/a", "codex", "codex:gpt-5");
    setProjectSessionDefaults("/repo/a", "claude", { effort: "high" });
    setProjectProviderHidden("/repo/a", "cursor", true);

    clearProjectModelChoice("/repo/a", "claude");

    expect(loadProjectProviderSettings("/repo/a")).toEqual({
      defaultHarness: "claude",
      models: { codex: "codex:gpt-5" },
      defaults: { claude: { effort: "high" } },
      hidden: ["cursor"],
    });
  });

  it("reports whether the last write reached storage", () => {
    setProjectProviderHidden("/repo/a", "cursor", true);
    expect(projectProviderSettingsPersisted()).toBe(true);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: () => {
        throw new Error("quota");
      },
    });
    setProjectProviderHidden("/repo/a", "grok", true);
    expect(projectProviderSettingsPersisted()).toBe(false);
  });
});

describe("group provider settings", () => {
  let storage: Map<string, string>;
  // "/repo/a" sits in group "inner", which sits in workspace group "outer".
  const chains: Record<string, string[]> = { "/repo/a": ["inner", "outer"] };

  beforeEach(() => {
    storage = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
    });
    setProjectGroupChainReader((project) => chains[project] ?? []);
  });

  afterEach(() => {
    setProjectGroupChainReader(undefined);
    vi.unstubAllGlobals();
  });

  it("uses the nearest account over one pinned in an outer group", () => {
    setProjectDefaultProvider(groupProviderKey("outer"), "claude", "claude:a", "a");
    setProjectProviderAccount(groupProviderKey("inner"), "claude", "b");
    expect(storedProjectAccountId("/repo/a", "claude")).toBe("b");
    setProjectProviderAccount("/repo/a", "claude", "c");
    expect(storedProjectAccountId("/repo/a", "claude")).toBe("c");
    expect(loadProjectProviderSettings("/repo/a")).toMatchObject({
      defaultHarness: "claude",
      defaultAccount: "c",
    });
  });

  it("resolves project over nearest group over outer group, field by field", () => {
    const outer = groupProviderKey("outer");
    const inner = groupProviderKey("inner");
    setProjectDefaultProvider(outer, "codex", "codex:gpt-5");
    setProjectSessionDefaults(outer, "claude", { effort: "low", extras: { fast: "true" } });
    setProjectProviderHidden(outer, "grok", true);
    setProjectSessionDefaults(inner, "claude", { effort: "high" });
    setProjectProviderAccount(inner, "claude", "work");
    setProjectDefaultModel("/repo/a", "claude", "claude:opus-5");
    expect(loadProjectProviderSettings("/repo/a")).toEqual({
      defaultHarness: "codex",
      defaultModel: "codex:gpt-5",
      accounts: { claude: "work" },
      models: { claude: "claude:opus-5" },
      defaults: { claude: { effort: "high", extras: { fast: "true" } } },
      hidden: ["grok"],
    });
    // The editor reads what the project itself stores.
    expect(loadOwnProjectProviderSettings("/repo/a")).toEqual({
      models: { claude: "claude:opus-5" },
    });
    expect(isProviderHidden("/repo/a", "grok")).toBe(true);
  });

  it("applies a group to projects added later and after a project value is cleared", () => {
    const inner = groupProviderKey("inner");
    setProjectDefaultModel(inner, "claude", "claude:sonnet-5");
    chains["/repo/new"] = ["inner"];
    expect(loadProjectProviderSettings("/repo/new").models).toEqual({ claude: "claude:sonnet-5" });
    setProjectDefaultModel("/repo/new", "claude", "claude:opus-5");
    expect(loadProjectProviderSettings("/repo/new").models).toEqual({ claude: "claude:opus-5" });
    clearProjectModelChoice("/repo/new", "claude");
    expect(loadProjectProviderSettings("/repo/new").models).toEqual({ claude: "claude:sonnet-5" });
  });

  it("keeps group records apart from project paths and resolves a group over its parents", () => {
    setProjectDefaultModel(groupProviderKey("outer"), "codex", "codex:gpt-5");
    chains[groupProviderKey("inner")] = ["outer"];
    expect(loadProjectProviderSettings(groupProviderKey("inner")).models).toEqual({
      codex: "codex:gpt-5",
    });
    expect(loadOwnProjectProviderSettings(groupProviderKey("inner"))).toEqual({});
    expect(loadProjectProviderSettings("group-outer")).toEqual({});
  });
});
