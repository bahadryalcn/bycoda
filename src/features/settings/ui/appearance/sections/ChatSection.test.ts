// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { FILE_REF_KINDS } from "../../../../../shared/lib/fileReferenceKind";
import { settingDomId } from "../../../../../shared/ui/settings";
import {
  acceptAppearanceStorageChange,
  registerAppearanceSaveFailure,
} from "../../../model/appearancePersistence";
import {
  APPEARANCE_DEFAULTS,
  FILE_TONE_FIELDS,
  type AppearancePreferences,
} from "../../../model/appearancePreferences";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { ChatSection } from "./ChatSection";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const container = document.createElement("div");
document.body.append(container);
const root = createRoot(container);

function render(changes: Partial<AppearancePreferences> = {}) {
  const preferences = { ...APPEARANCE_DEFAULTS, ...changes };
  const onPreferences = vi.fn();
  const appearance = { preferences, onPreferences } as unknown as AppearanceSettings;
  act(() => root.render(createElement(ChatSection, { appearance })));
  return { onPreferences, preferences };
}

const groups = () => Array.from(container.querySelectorAll(".settings-group"));
const groupTitle = (group: Element) => group.querySelector(".settings-section-title")?.textContent;
const toneCells = () =>
  FILE_REF_KINDS.map((kind) => {
    const id = `file-tone-${kind}`;
    const cell = document.getElementById(settingDomId(id))!;
    expect(cell.getAttribute("data-setting-id")).toBe(id);
    return cell;
  });

afterEach(() => {
  act(() => root.render(null));
  acceptAppearanceStorageChange("chat-preference-test");
});

it("renders four groups beside the balanced transcript preview without a feedback strip at rest", () => {
  render();
  expect(container.querySelectorAll(".settings-group-feedback")).toHaveLength(0);
  expect(groups().map(groupTitle)).toEqual([
    "Reading surface",
    "Text and messages",
    "File references",
    "Layout",
  ]);
  const layout = container.querySelector('[data-preview-width="balanced"]')!;
  expect(Array.from(layout.querySelectorAll(".settings-group"))).toEqual(groups());
  expect(
    layout.querySelector("[data-appearance-preview-dock] [data-transcript-preview]"),
  ).not.toBeNull();
});

it("shows and retries an appearance preference write failure below the groups", () => {
  render();
  const retry = vi.fn(() => true);
  act(() =>
    registerAppearanceSaveFailure({
      key: "chat-preference-test",
      settingId: "appearance-preferences",
      applied: true,
      value: "{}",
      notify: vi.fn(),
      retry,
    }),
  );
  const button = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent === "Retry save",
  )!;
  expect(button.closest(".settings-group")).toBeNull();
  act(() => button.click());
  expect(retry).toHaveBeenCalledOnce();
});

it("leaves a dirty preference draft to the page-level message", () => {
  const appearance = {
    preferences: APPEARANCE_DEFAULTS,
    preferencesDirty: true,
    onPreferences: vi.fn(),
  } as unknown as AppearanceSettings;
  act(() => root.render(createElement(ChatSection, { appearance })));
  act(() =>
    registerAppearanceSaveFailure({
      key: "chat-preference-test",
      settingId: "appearance-preferences",
      applied: false,
      value: null,
      notify: vi.fn(),
    }),
  );
  expect(container.textContent).not.toContain("Retry save");
});

it("keeps all eight file-tone search targets in a single stacked row and disables them in Plain", () => {
  render({ transcriptFileRefs: "colored" });
  const cells = toneCells();
  const row = cells[0]!.closest("[data-stacked]");
  expect(row).not.toBeNull();
  expect(cells.every((cell) => cell.closest("[data-stacked]") === row)).toBe(true);
  expect(cells[0]!.parentElement?.hasAttribute("data-disabled")).toBe(false);
  for (const cell of cells) {
    expect(cell.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')?.disabled).toBe(
      false,
    );
  }
  render({ transcriptFileRefs: "plain" });
  const plainCells = toneCells();
  expect(plainCells[0]!.parentElement?.hasAttribute("data-disabled")).toBe(true);
  for (const cell of plainCells) {
    expect(cell.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')?.disabled).toBe(
      true,
    );
  }
});

it("keeps the preview backdrop toggle independent of the file reference style", () => {
  const { onPreferences } = render({ transcriptFileRefs: "colored" });
  const dock = container.querySelector("[data-appearance-preview-dock]")!;
  const preview = dock.querySelector("[data-transcript-preview]")!;
  const mode = (label: string) =>
    Array.from(dock.querySelectorAll<HTMLButtonElement>('[role="radio"]')).find(
      (button) => button.textContent === label,
    )!;

  expect(preview.hasAttribute("data-transcript-art")).toBe(true);
  act(() => mode("Plain").click());
  expect(preview.hasAttribute("data-transcript-art")).toBe(false);
  expect(preview.getAttribute("data-file-refs")).toBe("colored");
  act(() => mode("Background").click());
  expect(preview.hasAttribute("data-transcript-art")).toBe(true);
  expect(onPreferences).not.toHaveBeenCalled();
});

const resetCases = [
  [
    "Reading surface",
    ["transcriptSurface", "transcriptSurfaceOpacity", "transcriptSurfaceBlur", "messageColor"],
  ],
  [
    "Text and messages",
    [
      "userMessageOpacity",
      "transcriptBodyInk",
      "transcriptLetterSpacing",
      "transcriptLineSpacing",
      "transcriptChromeInk",
      "transcriptCards",
      "transcriptActions",
    ],
  ],
  [
    "File references",
    ["transcriptFileRefs", ...FILE_REF_KINDS.map((kind) => FILE_TONE_FIELDS[kind])],
  ],
] as const;

it.each(resetCases)("resets only the fields in %s with one write", (title, fields) => {
  const { onPreferences, preferences } = render({
    transcriptSurface: "column",
    transcriptSurfaceOpacity: 55,
    transcriptSurfaceBlur: 12,
    messageColor: "neutral",
    userMessageOpacity: 64,
    transcriptBodyInk: 100,
    transcriptLetterSpacing: 5,
    transcriptLineSpacing: 3,
    transcriptChromeInk: 90,
    transcriptCards: "solid",
    transcriptActions: "always",
    transcriptFileRefs: "colored",
    ...Object.fromEntries(FILE_REF_KINDS.map((kind) => [FILE_TONE_FIELDS[kind], "accent"])),
    chatWidth: "wide",
  });
  const group = groups().find((candidate) => groupTitle(candidate) === title)!;
  const reset = group.querySelector<HTMLButtonElement>(
    '.settings-group-heading [aria-label="Restore default"]',
  )!;
  act(() => reset.click());
  expect(onPreferences).toHaveBeenCalledExactlyOnceWith({
    ...preferences,
    ...Object.fromEntries(fields.map((field) => [field, APPEARANCE_DEFAULTS[field]])),
  });
});
