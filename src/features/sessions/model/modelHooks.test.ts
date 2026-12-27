// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useModelCatalog, useModelIdentity } from "./modelHooks";
import {
  findModelIdentity,
  hasLiveCatalog,
  modelsFor,
  resetHarnessModelOverlays,
  resolveModelFromCatalog,
  setHarnessModels,
} from "./models";

it("keeps resolution snapshots stable and updates them when the catalog changes", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const seen: ReturnType<typeof useModelCatalog>[] = [];
  function Probe() {
    seen.push(useModelCatalog("codex"));
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    act(() => root.render(createElement(Probe)));
    act(() => root.render(createElement(Probe)));
    expect(seen[1]).toBe(seen[0]);
    act(() =>
      setHarnessModels("codex", [{ id: "codex:reactive", harness: "codex", name: "Reactive" }]),
    );
    const next = seen.at(-1)!;
    expect(next).not.toBe(seen[0]);
    expect(resolveModelFromCatalog(next.resolution!, "codex", "codex:reactive").name).toBe(
      "Reactive",
    );
  } finally {
    act(() => root.unmount());
    resetHarnessModelOverlays();
    vi.unstubAllGlobals();
  }
});

it("useModelCatalog reads like the module functions and changes identity with the catalog", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const seen: Array<ReturnType<typeof useModelCatalog>> = [];
  function Probe() {
    seen.push(useModelCatalog());
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    act(() => root.render(createElement(Probe)));
    const first = seen.at(-1)!;
    act(() => root.render(createElement(Probe)));
    expect(seen.at(-1)).toBe(first);
    act(() => setHarnessModels("claude", [{ id: "cat-1", harness: "claude", name: "Cat" }]));
    const next = seen.at(-1)!;
    expect(next).not.toBe(first);
    expect(next.hasLiveCatalog("claude")).toBe(hasLiveCatalog("claude"));
    expect(next.modelsFor("claude")).toEqual(modelsFor("claude"));
  } finally {
    act(() => root.unmount());
    resetHarnessModelOverlays();
    vi.unstubAllGlobals();
  }
});

it("useModelIdentity returns findModelIdentity's value and follows catalog changes", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const seen: Array<string | undefined> = [];
  function Probe() {
    seen.push(useModelIdentity("hook-model")?.name);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    act(() => root.render(createElement(Probe)));
    expect(seen.at(-1)).toBeUndefined();
    act(() => setHarnessModels("claude", [{ id: "hook-model", harness: "claude", name: "First" }]));
    expect(seen.at(-1)).toBe("First");
    expect(seen.at(-1)).toBe(findModelIdentity("hook-model")?.name);
    const renders = seen.length;
    act(() => root.render(createElement(Probe)));
    expect(seen.length).toBe(renders + 1);
    expect(seen.at(-1)).toBe("First");
  } finally {
    act(() => root.unmount());
    resetHarnessModelOverlays();
    vi.unstubAllGlobals();
  }
});
