// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SCHEME_CHANGE_EVENT } from "../../features/settings/model/appearance";
import { getLanguagePreference, languageReady, setLanguagePreference } from "../../shared/i18n";
import {
  BOOT_HOST_NOTICE_DELAY_MS,
  ensureBootLocalHost,
  resetBootHostWaitForTests,
} from "../model/bootLocalHost";
import { BOOT_SLOW_AFTER_MS, BootLoading } from "./BootLoading";

let container: HTMLElement;
let root: Root;

beforeEach(async () => {
  await languageReady;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  resetBootHostWaitForTests();
  delete (window as { __bootLogo?: string }).__bootLogo;
  delete (window as { __bootWordmark?: string }).__bootWordmark;
  localStorage.removeItem("bycoda.colorScheme");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function renderLoading(onRetry = vi.fn()) {
  act(() => root.render(createElement(BootLoading, { onRetry })));
  return onRetry;
}

it("shows only the logo on a normal boot, with no Retry and no live region", () => {
  vi.useFakeTimers();
  renderLoading();
  expect(container.querySelector("img")).not.toBeNull();
  expect(container.querySelector("button")).toBeNull();
  expect(container.querySelector("[role=status]")).toBeNull();
  expect(container.textContent).toBe("");
  act(() => vi.advanceTimersByTime(BOOT_SLOW_AFTER_MS - 1));
  expect(container.querySelector("button")).toBeNull();
});

it("matches the current theme when it differs from the initial HTML splash", () => {
  localStorage.setItem("bycoda.colorScheme", "light");
  (window as { __bootLogo?: string }).__bootLogo = "/brand/bycoda/mark-tea-red-loading.svg";
  (window as { __bootWordmark?: string }).__bootWordmark = "/brand/bycoda/wordmark-white.svg";
  renderLoading();
  const [logo, wordmark] = container.querySelectorAll("img");
  expect(logo!.getAttribute("src")).toBe("/brand/bycoda/mark-tea-red-loading-light.svg");
  expect(wordmark!.getAttribute("src")).toBe("/brand/bycoda/wordmark-full-dark.svg");

  act(() => window.dispatchEvent(new CustomEvent(SCHEME_CHANGE_EVENT, { detail: "dark" })));
  expect(logo!.getAttribute("src")).toBe("/brand/bycoda/mark-tea-red-loading.svg");
  expect(wordmark!.getAttribute("src")).toBe("/brand/bycoda/wordmark-white.svg");
});

it("offers Retry below an unmoved logo once the boot is slow, outside the live region", () => {
  vi.useFakeTimers();
  const retry = renderLoading();
  const logo = container.querySelector("img")!;
  act(() => vi.advanceTimersByTime(BOOT_SLOW_AFTER_MS));
  expect(container.querySelector("img")).toBe(logo);
  const status = container.querySelector("[role=status]")!;
  expect(status.textContent).toContain("Restoring your workspace and saved drafts…");
  expect(status.querySelector("button")).toBeNull();
  expect(container.querySelector("[aria-live]")).toBeNull();
  const button = container.querySelector("button")!;
  expect(button.textContent).toBe("Reload");
  act(() => button.click());
  expect(retry).toHaveBeenCalledOnce();
});

it("updates the mounted restore shell when the language catalog changes", async () => {
  const original = getLanguagePreference();
  vi.useFakeTimers();
  try {
    await setLanguagePreference("en");
    renderLoading();
    act(() => vi.advanceTimersByTime(BOOT_SLOW_AFTER_MS));
    const button = container.querySelector("button")!;
    expect(button.textContent).toBe("Reload");
    expect(container.textContent).toContain("Restoring your workspace and saved drafts…");
    vi.useRealTimers();
    await act(async () => setLanguagePreference("tr"));
    expect(container.querySelector("button")).toBe(button);
    expect(button.textContent).toBe("Yeniden yükle");
    expect(container.textContent).toContain(
      "Çalışma alanınız ve kayıtlı taslaklarınız geri yükleniyor…",
    );
  } finally {
    await setLanguagePreference(original);
  }
});

it("shows local Host startup progress before the slow threshold and offers Continue once slow", async () => {
  vi.useFakeTimers();
  let releaseSleep!: () => void;
  const waiting = ensureBootLocalHost({
    isDesktop: () => true,
    connect: async () => {
      throw new Error("unavailable");
    },
    readStatus: async () => ({ state: "starting" }),
    readBundleStatus: async () => null,
    start: async () => {},
    now: () => 0,
    sleep: () =>
      new Promise<void>((resolve) => {
        releaseSleep = resolve;
      }),
  });
  renderLoading();
  await act(async () => {
    await Promise.resolve();
  });
  await act(async () => {
    vi.advanceTimersByTime(BOOT_HOST_NOTICE_DELAY_MS);
  });
  expect(container.querySelector("[role=status]")?.textContent).toContain("Starting bycoda…");
  expect(container.querySelector("button")).toBeNull();

  await act(async () => {
    vi.advanceTimersByTime(BOOT_SLOW_AFTER_MS);
  });
  const buttons = [...container.querySelectorAll("button")];
  expect(buttons.map((button) => button.textContent)).toEqual(["Reload", "Continue"]);
  await act(async () => {
    buttons[1]!.click();
    releaseSleep?.();
    await waiting;
  });
});

it("offers Retry, Continue and error details when local Host startup fails", async () => {
  const waiting = ensureBootLocalHost({
    isDesktop: () => true,
    connect: async () => {
      throw new Error("unavailable");
    },
    readStatus: async () => ({ state: "stopped" }),
    readBundleStatus: async () => null,
    start: async () => {
      throw new Error("Port 3776 is already in use.");
    },
    now: () => 0,
    sleep: async () => {},
  });
  await act(async () => {
    renderLoading();
    await Promise.resolve();
  });
  await vi.waitFor(() =>
    expect(container.querySelector("[role=alert]")?.textContent).toContain(
      "Could not start bycoda.",
    ),
  );
  const buttons = [...container.querySelectorAll("button")].map((button) => button.textContent);
  expect(buttons).toContain("Retry");
  expect(buttons).toContain("Continue");
  const continueButton = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Continue",
  )!;
  await act(async () => {
    continueButton.click();
    await waiting;
  });
});
