// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { APPEARANCE_DEFAULTS } from "../../../model/appearancePreferences";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { WORKSPACE_BACKGROUND_DEFAULT } from "../../../model/workspaceBackground";
import { GradientStrip } from "../controls/GradientStrip";
import { generatorSession } from "../controls/themeGeneratorSession";
import { BackgroundSection, ChatBackgroundCard } from "./BackgroundSection";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => path,
  invoke: vi.fn(async () => []),
  isTauri: () => false,
}));
vi.mock("../controls/BackgroundLibrary", () => ({ BackgroundLibrary: () => null }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
afterEach(() => act(() => root.render(null)));

it("offers exactly one file chooser when no background is set", async () => {
  const choose = vi.fn(async () => "/next.png");
  const appearance = {
    preferences: APPEARANCE_DEFAULTS,
    chatBackgroundPath: null,
    chatBackgroundBlur: 0,
    chatBackgroundEmptyOpacity: 0.3,
    chatBackgroundSessionOpacity: 0.1,
    onChooseChatBackground: choose,
  } as unknown as AppearanceSettings;
  act(() => root.render(createElement(ChatBackgroundCard, { appearance })));
  const buttons = [...host.querySelectorAll("button")].filter(
    (button) =>
      (button.getAttribute("aria-label") ?? button.textContent?.trim()) === "Choose background",
  );
  expect(buttons).toHaveLength(1);
  await act(async () => buttons[0].click());
  expect(choose).toHaveBeenCalledOnce();
});

it.each([
  ["solid", 1],
  ["linear", 3],
  ["radial", 3],
  ["mesh", 3],
] as const)("shows the editable color stops for %s backgrounds", async (style, count) => {
  await act(() =>
    root.render(
      createElement(GradientStrip, {
        value: {
          ...WORKSPACE_BACKGROUND_DEFAULT,
          style,
          colors: ["#1a2b3c", "#000000", "#12abef"],
        },
        onChange: vi.fn(),
      }),
    ),
  );
  const chips = [...host.querySelectorAll('button[data-button-variant="chip"]')];
  expect(chips).toHaveLength(count);
  expect(chips[0].getAttribute("aria-label")).toBe("Color 1");
  expect(chips[0].textContent).toContain("#1A2B3C");
  expect(Boolean(host.querySelector('[role="slider"][aria-valuetext="135°"]'))).toBe(
    style === "linear",
  );
});

it("previews image blur during a drag and saves only on release", async () => {
  const save = vi.fn();
  const appearance = {
    preferences: APPEARANCE_DEFAULTS,
    chatBackgroundPath: "/fixture.png",
    chatBackgroundBlur: 0,
    chatBackgroundEmptyOpacity: 0.3,
    chatBackgroundSessionOpacity: 0.1,
    chatBackgroundScope: "empty",
    newThreadBackgroundEffect: "none",
    onChatBackgroundBlur: save,
  } as unknown as AppearanceSettings;
  await act(async () => root.render(createElement(ChatBackgroundCard, { appearance })));
  // The blur slider is the only one reading in px; the visibility sliders read in %.
  const slider = host.querySelector<HTMLElement>('[role="slider"][aria-valuetext="0px"]')!;
  const thumbs = slider.parentElement!.parentElement!;
  const control = thumbs.parentElement!;
  const track = control.firstElementChild!;
  track.getBoundingClientRect = () => new DOMRect(0, 0, 100, 10);
  const pointer = (type: string, clientX: number) =>
    track.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, clientX }));
  try {
    act(() => void pointer("pointerdown", 50));
    expect(save).not.toHaveBeenCalled();
    expect(document.documentElement.style.getPropertyValue("--chat-background-blur")).toBe("20px");
    act(() => void pointer("pointerup", 50));
    expect(save).toHaveBeenCalledExactlyOnceWith(20);
  } finally {
    document.documentElement.style.removeProperty("--chat-background-blur");
    document.documentElement.classList.remove("chat-background-blurred");
  }
});

it.each(["Replace", "Remove", "Reset background settings"])(
  "revokes old generated-image intent on %s",
  async (label) => {
    const choose = vi.fn(async () => "/next.png");
    const remove = vi.fn(async () => {});
    const appearance = {
      preferences: APPEARANCE_DEFAULTS,
      chatBackgroundPath: "/fixture.png",
      chatBackgroundEmptyOpacity: 0.3,
      chatBackgroundSessionOpacity: 0.1,
      chatBackgroundScope: "global",
      chatBackgroundBlur: 0,
      newThreadBackgroundEffect: "none",
      chatBackgroundBusy: false,
      onChooseChatBackground: choose,
      onClearChatBackground: remove,
      onChatBackgroundEmptyOpacity: vi.fn(),
      onChatBackgroundSessionOpacity: vi.fn(),
      onPreferences: vi.fn(),
      onChatBackgroundScope: vi.fn(),
      onChatBackgroundBlur: vi.fn(),
      onNewThreadBackgroundEffect: vi.fn(),
    } as unknown as AppearanceSettings;
    generatorSession.select(1);
    act(() => root.render(createElement(ChatBackgroundCard, { appearance })));
    const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (entry) => entry.getAttribute("aria-label") === label || entry.textContent === label,
    );
    expect(button, label).toBeDefined();
    await act(async () => button!.click());
    expect(generatorSession.selected()).toBeNull();
    if (label === "Replace") expect(choose).toHaveBeenCalledOnce();
    if (label === "Remove") expect(remove).toHaveBeenCalledOnce();
  },
);

it("uses the layer switches for on/off without repeating Off, None or On beside them", async () => {
  const appearance = {
    preferences: APPEARANCE_DEFAULTS,
    windowGlass: false,
    bodyGlass: false,
    opacity: 0.75,
    mainOpacity: 0.5,
    blur: 8,
    chatBackgroundPath: null,
    chatBackgroundBlur: 0,
    chatBackgroundEmptyOpacity: 0.3,
    chatBackgroundSessionOpacity: 0.1,
    chatBackgroundScope: "empty",
    newThreadBackgroundEffect: "none",
    onWindowGlass: vi.fn(),
    onBodyGlass: vi.fn(),
    onOpacity: vi.fn(),
    onMainOpacity: vi.fn(),
    onBlur: vi.fn(),
    onChooseChatBackground: vi.fn(async () => null),
    onClearChatBackground: vi.fn(async () => {}),
    onChatBackgroundEmptyOpacity: vi.fn(),
    onChatBackgroundSessionOpacity: vi.fn(),
    onPreferences: vi.fn(),
    onChatBackgroundScope: vi.fn(),
    onChatBackgroundBlur: vi.fn(),
    onNewThreadBackgroundEffect: vi.fn(),
  } as unknown as AppearanceSettings;
  await act(async () => root.render(createElement(BackgroundSection, { appearance })));
  const rows = [...host.querySelectorAll("ul > li")];
  // The chat background has nothing to switch; the other three layers do.
  expect(
    rows.map((row) => row.querySelectorAll(':scope > div > span [role="switch"]').length),
  ).toEqual([1, 0, 1, 1]);
  const rowButtons = rows.map((row) => row.querySelector("button")?.textContent ?? "");
  for (const text of rowButtons) {
    expect(text).not.toMatch(/\b(Off|None|On)\b/);
  }
  const liveRadios = host.querySelectorAll('[aria-label="Live background scene"] [role="radio"]');
  expect([...liveRadios].some((radio) => radio.getAttribute("aria-label") === "None")).toBe(false);
});
