// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import {
  chooseDraftTarget,
  choosesHelpers,
  draftTarget,
  forgetDraftTarget,
  saveDraftTarget,
  type DraftTarget,
} from "./draftTarget";

const target: DraftTarget = {
  harness: "codex",
  model: "codex:chosen",
  settings: { reasoningEffort: "high" },
  mode: "supervised",
  chosen: "model",
};
const session = {
  id: "chat",
  harness: "codex",
  model: "codex:chosen",
  modelSettings: { reasoningEffort: "high" },
  runtimeMode: "supervised" as const,
};

beforeEach(() => localStorage.clear());

it("keeps a chosen target and leaves its account open unless one was chosen", () => {
  chooseDraftTarget(session, "model");
  expect(draftTarget("chat")).toEqual(target);
  chooseDraftTarget(session, "model", "work");
  expect(draftTarget("chat")).toEqual({ ...target, account: "work" });
  chooseDraftTarget(session, "model", "default");
  expect(draftTarget("chat")).toEqual({ ...target, account: null });
  forgetDraftTarget("chat");
  expect(draftTarget("chat")).toBeUndefined();
});

it("saves that the helpers are open, and reads nothing else as that", () => {
  chooseDraftTarget(session, "model", undefined, true);
  expect(draftTarget("chat")).toEqual({ ...target, helpersOpen: true });
  localStorage.setItem(
    "bycoda.draftTarget:chat",
    JSON.stringify({ ...target, helpersOpen: "yes" }),
  );
  expect(draftTarget("chat")).toEqual(target);
});

it("saves only the helper settings somebody chose, also one without a value", () => {
  const modelSettings = { reasoningEffort: "high", crossAdvisor: "null", crossSubagents: "auto" };
  const chosen = ["crossAdvisor", "advisor"];
  chooseDraftTarget({ ...session, modelSettings }, "model", undefined, true, chosen);
  expect(draftTarget("chat")).toEqual({
    ...target,
    settings: { reasoningEffort: "high", crossAdvisor: "null" },
    helpersOpen: true,
    helpersChosen: chosen,
  });
  localStorage.setItem(
    "bycoda.draftTarget:chat",
    JSON.stringify({ ...target, helpersChosen: ["effort"], helperAccountsOpen: "yes" }),
  );
  expect(draftTarget("chat")).toEqual(target);
  saveDraftTarget("chat", { ...target, helperAccountsOpen: true });
  expect(draftTarget("chat")).toEqual({ ...target, helperAccountsOpen: true });
});

it("counts every helper choice, also Off, but not the model's own defaults", () => {
  for (const settings of [
    undefined,
    {},
    { effort: "high" },
    { advisor: "default", subagentModel: "", subagentPolicy: "fallback" },
  ] as (Record<string, string> | undefined)[])
    expect(choosesHelpers(settings)).toBe(false);
  for (const settings of [
    { crossAdvisor: "null" },
    { crossSubagents: "[]" },
    { crossSubagentMaxEffort: "high" },
    { imageModels: "[]" },
    { advisor: "off" },
    { subagentModel: "haiku" },
    { subagentPolicy: "force" },
  ] as Record<string, string>[])
    expect(choosesHelpers(settings)).toBe(true);
});

it("ignores a damaged saved target", () => {
  for (const damaged of [
    "{",
    "null",
    JSON.stringify({ ...target, harness: "nobody" }),
    JSON.stringify({ ...target, settings: { effort: 1 } }),
    JSON.stringify({ ...target, mode: "anything" }),
  ]) {
    localStorage.setItem("bycoda.draftTarget:chat", damaged);
    expect(draftTarget("chat")).toBeUndefined();
  }
});

it("keeps the newest target when storage is full", () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  saveDraftTarget("chat", target);
  const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("QuotaExceededError");
  });
  saveDraftTarget("chat", { ...target, model: "codex:newer" });
  expect(draftTarget("chat")?.model).toBe("codex:newer");
  full.mockRestore();
  forgetDraftTarget("chat");
  expect(draftTarget("chat")).toBeUndefined();
});
