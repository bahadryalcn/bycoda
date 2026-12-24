import { describe, expect, it } from "vitest";
import type { AgentModel } from "../model/models";
import type { ModelSource } from "./modelSource";
import { newestFirst, olderLast, visibleModelsAtSnapshot } from "./modelStoreReaders";

describe("olderLast", () => {
  const list = (...names: string[]) => names.map((name) => ({ name }));

  it("moves a release last only when its own family has a newer one", () => {
    const { models, olderFrom } = olderLast(
      list("Auto", "Opus 5.6", "Opus 5.10", "Fable 5.2", "Opus 4.8", "Haiku 4.5"),
    );
    // 5.10 is newer than 5.6, and Haiku 4.5 is the newest Haiku there is.
    expect(models.map((model) => model.name)).toEqual([
      "Auto",
      "Opus 5.10",
      "Fable 5.2",
      "Haiku 4.5",
      "Opus 5.6",
      "Opus 4.8",
    ]);
    expect(olderFrom).toBe(4);
  });

  it("reads the same name from another upstream provider as another family", () => {
    const { olderFrom } = olderLast([
      { name: "GPT-6", provider: { id: "openai" } },
      { name: "GPT-5", provider: { id: "openrouter" } },
    ]);
    expect(olderFrom).toBe(2);
  });
});

describe("visibleModelsAtSnapshot", () => {
  const model = (harness: AgentModel["harness"], name: string): AgentModel => ({
    id: `${harness}:${name}`,
    harness,
    name,
  });
  const catalog = [model("claude", "Opus 5.6"), model("codex", "GPT-6"), model("grok", "Grok 5.6")];
  const source = {
    modelsFor: (harness: string) => catalog.filter((item) => item.harness === harness),
    find: (id: string) => catalog.find((item) => item.id === id),
  } as unknown as ModelSource;
  const names = (input: Partial<Parameters<typeof visibleModelsAtSnapshot>[0]>) =>
    visibleModelsAtSnapshot(
      {
        source,
        tab: "grok",
        favorites: [],
        recents: [],
        harnesses: ["claude", "codex", "grok"],
        query: "",
        hideSettings: false,
        accountChoices: false,
        ...input,
      },
      0,
      "{}",
    ).map((item) => item.name);

  it("searches every provider, the browsed one first", () => {
    expect(names({ query: "5.6" })).toEqual(["Grok 5.6", "Opus 5.6"]);
    expect(names({})).toEqual(["Grok 5.6"]);
  });

  it("lists favorites, then recent models, each once", () => {
    expect(
      names({
        tab: "favorites",
        favorites: ["codex:GPT-6"],
        recents: ["claude:Opus 5.6", "codex:GPT-6"],
      }),
    ).toEqual(["GPT-6", "Opus 5.6"]);
  });
});

describe("newestFirst", () => {
  const names = (list: { name: string }[]) => list.map((item) => item.name);

  it("lists a provider's models by version, newest first", () => {
    const sorted = newestFirst(
      ["Fable 5.1", "Fable 5", "Opus 5", "Opus 5.5", "Sonnet 5", "Opus 4.8"].map((name) => ({
        name,
      })),
    );
    expect(names(sorted)).toEqual([
      "Opus 5.5",
      "Fable 5.1",
      "Fable 5",
      "Opus 5",
      "Sonnet 5",
      "Opus 4.8",
    ]);
  });

  it("keeps unversioned entries first and equal versions in catalog order", () => {
    const sorted = newestFirst(["Opus 5", "Auto", "Sonnet 5", "Default"].map((name) => ({ name })));
    expect(names(sorted)).toEqual(["Auto", "Default", "Opus 5", "Sonnet 5"]);
  });
});
