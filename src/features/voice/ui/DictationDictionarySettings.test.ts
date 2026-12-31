// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { clearRetainedVoiceDrafts } from "../model/voiceSettingsDrafts";
import { DictationDictionarySettings } from "./DictationDictionarySettings";
import { loadVoiceSettings, saveVoiceSettings, useVoiceSettings } from "../model/voiceSettings";
import { saveVoiceSettingsPatch } from "../model/voiceSettingsSave";
import { projectKey } from "../../../shared/lib/paths";
import { hideGroup, restoreHiddenGroup } from "../../group-lock/model/groupLock";
import { saveProjectGroupAssignments, saveProjectGroups } from "../../projects/model/projectGroups";
import { rememberProject } from "../../projects/model/recents";

let root: Root | undefined;
let container: HTMLDivElement;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  localStorage.clear();
  clearRetainedVoiceDrafts();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function render() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  function Harness() {
    const settings = useVoiceSettings();
    return createElement(DictationDictionarySettings, {
      settings,
      change: (patch) => saveVoiceSettings({ ...loadVoiceSettings(), ...patch }),
    });
  }
  await act(async () => root!.render(createElement(Harness)));
}
async function click(text: string) {
  const button = [...container.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === text,
  )!;
  expect(button, text).toBeTruthy();
  await act(async () => button.click());
}
/** A saved term's Edit and Remove are inline icon buttons named after the term. */
async function rowAction(name: string, row = 0) {
  const trigger = [...container.querySelectorAll<HTMLButtonElement>("button")].filter((button) =>
    button.getAttribute("aria-label")?.startsWith(`${name} `),
  )[row];
  expect(trigger, name).toBeTruthy();
  await act(async () => trigger.click());
}
async function confirmRemoval() {
  const button = [...document.querySelectorAll<HTMLButtonElement>('[role$="dialog"] button')].find(
    (button) => button.textContent?.trim() === "Remove",
  )!;
  expect(button).toBeTruthy();
  await act(async () => button.click());
}
async function input(label: string, value: string) {
  const field =
    container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`) ??
    [...container.querySelectorAll("input")].find(
      (field) => document.querySelector(`label[for="${field.id}"]`)?.textContent === label,
    )!;
  expect(field, label).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
it("saves preferred spelling with shared scope and keeps cancelled drafts out of settings", async () => {
  await render();
  expect(container.textContent).toContain("No terms yet.");
  await click("Add term");
  await input("Preferred spelling", "Bycoda");
  await click("Save");
  expect(loadVoiceSettings().dictationDictionary).toEqual([{ term: "Bycoda", aliases: [] }]);
  await click("Add term");
  await input("Preferred spelling", "Not saved");
  await click("Cancel");
  expect(loadVoiceSettings().dictationDictionary).toHaveLength(1);
});
it("edits existing aliases and project scope without widening scope or removing other entries", async () => {
  const projectId = projectKey("G:/Projects/clinical-speech-research");
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationDictionary: [
      { term: "FHIR", aliases: ["fire"], projectId },
      { term: "Bycoda", aliases: ["by coda"] },
    ],
  });
  await render();
  await rowAction("Edit");
  await input("Preferred spelling", "HL7 FHIR");
  await click("Save");
  expect(loadVoiceSettings().dictationDictionary).toEqual([
    { term: "HL7 FHIR", aliases: ["fire"], projectId },
    { term: "Bycoda", aliases: ["by coda"] },
  ]);
  await rowAction("Remove");
  await confirmRemoval();
  expect(loadVoiceSettings().dictationDictionary).toEqual([
    { term: "Bycoda", aliases: ["by coda"] },
  ]);
});

it("searches terms, aliases and visible project names without changing edit or removal targets", async () => {
  const projectId = projectKey("G:/Projects/clinical-speech-research");
  const first = { term: "Bycoda", aliases: [] };
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationDictionary: [first, { term: "FHIR", aliases: ["fire"], projectId }],
  });
  await render();
  await input("Search dictionary", " fHiR ");
  expect(container.textContent).not.toContain("Bycoda");
  await input("Search dictionary", "FIRE");
  await rowAction("Edit");
  await input("Preferred spelling", "HL7 FHIR");
  await click("Save");
  expect(loadVoiceSettings().dictationDictionary).toEqual([
    first,
    { term: "HL7 FHIR", aliases: ["fire"], projectId },
  ]);
  await input("Search dictionary", "clinical-speech");
  expect(container.textContent).not.toContain("Bycoda");
  await rowAction("Remove");
  await confirmRemoval();
  expect(loadVoiceSettings().dictationDictionary).toEqual([first]);
  expect(container.textContent).toContain("No matches");
  await click("Clear search");
  expect(container.textContent).toContain("Bycoda");
});

it("keeps the draft and refuses to overwrite a shifted entry after a concurrent dictionary change", async () => {
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationDictionary: [
      { term: "FHIR", aliases: ["fire"] },
      { term: "Bycoda", aliases: ["by coda"] },
    ],
  });
  await render();
  await rowAction("Edit", 1);
  await input("Preferred spelling", "Bycoda Workspace");
  await act(async () =>
    saveVoiceSettings({
      ...loadVoiceSettings(),
      dictationDictionary: [{ term: "Bycoda", aliases: ["by coda"] }],
    }),
  );
  await click("Save");
  expect(loadVoiceSettings().dictationDictionary).toEqual([
    { term: "Bycoda", aliases: ["by coda"] },
  ]);
  expect(container.textContent).toContain("The dictionary changed while you were editing.");
  expect(
    [...container.querySelectorAll("input")].some((input) => input.value === "Bycoda Workspace"),
  ).toBe(true);
  await click("Add as new term");
  expect(loadVoiceSettings().dictationDictionary).toEqual([
    { term: "Bycoda", aliases: ["by coda"] },
    { term: "Bycoda Workspace", aliases: ["by coda"] },
  ]);
});

it("retains a new draft if concurrent changes fill the dictionary limit", async () => {
  await render();
  await click("Add term");
  await input("Preferred spelling", "My pending term");
  await act(async () =>
    saveVoiceSettings({
      ...loadVoiceSettings(),
      dictationDictionary: Array.from({ length: 500 }, (_, index) => ({
        term: `ClinicalTerm_${index + 1}`,
        aliases: [],
      })),
    }),
  );
  const save = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Save",
  )!;
  expect(save.getAttribute("aria-disabled")).toBe("true");
  await act(async () => save.click());
  expect(loadVoiceSettings().dictationDictionary).toHaveLength(500);
  expect(
    [...container.querySelectorAll("input")].some((input) => input.value === "My pending term"),
  ).toBe(true);
});

it("rereads storage on save before pending storage events so sibling additions survive, edits conflict, and full/duplicate saves keep draft and stored list", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  function ProductionHarness() {
    const settings = useVoiceSettings();
    return createElement(DictationDictionarySettings, {
      settings,
      change: saveVoiceSettingsPatch,
    });
  }
  const writeSilent = (dictationDictionary: { term: string; aliases: string[] }[]) => {
    localStorage.setItem(
      "bycoda.voice",
      JSON.stringify({ ...loadVoiceSettings(), dictationDictionary }),
    );
  };

  // 1. New term save while a sibling wrote to storage without firing a storage event.
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationDictionary: [{ term: "Existing", aliases: [] }],
  });
  await act(async () => root!.render(createElement(ProductionHarness)));
  await click("Add term");
  await input("Preferred spelling", "Mine");
  writeSilent([
    { term: "Existing", aliases: [] },
    { term: "Sibling", aliases: [] },
  ]);
  await click("Save");
  expect(loadVoiceSettings().dictationDictionary).toEqual([
    { term: "Existing", aliases: [] },
    { term: "Sibling", aliases: [] },
    { term: "Mine", aliases: [] },
  ]);

  // 2. Edit save conflicts against an unnotified storage change, then Add as new term appends to latest storage.
  await rowAction("Edit", 0);
  await input("Preferred spelling", "Existing Edited");
  writeSilent([
    { term: "Existing", aliases: [] },
    { term: "Sibling", aliases: [] },
    { term: "Mine", aliases: [] },
    { term: "Sibling2", aliases: [] },
  ]);
  await click("Save");
  expect(container.textContent).toContain("The dictionary changed while you were editing.");
  expect(loadVoiceSettings().dictationDictionary.map((e) => e.term)).toEqual([
    "Existing",
    "Sibling",
    "Mine",
    "Sibling2",
  ]);
  writeSilent([
    { term: "Existing", aliases: [] },
    { term: "Sibling", aliases: [] },
    { term: "Mine", aliases: [] },
    { term: "Sibling2", aliases: [] },
    { term: "Sibling3", aliases: [] },
  ]);
  await click("Add as new term");
  expect(loadVoiceSettings().dictationDictionary.map((e) => e.term)).toEqual([
    "Existing",
    "Sibling",
    "Mine",
    "Sibling2",
    "Sibling3",
    "Existing Edited",
  ]);

  // 3. Duplicate added silently in storage rejects Save and preserves both draft and stored list.
  await click("Add term");
  await input("Preferred spelling", "DupTerm");
  const beforeDup = [...loadVoiceSettings().dictationDictionary, { term: "dupterm", aliases: [] }];
  writeSilent(beforeDup);
  await click("Save");
  expect(loadVoiceSettings().dictationDictionary).toEqual(beforeDup);
  expect([...container.querySelectorAll("input")].some((i) => i.value === "DupTerm")).toBe(true);
  expect(container.textContent).toContain("This term is already saved in this scope.");
  await click("Cancel");

  // 4. Dictionary filled silently to 500 entries rejects Save and preserves both draft and stored list.
  await click("Add term");
  await input("Preferred spelling", "OverflowTerm");
  const fullList = Array.from({ length: 500 }, (_, index) => ({
    term: `LimitTerm_${index + 1}`,
    aliases: [],
  }));
  writeSilent(fullList);
  await click("Save");
  expect(loadVoiceSettings().dictationDictionary).toEqual(fullList);
  expect([...container.querySelectorAll("input")].some((i) => i.value === "OverflowTerm")).toBe(
    true,
  );
  expect(container.textContent).toContain("The dictionary is full at 500 terms.");
});

it("aborts save without wiping stored entries when reading storage throws before save", async () => {
  const existing = [
    { term: "FHIR", aliases: ["fire"] },
    { term: "Bycoda", aliases: ["by coda"] },
  ];
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationDictionary: existing,
  });
  await render();
  await click("Add term");
  await input("Preferred spelling", "NewTerm");

  const originalGetItem = localStorage.getItem.bind(localStorage);
  let failedOnce = false;
  vi.spyOn(localStorage, "getItem").mockImplementation((key: string) => {
    if (!failedOnce && key === "bycoda.voice") {
      failedOnce = true;
      throw new Error("Storage read error");
    }
    return originalGetItem(key);
  });

  await click("Save");
  expect(failedOnce).toBe(true);
  expect(loadVoiceSettings().dictationDictionary).toEqual(existing);
  expect([...container.querySelectorAll("input")].some((i) => i.value === "NewTerm")).toBe(true);
  expect(container.textContent).toContain("The term could not be saved. Your draft is kept.");
});

it("retains existing aliases, scope and conflict baseline across navigation; Cancel clears retained state", async () => {
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationDictionary: [{ term: "FHIR", aliases: ["fire"], projectId: "old/project" }],
  });
  await render();
  await rowAction("Edit");
  await input("Preferred spelling", "HL7 FHIR");
  await act(async () => root!.render(null));
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationDictionary: [{ term: "External", aliases: [] }],
  });
  function Harness() {
    return createElement(DictationDictionarySettings, {
      settings: loadVoiceSettings(),
      change: (patch) => saveVoiceSettings({ ...loadVoiceSettings(), ...patch }),
    });
  }
  await act(async () => root!.render(createElement(Harness)));
  expect([...container.querySelectorAll("input")].some((input) => input.value === "HL7 FHIR")).toBe(
    true,
  );
  expect(container.textContent).toContain("fire");
  expect(container.textContent).toContain("Dictionary scopeproject");
  await click("Save");
  expect(container.textContent).toContain("dictionary changed");
  expect(loadVoiceSettings().dictationDictionary[0].term).toBe("External");
  await click("Cancel");
  await act(async () => root!.render(null));
  await act(async () => root!.render(createElement(Harness)));
  expect([...container.querySelectorAll("input")].some((input) => input.value === "HL7 FHIR")).toBe(
    false,
  );
});

it("reports failed removal beside saved terms and preserves entry until retry", async () => {
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationDictionary: [{ term: "Kept", aliases: [] }],
  });
  await render();
  vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {
    throw new Error("QuotaExceededError");
  });
  await rowAction("Remove");
  await confirmRemoval();
  expect(loadVoiceSettings().dictationDictionary[0].term).toBe("Kept");
  expect(container.textContent).toContain("could not be removed");
  await rowAction("Remove");
  await confirmRemoval();
  expect(loadVoiceSettings().dictationDictionary).toEqual([]);
});

function buttonNamed(text: string) {
  return [...container.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === text,
  )!;
}

it("explains the 500-term ceiling beside the list and disables Add term only at the limit", async () => {
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationDictionary: Array.from({ length: 500 }, (_, index) => ({
      term: `ClinicalTerm_${index + 1}`,
      aliases: [],
    })),
  });
  await render();
  expect(container.textContent).toContain("The dictionary is full at 500 terms.");
  expect(buttonNamed("Add term").getAttribute("aria-disabled")).toBe("true");
});

it("blocks a repeated term in the same scope before saving and keeps the draft", async () => {
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationDictionary: [{ term: "Bycoda", aliases: [] }],
  });
  await render();
  await click("Add term");
  await input("Preferred spelling", " bycoda ");
  expect(container.textContent).toContain("This term is already saved in this scope.");
  expect(buttonNamed("Save").getAttribute("aria-disabled")).toBe("true");
  await input("Preferred spelling", "Bycoda Workspace");
  expect(container.textContent).not.toContain("This term is already saved in this scope.");
  await click("Save");
  expect(loadVoiceSettings().dictationDictionary).toEqual([
    { term: "Bycoda", aliases: [] },
    { term: "Bycoda Workspace", aliases: [] },
  ]);
});

it("lets an entry keep its own spelling when edited without a duplicate elsewhere", async () => {
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationDictionary: [
      { term: "Bycoda", aliases: ["by coda"] },
      { term: "FHIR", aliases: [] },
    ],
  });
  await render();
  await rowAction("Edit");
  expect(container.textContent).not.toContain("This term is already saved in this scope.");
  await click("Save");
  expect(loadVoiceSettings().dictationDictionary).toEqual([
    { term: "Bycoda", aliases: ["by coda"] },
    { term: "FHIR", aliases: [] },
  ]);
});

it("keeps legacy duplicates in different scopes as separate rows", async () => {
  const projectId = projectKey("G:/Projects/clinical-speech-research");
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationDictionary: [
      { term: "Bycoda", aliases: [] },
      { term: "Bycoda", aliases: [], projectId },
    ],
  });
  await render();
  expect(container.querySelectorAll("[data-collection-key]")).toHaveLength(2);
  expect(
    [...container.querySelectorAll("button")].filter((button) =>
      button.getAttribute("aria-label")?.startsWith("Edit "),
    ),
  ).toHaveLength(2);
});

it("mounts a bounded window of a long dictionary instead of every row", async () => {
  // happy-dom has no layout: give the virtualized list a viewport and row heights.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute("data-index") ? 64 : 480;
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationDictionary: Array.from({ length: 200 }, (_, index) => ({
      term: `Term_${index + 1}`,
      aliases: [],
    })),
  });
  await render();
  const mounted = container.querySelectorAll("[data-collection-key]").length;
  expect(mounted).toBeGreaterThan(0);
  expect(mounted).toBeLessThan(200);
});

it("names no project of a hidden group as a scope", async () => {
  await rememberProject("/work/secret");
  saveProjectGroups([{ id: "hidden", name: "Hidden", collapsed: false }]);
  saveProjectGroupAssignments({ "/work/secret": "hidden" });
  await hideGroup("hidden");
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationDictionary: [{ term: "FHIR", aliases: [], projectId: projectKey("/work/secret") }],
  });
  await render();
  expect(container.textContent).toContain("Unavailable");
  await rowAction("Edit");
  expect(document.body.textContent).not.toContain("secret");
  await act(async () => void (await restoreHiddenGroup("hidden")));
  expect(document.body.textContent).toContain("secret");
});
