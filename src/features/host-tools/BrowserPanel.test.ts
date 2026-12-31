// @vitest-environment happy-dom
import { act, Activity, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { BrowserPanel } from "./BrowserPanel";
import { shownImage, trackObjectUrls } from "../../shared/lib/imageBlob.test-support";
import { toolPreferences } from "./model/toolPreferences";
import { EmbeddedBrowserSurface } from "./ui/EmbeddedBrowserSurface";
import { Modal } from "../../shared/ui/Modal";
import { Popover } from "../../shared/ui/Popover";
import { listenWindowAsync } from "../../platform/tauri/listenWindow";
import {
  hostFeatureRequest,
  hostToolRequest,
  hostToolSupports,
  openBrowserFrameStream,
} from "../connections/model/hostFeatureClient";

vi.mock("../connections/model/hostFeatureClient", () => ({
  hostFeatureRequest: vi.fn(),
  hostToolRequest: vi.fn(),
  hostToolSupports: vi.fn().mockResolvedValue(false),
  openBrowserFrameStream: vi.fn().mockRejectedValue(new Error("Binary frames unavailable")),
  embeddedBrowserScope: vi.fn(async () => ({ machineId: "m", environmentId: "e" })),
}));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(),
  isTauri: vi.fn(),
}));
vi.mock("../../platform/tauri/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/tauri/platform")>()),
  IS_WIN: true,
}));
vi.mock("../../platform/tauri/listenWindow", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/tauri/listenWindow")>()),
  listenWindowAsync: vi.fn().mockResolvedValue(() => {}),
}));
vi.mock("../../shared/lib/imageBlob", async () => {
  const { readableImageBlob } = await import("../../shared/lib/imageBlob.test-support");
  return readableImageBlob;
});
let heldUrls: Set<string>;
let root: Root;
let container: HTMLDivElement;
const button = (text: string) =>
  [...document.body.querySelectorAll("button")].find(
    (node) => node.textContent === text || node.getAttribute("aria-label") === text,
  )!;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  heldUrls = trackObjectUrls();
  vi.mocked(hostFeatureRequest).mockReset();
  vi.mocked(hostToolRequest).mockReset();
  vi.mocked(hostToolSupports).mockReset().mockResolvedValue(false);
  vi.mocked(isTauri).mockReset().mockReturnValue(false);
  vi.mocked(invoke).mockReset().mockResolvedValue(undefined);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
/** The native side: opens any page, agent-capable or not, and accepts every command. */
const nativePages = (answer: Record<string, unknown> = {}) =>
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    const { id, address } = (args ?? {}) as { id: string; address: string };
    if (command === "embedded_browser_open")
      return { id, address, reused: false, agent: false, ...answer };
    if (command === "embedded_browser_location") return "https://example.test/after";
  });
const nativeId = () =>
  (
    vi.mocked(invoke).mock.calls.find(([command]) => command === "embedded_browser_open")![1] as {
      id: string;
    }
  ).id;
const nativeEvent = (name: string, value: unknown) => {
  const listener = vi
    .mocked(listenWindowAsync)
    .mock.calls.findLast(([event]) => event === `embedded-browser-${name}`)![1];
  return act(async () => listener({ payload: [nativeId(), value] } as never));
};
const slotSelector = "[data-embedded-browser]";

it("shows a web address natively, hides it without closing and can open it on the Host", async () => {
  const address = "https://example.test/";
  vi.mocked(isTauri).mockReturnValue(true);
  nativePages();
  vi.mocked(hostFeatureRequest).mockResolvedValue({ open: true, controlling: true, url: address });
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", initialUrl: address })),
  );
  expect(invoke).toHaveBeenCalledWith(
    "embedded_browser_open",
    expect.objectContaining({ address, scope: { machineId: "m", environmentId: "e" } }),
  );
  expect(hostFeatureRequest).not.toHaveBeenCalled();
  const slot = container.querySelector(slotSelector)!;
  vi.spyOn(slot, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 40, 640, 400));
  window.dispatchEvent(new Event("resize"));
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(invoke).toHaveBeenCalledWith("embedded_browser_layout", {
    id: nativeId(),
    bounds: { x: 20, y: 40, width: 640, height: 400 },
  });
  await act(async () =>
    root.render(
      createElement(BrowserPanel, { cwd: "/project", initialUrl: address, active: false }),
    ),
  );
  expect(invoke).toHaveBeenLastCalledWith("embedded_browser_layout", {
    id: nativeId(),
    bounds: null,
  });
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", initialUrl: address })),
  );
  await act(async () => button("Reload").click());
  expect(invoke).toHaveBeenCalledWith("embedded_browser_reload", { id: nativeId() });
  await act(async () => button("Shared bycoda browser").click());
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "/project",
    "browser.shared",
    "browser.open",
    expect.objectContaining({ url: "https://example.test/after" }),
  );
  expect(container.querySelector(slotSelector)).toBeNull();
  expect(invoke).not.toHaveBeenCalledWith("embedded_browser_close", expect.anything());
});

it("delivers the latest native bounds if the slot moves during an in-flight layout", async () => {
  await act(async () =>
    root.render(
      createElement(EmbeddedBrowserSurface, {
        id: "preview",
        visible: true,
        title: "",
        onFailure: vi.fn(),
      }),
    ),
  );
  const slot = container.querySelector(slotSelector)!;
  let release: (() => void) | undefined;
  vi.mocked(invoke).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const rect = vi
    .spyOn(slot, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(10, 20, 320, 200));
  window.dispatchEvent(new Event("resize"));
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(release).toBeTypeOf("function");
  rect.mockReturnValue(new DOMRect(40, 20, 320, 200));
  window.dispatchEvent(new Event("resize"));
  await act(async () => vi.advanceTimersByTimeAsync(100));
  await act(async () => release!());
  expect(invoke).toHaveBeenLastCalledWith("embedded_browser_layout", {
    id: "preview",
    bounds: { x: 40, y: 20, width: 320, height: 200 },
  });
});

it("keeps a draft conversation's page and offers control once an agent can use it", async () => {
  vi.mocked(isTauri).mockReturnValue(true);
  nativePages();
  vi.mocked(hostFeatureRequest).mockRejectedValue(new Error("Session not found on this machine"));
  const draft = { cwd: "/project", sessionId: "draft" };
  await act(async () =>
    root.render(createElement(BrowserPanel, { ...draft, initialUrl: "https://example.test/" })),
  );
  await act(async () => root.render(null));
  nativePages({ reused: true });
  await act(async () => root.render(createElement(BrowserPanel, draft)));
  expect(container.querySelector(slotSelector)).not.toBeNull();
  expect(container.textContent).not.toContain("Session not found");
  expect(container.querySelector<HTMLInputElement>("[aria-label='Website address']")!.value).toBe(
    "https://example.test/",
  );
  const page = vi
    .mocked(invoke)
    .mock.calls.findLast(([command]) => command === "embedded_browser_open")![1] as { id: string };
  vi.mocked(hostFeatureRequest).mockResolvedValue({
    open: true,
    controlling: false,
    url: "https://example.test/",
    embeddedId: page.id,
    heldBy: { kind: "session", sessionId: "draft" },
  });
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(button("Take control")).toBeTruthy();
});

it("shows the native page inside a floating panel and hides it only under a dialog", async () => {
  const surface = createElement(EmbeddedBrowserSurface, {
    id: "preview",
    visible: true,
    title: "",
    onFailure: vi.fn(),
  });
  const show = (dialog: boolean) =>
    act(async () => {
      root.render(
        createElement(Modal, {
          title: "Tools",
          onClose: vi.fn(),
          children: createElement(
            Fragment,
            null,
            surface,
            dialog &&
              createElement(Modal, {
                title: "Question",
                onClose: vi.fn(),
                children: "Sure?",
              }),
          ),
        }),
      );
      await vi.advanceTimersByTimeAsync(100);
    });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(10, 20, 320, 200),
  );
  const shown = { id: "preview", bounds: { x: 10, y: 20, width: 320, height: 200 } };
  await show(false);
  expect(invoke).toHaveBeenLastCalledWith("embedded_browser_layout", shown);
  await show(true);
  expect(invoke).toHaveBeenLastCalledWith("embedded_browser_layout", {
    id: "preview",
    bounds: null,
  });
  await show(false);
  expect(invoke).toHaveBeenLastCalledWith("embedded_browser_layout", shown);
});

it("keeps the native page while a menu is open beside it and hides it once the menu covers it", async () => {
  let menuLeft = 40;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.matches(slotSelector)
      ? new DOMRect(400, 20, 320, 200)
      : new DOMRect(menuLeft, 60, 200, 30);
  });
  const show = (menu: boolean) =>
    act(async () => {
      root.render(
        createElement(
          Fragment,
          null,
          createElement(EmbeddedBrowserSurface, {
            id: "preview",
            visible: true,
            title: "",
            onFailure: vi.fn(),
          }),
          menu &&
            createElement(Popover, {
              anchor: new DOMRect(menuLeft, 100, 10, 10),
              onDismiss: vi.fn(),
              children: "Copy",
            }),
        ),
      );
      await vi.advanceTimersByTimeAsync(100);
    });
  const shown = { id: "preview", bounds: { x: 400, y: 20, width: 320, height: 200 } };
  const hidden = { id: "preview", bounds: null };
  await show(false);
  await show(true);
  expect(invoke).toHaveBeenLastCalledWith("embedded_browser_layout", shown);
  expect(invoke).not.toHaveBeenCalledWith("embedded_browser_layout", hidden);
  menuLeft = 300;
  await show(true);
  expect(invoke).toHaveBeenLastCalledWith("embedded_browser_layout", hidden);
  menuLeft = 40;
  await show(true);
  expect(invoke).toHaveBeenLastCalledWith("embedded_browser_layout", shown);
  menuLeft = 300;
  await show(true);
  await show(false);
  expect(invoke).toHaveBeenLastCalledWith("embedded_browser_layout", shown);
});

it("keeps a page visible when its panel moves while a layout is in flight", async () => {
  const surface = (key: string) =>
    createElement(EmbeddedBrowserSurface, {
      key,
      id: "preview",
      visible: true,
      title: "",
      onFailure: vi.fn(),
    });
  let release!: () => void;
  vi.mocked(invoke).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(10, 20, 320, 200),
  );
  await act(async () => root.render(surface("floating")));
  await act(async () => root.render(surface("docked")));
  await act(async () => release());
  expect(invoke).toHaveBeenLastCalledWith("embedded_browser_layout", {
    id: "preview",
    bounds: { x: 10, y: 20, width: 320, height: 200 },
  });
  await act(async () => root.render(null));
  expect(invoke).toHaveBeenLastCalledWith("embedded_browser_layout", {
    id: "preview",
    bounds: null,
  });
});

it("falls back to the Host stream when the native page cannot open", async () => {
  const address = "http://localhost:3000/";
  vi.mocked(isTauri).mockReturnValue(true);
  vi.mocked(invoke).mockRejectedValue("EMBEDDED_FAILED: webview unavailable");
  vi.mocked(hostFeatureRequest).mockResolvedValue({ open: true, controlling: true, url: address });
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", initialUrl: address })),
  );
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "/project",
    "browser.shared",
    "browser.open",
    expect.objectContaining({ url: address }),
  );
  expect(container.querySelector(slotSelector)).toBeNull();
});

it("says so when a page did not load and opens it again on reload", async () => {
  const address = "http://localhost:3000/";
  vi.mocked(isTauri).mockReturnValue(true);
  nativePages();
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", initialUrl: address })),
  );
  const failed = vi
    .mocked(listenWindowAsync)
    .mock.calls.findLast(([event]) => event === "embedded-browser-failed")![1];
  await act(async () => failed({ payload: ["another page", "refused"] } as never));
  expect(container.textContent).not.toContain("This page did not load");
  await nativeEvent("failed", "refused");
  expect(container.textContent).toContain("This page did not load");
  expect(container.querySelector(slotSelector)).not.toBeNull();
  await act(async () => button("Reload").click());
  expect(invoke).toHaveBeenLastCalledWith("embedded_browser_navigate", {
    id: nativeId(),
    address,
  });
});

it("says who holds an agent's page and takes control over from the panel", async () => {
  const address = "https://example.test/";
  vi.mocked(isTauri).mockReturnValue(true);
  nativePages({ agent: true });
  let held = true;
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.claim") held = false;
    return {
      open: true,
      url: address,
      controlling: !held,
      ...(held ? { heldBy: { kind: "session", sessionId: "agent" } } : { leaseId: "lease" }),
    };
  });
  await act(async () =>
    root.render(
      createElement(BrowserPanel, { cwd: "/project", sessionId: "s", initialUrl: address }),
    ),
  );
  expect(container.textContent).toContain("An agent is using this page.");
  expect(button("Back").matches(":disabled, [aria-disabled=true]")).toBe(true);
  await act(async () => button("Take control").click());
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "/project",
    "browser.sessionScopes.v1",
    "browser.claim",
    expect.objectContaining({ takeover: true }),
  );
  expect(container.textContent).not.toContain("An agent is using this page.");
  await act(async () => button("Back").click());
  expect(invoke).toHaveBeenCalledWith("embedded_browser_history", {
    id: nativeId(),
    direction: "back",
  });
});

it("uses the remote Host for its localhost address", async () => {
  const address = "http://localhost:3000/";
  vi.mocked(isTauri).mockReturnValue(true);
  vi.mocked(hostFeatureRequest).mockResolvedValue({ open: true, controlling: true, url: address });
  const cwd = "remote://mac/project";
  await act(async () => root.render(createElement(BrowserPanel, { cwd, initialUrl: address })));
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    cwd,
    "browser.shared",
    "browser.open",
    expect.objectContaining({ url: address }),
  );
  expect(invoke).not.toHaveBeenCalledWith("embedded_browser_open", expect.anything());
});

it("reads the agent's frame once when an empty mounted browser receives a preview", async () => {
  const render = (previewRequestId?: string) =>
    act(async () =>
      root.render(createElement(BrowserPanel, { cwd: "/project", previewRequestId })),
    );
  vi.mocked(hostFeatureRequest).mockResolvedValue({ open: false });
  await render();
  vi.mocked(hostFeatureRequest).mockClear().mockResolvedValue({
    open: true,
    url: "https://example.test",
    controlling: false,
  });
  await render("watch");
  await render("watch");
  expect(vi.mocked(hostFeatureRequest).mock.calls.map((call) => call[2])).toEqual([
    "browser.status",
    "browser.frame",
  ]);
});

it("updates the address after page navigation while preserving an edited address draft", async () => {
  let url = "https://example.test";
  vi.mocked(hostFeatureRequest).mockImplementation(async () => ({
    open: true,
    controlling: false,
    url,
  }));
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  const address = container.querySelector<HTMLInputElement>("input")!;
  url = "https://example.test/next";
  await act(async () => button("Refresh frame").click());
  expect(address.value).toBe(url);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      address,
      "https://draft.test",
    );
    address.dispatchEvent(new Event("input", { bubbles: true }));
    address.dispatchEvent(new Event("change", { bubbles: true }));
  });
  url = "https://example.test/elsewhere";
  await act(async () => button("Refresh frame").click());
  expect(address.value).toBe("https://draft.test");
});
it("takes available control automatically and exposes direct keyboard input", async () => {
  let controlling = false;
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.claim") controlling = true;
    return {
      open: true,
      controlling,
      leaseId: controlling ? "lease" : undefined,
      url: "https://example.test",
      ...(method === "browser.frame" ? { data: "YWJj", mimeType: "image/jpeg" } : {}),
    };
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  await act(async () => vi.advanceTimersByTimeAsync(10));
  const frame = container.querySelector("img")!;
  expect(frame.tabIndex).toBe(0);
  expect(button("Browser controls and setup")).toBeUndefined();
  expect(button("View only")).toBeUndefined();
  await act(async () => {
    frame.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
  });
  expect(vi.mocked(hostFeatureRequest).mock.calls).toContainEqual(
    expect.arrayContaining([
      "browser.input",
      expect.objectContaining({ key: "Enter", leaseId: "lease" }),
    ]),
  );
});
it.each(["resize", "input", "navigation"])(
  "orders late live frames across %s without blocking same-page updates",
  async (operation) => {
    let viewport = { width: 1280, height: 720 };
    let documentId = "before";
    let frames = 0;
    let finishOld!: (value: unknown) => void;
    const snapshot = () => ({
      open: true,
      controlling: true,
      url: "https://example.test",
      leaseId: "lease",
      documentId,
      navigationId: documentId,
      viewport: { ...viewport },
      ...viewport,
      data: documentId,
      mimeType: "image/jpeg",
      frameSequence: frames,
    });
    vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method, params) => {
      if (method === "browser.resize") {
        viewport = { width: Number(params?.width), height: Number(params?.height) };
        documentId = "after";
      }
      if (method === "browser.input" && operation === "navigation") documentId = "after";
      if (method === "browser.frame" && ++frames === 3)
        return new Promise((resolve) => {
          finishOld = resolve;
        });
      return snapshot();
    });
    await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
    const old = { ...snapshot(), data: "live" };
    await act(async () => vi.advanceTimersByTimeAsync(280));
    expect(finishOld).toBeDefined();
    await act(async () => button("Browser viewport").click());
    await act(async () => {
      if (operation === "resize") button("Rotate viewport").click();
      else
        container
          .querySelector("img")!
          .dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "a" }));
    });
    await act(async () => finishOld(old));
    expect(document.body.querySelector<HTMLInputElement>('input[min="240"]')!.value).toBe(
      operation === "resize" ? "720" : "1280",
    );
    expect(container.querySelector("img")?.getAttribute("src")).toContain(
      operation === "input" ? "live" : "after",
    );
  },
);

it("resizes the Host viewport with the current lease and captures the replacement frame", async () => {
  let viewport = { width: 1280, height: 720 };
  let documentId = "before";
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method, params) => {
    if (method === "browser.resize") {
      viewport = { width: Number(params?.width), height: Number(params?.height) };
      documentId = "after";
    }
    return {
      open: true,
      controlling: true,
      url: "https://example.test",
      leaseId: "lease",
      documentId,
      navigationId: documentId,
      viewport,
      ...(method === "browser.frame" ? { data: "YWJj", mimeType: "image/jpeg", ...viewport } : {}),
    };
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  await act(async () => button("Browser viewport").click());
  await act(async () => button("Rotate viewport").click());
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "/project",
    "browser.shared",
    "browser.resize",
    expect.objectContaining({ width: 720, height: 1280, leaseId: "lease" }),
  );
  const calls = vi.mocked(hostFeatureRequest).mock.calls.map((call) => call[2]);
  expect(calls.slice(-2)).toEqual(["browser.resize", "browser.frame"]);
  expect(container.querySelector("img")).not.toBeNull();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const dialogSnapshot = (extra: Record<string, unknown> = {}) => ({
  open: true,
  controlling: true,
  url: "https://example.test",
  leaseId: "lease",
  documentId: "doc",
  navigationId: "doc",
  viewport: { width: 1280, height: 720 },
  ...extra,
});

it("claims with dialogs and answers a pending page dialog with the panel lease", async () => {
  vi.mocked(hostToolSupports).mockImplementation(
    async (_cwd, _target, capability) => capability === "browser.dialog.v1",
  );
  let dialog: unknown = { id: "d1", type: "prompt", message: "Your name?", defaultValue: "guest" };
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.dialog") dialog = null;
    return dialogSnapshot({ dialog });
  });
  await act(async () =>
    root.render(
      createElement(BrowserPanel, { cwd: "/project", initialUrl: "https://example.test" }),
    ),
  );
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "/project",
    "browser.shared",
    "browser.claim",
    expect.objectContaining({ dialogs: true }),
  );
  expect(container.textContent).toContain("Your name?");
  expect(
    container.querySelector<HTMLInputElement>('input[aria-label="Page dialog reply"]')?.value,
  ).toBe("guest");
  await act(async () => button("Accept").click());
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "/project",
    "browser.shared",
    "browser.dialog",
    expect.objectContaining({
      dialogId: "d1",
      accept: true,
      promptText: "guest",
      leaseId: "lease",
    }),
  );
  expect(container.textContent).not.toContain("Your name?");
});

it("dismisses a confirm dialog without prompt text", async () => {
  vi.mocked(hostToolSupports).mockResolvedValue(true);
  let dialog: unknown = { id: "d2", type: "confirm", message: "Delete it?" };
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.dialog") dialog = null;
    return dialogSnapshot({ dialog });
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  await act(async () => vi.advanceTimersByTimeAsync(280));
  expect(container.querySelector('input[aria-label="Page dialog reply"]')).toBeNull();
  await act(async () => button("Dismiss").click());
  const call = vi
    .mocked(hostFeatureRequest)
    .mock.calls.find((entry) => entry[2] === "browser.dialog");
  expect(call?.[3]).toEqual(expect.objectContaining({ dialogId: "d2", accept: false }));
  expect(call?.[3]).not.toHaveProperty("promptText");
});

it("shows distinct dialog reply failure details while preserving prompt text and retrying", async () => {
  vi.mocked(hostToolSupports).mockResolvedValue(true);
  let dialog: unknown = {
    id: "d-fail",
    type: "prompt",
    message: "Your name?",
    defaultValue: "guest",
  };
  let attempt = 0;
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.dialog") {
      attempt++;
      if (attempt === 1)
        throw new Error("BROWSER_CONTROL_REQUIRED: Claim browser control before changing it");
      if (attempt === 2) throw new Error("Unexpected transport drop");
      dialog = null;
    }
    return dialogSnapshot({ dialog });
  });
  await act(async () =>
    root.render(
      createElement(BrowserPanel, { cwd: "/project", initialUrl: "https://example.test" }),
    ),
  );
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Page dialog reply"]')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, "Ada");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

  await act(async () => button("Accept").click());
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(container.textContent).toContain("Could not answer the page dialog.");
  expect(container.textContent).toContain("Your name?");
  expect(container.textContent).toContain("Browser control expired");
  expect(
    container.querySelector<HTMLInputElement>('input[aria-label="Page dialog reply"]')?.value,
  ).toBe("Ada");

  await act(async () => button("Dismiss").click());
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(container.textContent).toContain("Your name?");
  expect(container.textContent).not.toContain("Browser control expired");
  const detailsButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes("Details"),
  );
  expect(detailsButton).toBeDefined();
  await act(async () => detailsButton!.click());
  expect(document.body.textContent).toContain("Unexpected transport drop");
  expect(
    container.querySelector<HTMLInputElement>('input[aria-label="Page dialog reply"]')?.value,
  ).toBe("Ada");

  await act(async () => button("Accept").click());
  expect(hostFeatureRequest).toHaveBeenLastCalledWith(
    "/project",
    "browser.shared",
    "browser.frame",
    expect.any(Object),
  );
  const lastDialogCall = vi
    .mocked(hostFeatureRequest)
    .mock.calls.filter((entry) => entry[2] === "browser.dialog")
    .at(-1);
  expect(lastDialogCall?.[3]).toEqual(
    expect.objectContaining({ dialogId: "d-fail", accept: true, promptText: "Ada" }),
  );
  expect(container.textContent).not.toContain("Your name?");
});

const frameAnswer = (method: string, extra: Record<string, unknown>) => ({
  ...dialogSnapshot(extra),
  ...(method === "browser.frame"
    ? { data: "YWJj", mimeType: "image/jpeg", width: 800, height: 600 }
    : {}),
});
const mockedImage = () => {
  const image = container.querySelector("img")!;
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 800,
    height: 600,
  } as DOMRect);
  return image;
};
const inputCalls = () =>
  vi.mocked(hostFeatureRequest).mock.calls.filter((call) => call[2] === "browser.input");

it("sends no page input while a dialog is pending and keeps input usable once it is answered", async () => {
  vi.mocked(hostToolSupports).mockImplementation(
    async (_cwd, _target, capability) => capability === "browser.dialog.v1",
  );
  let dialog: unknown = { id: "d4", type: "alert", message: "Saved!" };
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.dialog") dialog = null;
    return frameAnswer(method, { dialog });
  });
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "dialog-lock" })),
  );
  expect(container.textContent).toContain("Saved!");
  const image = mockedImage();
  await act(async () => image.click());
  expect(inputCalls()).toHaveLength(0);
  expect((button("Back") as HTMLButtonElement | undefined)?.disabled ?? true).toBe(true);
  await act(async () => button("Accept").click());
  await act(async () => image.click());
  expect(inputCalls().length).toBeGreaterThan(0);
});

it("does not block page input when the Host refuses an input because a dialog is pending", async () => {
  let inputs = 0;
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.input" && ++inputs === 1)
      throw new Error("BROWSER_DIALOG_PENDING: Answer the page dialog first.");
    return frameAnswer(method, {});
  });
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "dialog-refused" })),
  );
  const image = mockedImage();
  await act(async () => image.click());
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(container.textContent).not.toContain("BROWSER_DIALOG_PENDING");
  await act(async () => image.click());
  expect(inputs).toBeGreaterThan(1);
});

it("keeps the older behavior when the Host does not advertise dialogs or appearance", async () => {
  vi.mocked(hostFeatureRequest).mockImplementation(async () =>
    dialogSnapshot({
      colorScheme: "dark",
      dialog: { id: "d3", type: "alert", message: "Hello" },
    }),
  );
  await act(async () =>
    root.render(
      createElement(BrowserPanel, { cwd: "/project", initialUrl: "https://example.test" }),
    ),
  );
  const claim = vi
    .mocked(hostFeatureRequest)
    .mock.calls.find((entry) => entry[2] === "browser.claim");
  expect(claim?.[3]).not.toHaveProperty("dialogs");
  expect(container.textContent).not.toContain("Hello");
  await act(async () => button("Browser viewport").click());
  expect(document.body.querySelector('[aria-label="Page appearance"]')).toBeNull();
});

it("sets the page color scheme from the viewport menu and shows the Host value", async () => {
  vi.mocked(hostToolSupports).mockImplementation(
    async (_cwd, _target, capability) => capability === "browser.appearance.v1",
  );
  let colorScheme = "system";
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method, params) => {
    if (method === "browser.appearance") colorScheme = String(params?.colorScheme);
    return dialogSnapshot({ colorScheme });
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  await act(async () => button("Browser viewport").click());
  const dark = [...document.body.querySelectorAll<HTMLElement>('[role="radio"], button')].find(
    (node) => node.textContent === "Dark",
  )!;
  await act(async () => dark.click());
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "/project",
    "browser.shared",
    "browser.appearance",
    expect.objectContaining({ colorScheme: "dark", leaseId: "lease" }),
  );
  const checked = [
    ...document.body.querySelectorAll<HTMLElement>('[aria-label="Page appearance"] [role="radio"]'),
  ].find((node) => node.getAttribute("aria-checked") === "true");
  expect(checked?.textContent).toBe("Dark");
});

it("retains the last frame while an input's replacement frame is delayed", async () => {
  let resolveFrame!: (value: unknown) => void;
  let frames = 0;
  const state = {
    open: true,
    url: "https://example.test",
    controlling: true,
    leaseId: "lease",
    documentId: "doc",
    navigationId: "nav",
    viewport: { width: 800, height: 600 },
  };
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.frame") {
      frames++;
      if (frames === 2)
        return await new Promise((resolve) => {
          resolveFrame = resolve;
        });
      return { ...state, data: "YWJj", mimeType: "image/jpeg", width: 800, height: 600 };
    }
    return state;
  });
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "session" })),
  );
  const image = container.querySelector("img")!;
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 800,
    height: 600,
  } as DOMRect);
  await act(async () => image.click());
  expect(container.querySelector("img")).toBe(image);
  expect(container.textContent).not.toContain("Refresh the frame to view this page.");
  await act(async () => vi.advanceTimersByTimeAsync(150));
  await act(async () =>
    resolveFrame({ ...state, data: "ZGVm", mimeType: "image/jpeg", width: 800, height: 600 }),
  );
  expect(container.querySelector("img")?.src).toContain("ZGVm");
});

it("holds one image while frames replace each other, renews it when shown again, and frees it on close", async () => {
  let frames = 0;
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => ({
    open: true,
    controlling: true,
    leaseId: "lease",
    documentId: "doc",
    navigationId: "nav",
    ...(method === "browser.frame"
      ? { data: `frame-${++frames}`, mimeType: "image/jpeg", width: 800, height: 600 }
      : {}),
  }));
  const render = (mode: "visible" | "hidden") =>
    act(async () =>
      root.render(
        createElement(Activity, {
          mode,
          children: createElement(BrowserPanel, { cwd: "/project", sessionId: "session" }),
        }),
      ),
    );
  await render("visible");
  for (let turn = 0; turn < 5; turn++)
    await act(async () => {
      button("Refresh frame").click();
    });
  expect(frames).toBeGreaterThan(5);
  const image = container.querySelector("img")!;
  expect(shownImage(image)).toBe(`frame-${frames}`);
  expect([...heldUrls]).toEqual([image.getAttribute("src")]);
  await render("hidden");
  expect(heldUrls.size).toBe(0);
  vi.mocked(hostFeatureRequest).mockReturnValue(new Promise(() => {}));
  await render("visible");
  expect(shownImage(image)).toBe(`frame-${frames}`);
  expect([...heldUrls]).toEqual([image.getAttribute("src")]);
  await act(async () => root.render(null));
  expect(heldUrls.size).toBe(0);
});

it("keeps the displayed image until the replacement finishes decoding", async () => {
  let finishDecode!: () => void;
  let decoding = 0;
  vi.spyOn(Image.prototype, "decode").mockImplementation(() =>
    ++decoding === 1
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          finishDecode = resolve;
        }),
  );
  let frames = 0;
  const state = {
    open: true,
    controlling: true,
    leaseId: "lease",
    documentId: "doc",
    navigationId: "nav",
  };
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => ({
    ...state,
    ...(method === "browser.frame"
      ? { data: ++frames === 1 ? "YWJj" : "ZGVm", mimeType: "image/jpeg", width: 800, height: 600 }
      : {}),
  }));
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "session" })),
  );
  const image = container.querySelector("img")!;
  expect(image.src).toContain("YWJj");
  await act(async () => {
    button("Refresh frame").click();
  });
  expect(image.src).toContain("YWJj");
  await act(async () => finishDecode());
  expect(image.src).toContain("ZGVm");
  vi.restoreAllMocks();
});

it.each(["Browser viewport"])("hides the %s dialog with its browser panel", async (label) => {
  vi.mocked(hostFeatureRequest).mockResolvedValue({
    open: true,
    controlling: false,
    url: "https://example.test",
    viewport: { width: 1280, height: 720 },
  });
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", active: true })),
  );
  await act(async () => button(label).click());
  expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", active: false })),
  );
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
});

it("suspends hidden panel polling and restores it without navigating", async () => {
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => ({
    open: true,
    url: "https://example.test",
    controlling: false,
    documentId: "doc",
    navigationId: "nav",
    ...(method === "browser.frame"
      ? { data: "YWJj", mimeType: "image/jpeg", width: 800, height: 600 }
      : {}),
  }));
  await act(async () =>
    root.render(
      createElement(BrowserPanel, { cwd: "/project", sessionId: "session", active: false }),
    ),
  );
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(hostFeatureRequest).not.toHaveBeenCalled();
  await act(async () =>
    root.render(
      createElement(BrowserPanel, { cwd: "/project", sessionId: "session", active: true }),
    ),
  );
  expect(container.querySelector("img")).not.toBeNull();
  await act(async () =>
    root.render(
      createElement(BrowserPanel, { cwd: "/project", sessionId: "session", active: false }),
    ),
  );
  const calls = vi.mocked(hostFeatureRequest).mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(hostFeatureRequest).toHaveBeenCalledTimes(calls);
  await act(async () =>
    root.render(
      createElement(BrowserPanel, { cwd: "/project", sessionId: "session", active: true }),
    ),
  );
  expect(vi.mocked(hostFeatureRequest).mock.calls.some((call) => call[2] === "browser.open")).toBe(
    false,
  );
});

it("sends pointer down and up in order without a duplicate click", async () => {
  const state = {
    open: true,
    controlling: true,
    leaseId: "lease",
    documentId: "doc",
    navigationId: "nav",
  };
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => ({
    ...state,
    ...(method === "browser.frame"
      ? { data: "YWJj", mimeType: "image/jpeg", width: 800, height: 600 }
      : {}),
  }));
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "session" })),
  );
  const image = container.querySelector("img")!;
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 800,
    height: 600,
  } as DOMRect);
  await act(async () => {
    image.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, clientX: 20, clientY: 30, button: 0 }),
    );
    image.dispatchEvent(
      new PointerEvent("pointerup", { bubbles: true, clientX: 20, clientY: 30, button: 0 }),
    );
    image.click();
  });
  const inputs = vi
    .mocked(hostFeatureRequest)
    .mock.calls.filter((call) => call[2] === "browser.input")
    .map((call) => call[3]);
  expect(inputs.map((input) => input?.action)).toEqual(["down", "up"]);
  expect(inputs.every((input) => input?.documentId === "doc")).toBe(true);
});

it("scrolls an unfocused actual-size preview that fits and serializes input behind a slow frame read", async () => {
  vi.spyOn(toolPreferences.browserActualSize, "load").mockReturnValueOnce(true);
  const state = {
    open: true,
    controlling: true,
    leaseId: "lease",
    documentId: "doc",
    navigationId: "nav",
  };
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => ({
    ...state,
    ...(method === "browser.frame"
      ? { data: "YWJj", mimeType: "image/jpeg", width: 800, height: 600 }
      : {}),
  }));
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "hover-test" })),
  );
  const image = container.querySelector("img")!;
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 800,
    height: 600,
  } as DOMRect);
  const wheel = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: 3, deltaY: 40 });
  await act(async () => {
    image.dispatchEvent(
      new PointerEvent("pointermove", { bubbles: true, clientX: 80, clientY: 90 }),
    );
    image.dispatchEvent(wheel);
  });
  expect(wheel.defaultPrevented).toBe(true);
  let finish!: () => void;
  vi.mocked(hostFeatureRequest).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(state);
      }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(60));
  expect(vi.mocked(hostFeatureRequest).mock.calls.at(-1)?.[2]).toBe("browser.frame");
  await act(async () => image.dispatchEvent(new WheelEvent("wheel", { deltaY: 50 })));
  // Input must wait for the non-streaming frame read so SharedBrowser does not refuse with BROWSER_BUSY.
  expect(vi.mocked(hostFeatureRequest).mock.calls.at(-1)?.[2]).toBe("browser.frame");
  await act(async () => finish());
  const inputs = vi
    .mocked(hostFeatureRequest)
    .mock.calls.filter((call) => call[2] === "browser.input")
    .map((call) => call[3]);
  expect(inputs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "pointer", action: "move", x: 80, y: 90 }),
      expect.objectContaining({ kind: "scroll", x: 3, y: 40 }),
      expect.objectContaining({ kind: "scroll", x: 0, y: 50 }),
    ]),
  );
});

it("releases a pressed pointer on cancellation", async () => {
  const state = {
    open: true,
    controlling: true,
    leaseId: "lease",
    documentId: "doc",
    navigationId: "nav",
  };
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => ({
    ...state,
    ...(method === "browser.frame"
      ? { data: "YWJj", mimeType: "image/jpeg", width: 800, height: 600 }
      : {}),
  }));
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "cancel-test" })),
  );
  const image = container.querySelector("img")!;
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 800,
    height: 600,
  } as DOMRect);
  await act(async () => {
    image.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, clientX: 12, clientY: 16, button: 0 }),
    );
    image.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }));
  });
  const inputs = vi
    .mocked(hostFeatureRequest)
    .mock.calls.filter((call) => call[2] === "browser.input")
    .map((call) => call[3]);
  expect(inputs.map((input) => input?.action)).toEqual(["down", "up"]);
});

it("does not replay queued input under a replacement lease for the same document", async () => {
  let inputCount = 0;
  const state = {
    open: true,
    controlling: true,
    leaseId: "lease-a",
    documentId: "same-doc",
    navigationId: "nav",
  };
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => ({
    ...state,
    ...(method === "browser.input" ? { leaseId: ++inputCount === 1 ? "lease-b" : "lease-b" } : {}),
    ...(method === "browser.frame"
      ? { data: "YWJj", mimeType: "image/jpeg", width: 800, height: 600 }
      : {}),
  }));
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "lease-test" })),
  );
  const image = container.querySelector("img")!;
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 800,
    height: 600,
  } as DOMRect);
  await act(async () => {
    image.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    image.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
  });
  expect(
    vi.mocked(hostFeatureRequest).mock.calls.filter((call) => call[2] === "browser.input"),
  ).toHaveLength(1);
  expect(container.textContent).toContain(
    "Browser input was not sent because the page or control changed.",
  );
});

it("rechecks the lease at actual dispatch after a queued frame read", async () => {
  let finish!: (value: unknown) => void;
  let frames = 0;
  const state = {
    open: true,
    controlling: true,
    leaseId: "lease-a",
    documentId: "doc",
    navigationId: "nav",
  };
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.frame" && ++frames === 2)
      return await new Promise((resolve) => {
        finish = resolve;
      });
    return {
      ...state,
      ...(method === "browser.frame"
        ? { data: "YWJj", mimeType: "image/jpeg", width: 800, height: 600 }
        : {}),
    };
  });
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "serial-lease" })),
  );
  const image = container.querySelector("img")!;
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 800,
    height: 600,
  } as DOMRect);
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  await act(async () => image.click());
  await act(async () =>
    finish({
      ...state,
      leaseId: "lease-b",
      data: "YWJj",
      mimeType: "image/jpeg",
      width: 800,
      height: 600,
    }),
  );
  expect(
    vi.mocked(hostFeatureRequest).mock.calls.filter((call) => call[2] === "browser.input"),
  ).toHaveLength(0);
});

it("keeps input available when the frame after an input fails only briefly", async () => {
  let inputSent = false;
  let failuresLeft = 1;
  const state = {
    open: true,
    controlling: true,
    leaseId: "lease",
    documentId: "doc",
    navigationId: "nav",
  };
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method, params) => {
    if (method === "browser.input") inputSent = true;
    if (
      method === "browser.frame" &&
      params?.after === undefined &&
      inputSent &&
      failuresLeft-- > 0
    )
      throw new Error("capture timed out");
    return {
      ...state,
      ...(method === "browser.frame"
        ? { data: "YWJj", mimeType: "image/jpeg", width: 800, height: 600 }
        : {}),
    };
  });
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "transient-frame" })),
  );
  const image = container.querySelector("img")!;
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 800,
    height: 600,
  } as DOMRect);
  const inputs = () =>
    vi.mocked(hostFeatureRequest).mock.calls.filter((call) => call[2] === "browser.input").length;
  await act(async () => image.click());
  await act(async () => vi.advanceTimersByTimeAsync(50));
  // The failed read is retried after the first back-off and succeeds.
  await act(async () => vi.advanceTimersByTimeAsync(600));
  await act(async () => image.click());
  expect(inputs()).toBe(2);
  expect(container.textContent).not.toContain("capture timed out");
});

it("keeps live view and input through brief live read failures, then blocks input once they persist", async () => {
  let briefFailures = 2;
  let outage = false;
  const state = {
    open: true,
    controlling: true,
    leaseId: "lease",
    documentId: "doc",
    navigationId: "nav",
  };
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method, params) => {
    // Live reads carry `after`; the explicit refresh does not.
    const live = method === "browser.frame" && params?.after !== undefined;
    if (live && (outage || briefFailures-- > 0)) throw new Error("browser.frame timed out");
    return {
      ...state,
      ...(method === "browser.frame"
        ? { data: "YWJj", mimeType: "image/jpeg", width: 800, height: 600 }
        : {}),
    };
  });
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "live-transient" })),
  );
  const image = container.querySelector("img")!;
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 800,
    height: 600,
  } as DOMRect);
  const inputs = () =>
    vi.mocked(hostFeatureRequest).mock.calls.filter((call) => call[2] === "browser.input").length;
  // Two live reads fail, the third succeeds: no error, input still goes through.
  await act(async () => vi.advanceTimersByTimeAsync(2500));
  expect(container.textContent).not.toContain("browser.frame timed out");
  await act(async () => image.click());
  expect(inputs()).toBe(1);
  // A lasting outage reaches the panel only after the retries are spent.
  outage = true;
  await act(async () => vi.advanceTimersByTimeAsync(10_000));
  expect(container.textContent).toContain("browser.frame timed out");
  await act(async () => image.click());
  expect(inputs()).toBe(1);
  outage = false;
  await act(async () => button("Refresh frame").click());
  await act(async () => image.click());
  expect(inputs()).toBe(2);
});

it("retries a frame once when navigation changes the document during capture", async () => {
  let reads = 0;
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.frame" && ++reads === 1)
      throw new Error(
        "Host rejected request: Browser document changed during capture. Refresh the frame.",
      );
    return {
      open: true,
      documentId: "new-document",
      navigationId: "new-navigation",
      ...(method === "browser.frame" ? { data: "YWJj", mimeType: "image/jpeg" } : {}),
    };
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  expect(reads).toBe(2);
  expect(container.querySelector("img")).toBeTruthy();
  expect(container.textContent).not.toContain("Browser document changed during capture");
});

it("waits for a redirect chain without repeating the browser action", async () => {
  vi.useFakeTimers();
  let reads = 0;
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.frame" && ++reads < 4)
      throw new Error(
        "Host rejected request: Browser document changed during capture. Refresh the frame.",
      );
    return {
      open: true,
      documentId: "final",
      navigationId: "final",
      ...(method === "browser.frame" ? { data: "YWJj", mimeType: "image/jpeg" } : {}),
    };
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  expect(reads).toBe(2);
  await act(async () => vi.advanceTimersByTimeAsync(550));
  expect(reads).toBe(4);
  expect(container.querySelector("img")).toBeTruthy();
  expect(container.textContent).not.toContain("Browser document changed during capture");
});

it("reconciles the page and clears its old frame when the Host has lost the browser", async () => {
  let open = true;
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.frame" && !open)
      throw new Error("Host rejected request: Open a shared browser first");
    if (method === "browser.open") open = true;
    return {
      open,
      controlling: method === "browser.claim" || method === "browser.open",
      url: open ? "http://localhost:3000/login" : null,
      ...(method === "browser.frame" ? { data: "YWJj", mimeType: "image/jpeg" } : {}),
    };
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  expect(container.querySelector("img")).toBeTruthy();
  open = false;
  await act(async () => vi.advanceTimersByTimeAsync(4000));
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector<HTMLInputElement>("input")?.value).toBe(
    "http://localhost:3000/login",
  );
  expect(container.textContent).not.toContain("Open a shared browser first");
  await act(async () => button("Open website").click());
  expect(container.querySelector("img")).toBeTruthy();
  expect(button("Live view").getAttribute("aria-pressed")).toBe("true");
});

it("keeps a visible paused browser active through status reads alone", async () => {
  vi.mocked(hostFeatureRequest).mockResolvedValue({
    open: true,
    controlling: true,
    leaseId: "lease",
    url: "http://localhost:3000/login",
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  await act(async () => button("Live view").click());
  vi.mocked(hostFeatureRequest).mockClear();
  await act(async () => vi.advanceTimersByTimeAsync(61_000));
  const methods = () => vi.mocked(hostFeatureRequest).mock.calls.map((call) => call[2]);
  expect(methods()).toEqual(["browser.status"]);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  try {
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(methods()).toEqual(["browser.status"]);
  } finally {
    hidden.mockRestore();
  }
});

it("blocks further input after a failed frame until a successful explicit refresh", async () => {
  let inputSent = false;
  let recovered = false;
  const state = {
    open: true,
    controlling: true,
    leaseId: "lease",
    documentId: "doc",
    navigationId: "nav",
  };
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method, params) => {
    if (method === "browser.input") inputSent = true;
    // The read after the input keeps failing until recovery; live reads (with `after`) are fine.
    if (method === "browser.frame" && params?.after === undefined && inputSent && !recovered)
      throw new Error("capture failed");
    return {
      ...state,
      ...(method === "browser.frame"
        ? { data: "YWJj", mimeType: "image/jpeg", width: 800, height: 600 }
        : {}),
    };
  });
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "failure-test" })),
  );
  const image = container.querySelector("img")!;
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 800,
    height: 600,
  } as DOMRect);
  await act(async () => image.click());
  // The read is retried with back-off (500 + 1000 + 2000 ms) before input is blocked.
  await act(async () => vi.advanceTimersByTimeAsync(4000));
  expect(container.querySelector("img")).toBe(image);
  await act(async () => image.click());
  expect(
    vi.mocked(hostFeatureRequest).mock.calls.filter((call) => call[2] === "browser.input"),
  ).toHaveLength(1);
  recovered = true;
  await act(async () => button("Refresh frame").click());
  await act(async () => image.click());
  expect(
    vi.mocked(hostFeatureRequest).mock.calls.filter((call) => call[2] === "browser.input"),
  ).toHaveLength(2);
});

it.each(["document", "view"])(
  "refreshes after a stale %s rejection without replaying queued input",
  async (changed) => {
    let inputs = 0;
    let updated = false;
    vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
      if (method === "browser.input" && ++inputs === 1) {
        updated = true;
        throw new Error(
          `Host rejected request: Browser ${changed} changed. Refresh before interacting.`,
        );
      }
      return {
        open: true,
        controlling: true,
        leaseId: "lease",
        documentId: updated ? "new-document" : "old-document",
        navigationId: updated ? "new-view" : "old-view",
        ...(method === "browser.frame"
          ? { data: updated ? "ZGVm" : "YWJj", mimeType: "image/jpeg", width: 800, height: 600 }
          : {}),
      };
    });
    await act(async () =>
      root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: `stale-${changed}` })),
    );
    const image = container.querySelector("img")!;
    vi.spyOn(image, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 800,
      height: 600,
    } as DOMRect);

    await act(async () => {
      image.click();
      image.click();
    });
    expect(shownImage(image)).toBe("ZGVm");
    expect(container.textContent).not.toContain("Host rejected request");
    expect(inputs).toBe(1);
    await act(async () => image.click());
    expect(inputs).toBe(2);
    expect(hostFeatureRequest).toHaveBeenLastCalledWith(
      "/project",
      "browser.sessionScopes.v1",
      "browser.input",
      expect.objectContaining({ documentId: "new-document", leaseId: "lease" }),
    );
  },
);

it("never resends uncertain input and requires explicit frame recovery", async () => {
  let inputs = 0;
  const state = {
    open: true,
    controlling: true,
    leaseId: "lease",
    documentId: "doc",
    navigationId: "nav",
  };
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.input" && ++inputs === 1) throw new Error("RPC_TIMEOUT");
    return {
      ...state,
      ...(method === "browser.frame"
        ? { data: "YWJj", mimeType: "image/jpeg", width: 800, height: 600 }
        : {}),
    };
  });
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "timeout-test" })),
  );
  const image = container.querySelector("img")!;
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 800,
    height: 600,
  } as DOMRect);
  await act(async () => image.click());
  await act(async () => image.click());
  expect(inputs).toBe(1);
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(inputs).toBe(1);
  await act(async () => button("Refresh frame").click());
  await act(async () => image.click());
  expect(inputs).toBe(2);
});

it("dispatches queued pointer input before requesting one replacement frame", async () => {
  const state = {
    open: true,
    controlling: true,
    leaseId: "lease",
    documentId: "doc",
    navigationId: "nav",
  };
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => ({
    ...state,
    ...(method === "browser.frame"
      ? { data: "YWJj", mimeType: "image/jpeg", width: 800, height: 600 }
      : {}),
  }));
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "session" })),
  );
  const image = container.querySelector("img")!;
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 800,
    height: 600,
  } as DOMRect);
  await act(async () => {
    image.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    image.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
  });
  const beforeFrame = vi.mocked(hostFeatureRequest).mock.calls.map((call) => call[2]);
  expect(beforeFrame.slice(-2)).toEqual(["browser.input", "browser.input"]);
  await act(async () => vi.advanceTimersByTimeAsync(150));
  expect(
    vi.mocked(hostFeatureRequest).mock.calls.filter((call) => call[2] === "browser.frame"),
  ).toHaveLength(2);
});

it("sends text through the focused browser input receiver", async () => {
  const state = {
    open: true,
    controlling: true,
    leaseId: "lease",
    documentId: "doc",
    navigationId: "nav",
  };
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => ({
    ...state,
    ...(method === "browser.frame"
      ? { data: "YWJj", mimeType: "image/jpeg", width: 800, height: 600 }
      : {}),
  }));
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "session" })),
  );
  const receiver = container.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Direct browser input"]',
  )!;
  receiver.focus();
  await act(async () => {
    receiver.value = "İstanbul";
    receiver.dispatchEvent(new InputEvent("input", { bubbles: true, data: "İstanbul" }));
  });
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "/project",
    "browser.sessionScopes.v1",
    "browser.input",
    expect.objectContaining({ kind: "text", text: "İstanbul", documentId: "doc" }),
  );
});

it("holds intermediate composition and sends final pasted text once", async () => {
  const state = {
    open: true,
    controlling: true,
    leaseId: "lease",
    documentId: "doc",
    navigationId: "nav",
  };
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => ({
    ...state,
    ...(method === "browser.frame"
      ? { data: "YWJj", mimeType: "image/jpeg", width: 800, height: 600 }
      : {}),
  }));
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "composition-test" })),
  );
  const receiver = container.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Direct browser input"]',
  )!;
  receiver.focus();
  await act(async () => {
    receiver.value = "İsta";
    receiver.dispatchEvent(
      new InputEvent("input", { bubbles: true, data: "İsta", isComposing: true }),
    );
  });
  expect(vi.mocked(hostFeatureRequest).mock.calls.some((call) => call[2] === "browser.input")).toBe(
    false,
  );
  await act(async () => {
    receiver.value = "İstanbul";
    receiver.dispatchEvent(
      new InputEvent("input", { bubbles: true, data: "İstanbul", inputType: "insertFromPaste" }),
    );
  });
  expect(
    vi
      .mocked(hostFeatureRequest)
      .mock.calls.filter((call) => call[2] === "browser.input")
      .map((call) => call[3]?.text),
  ).toEqual(["İstanbul"]);
});

it("forwards focused selection shortcut with its modifier", async () => {
  const state = {
    open: true,
    controlling: true,
    leaseId: "lease",
    documentId: "doc",
    navigationId: "nav",
  };
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => ({
    ...state,
    ...(method === "browser.frame"
      ? { data: "YWJj", mimeType: "image/jpeg", width: 800, height: 600 }
      : {}),
  }));
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "key-test" })),
  );
  const receiver = container.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Direct browser input"]',
  )!;
  receiver.focus();
  await act(async () =>
    receiver.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "a", ctrlKey: true }),
    ),
  );
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "/project",
    "browser.sessionScopes.v1",
    "browser.input",
    expect.objectContaining({ kind: "key", key: "A", modifiers: ["Control"] }),
  );
});

it("renders a390px browser frame without stretching its coordinate system", async () => {
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => ({
    open: true,
    url: "http://localhost:3000/",
    controlling: true,
    leaseId: "lease",
    leaseExpiresAt: Date.now() + 30_000,
    viewport: { width: 390, height: 844 },
    navigationId: "mobile",
    ...(method === "browser.frame"
      ? { width: 390, height: 844, mimeType: "image/jpeg", data: "mobile" }
      : {}),
  }));
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "session" })),
  );
  const image = container.querySelector<HTMLImageElement>(".host-browser-frame")!;
  expect(image).not.toBeNull();
  const preview = container.querySelector<HTMLElement>(".host-browser-preview")!;
  expect(preview.style.getPropertyValue("--host-browser-width")).toBe("390px");
  expect(Number(preview.style.getPropertyValue("--host-browser-aspect"))).toBeCloseTo(390 / 844);
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue({
    left: 10,
    top: 20,
    width: 195,
    height: 422,
  } as DOMRect);
  await act(async () =>
    image.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 107.5, clientY: 231 })),
  );
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "/project",
    "browser.sessionScopes.v1",
    "browser.input",
    {
      kind: "click",
      x: 195,
      y: 422,
      leaseId: "lease",
      sessionId: "session",
      requestId: expect.any(String),
    },
  );
});

it("opens an explicitly selected preview URL on the owning host after obtaining a lease", async () => {
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => ({
    open: method === "browser.open" || method === "browser.frame",
    url: method === "browser.open" || method === "browser.frame" ? "http://127.0.0.1:4100/" : null,
    controlling: method !== "browser.status",
    leaseId: method !== "browser.status" ? "preview-lease" : undefined,
    leaseExpiresAt: Date.now() + 30_000,
  }));
  await act(async () =>
    root.render(
      createElement(BrowserPanel, {
        cwd: "remote://machine/repo",
        initialUrl: "http://127.0.0.1:4100/",
      }),
    ),
  );
  expect(vi.mocked(hostFeatureRequest).mock.calls.map((call) => call[2])).toEqual([
    "browser.status",
    "browser.claim",
    "browser.open",
    "browser.resize",
    "browser.frame",
  ]);
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "remote://machine/repo",
    "browser.shared",
    "browser.open",
    {
      url: "http://127.0.0.1:4100/",
      leaseId: "preview-lease",
    },
  );
});

it("navigates a mounted panel once per explicit request and never replays it on remount", async () => {
  let controlling = false;
  let url: string | null = null;
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method, params) => {
    if (method === "browser.claim") controlling = true;
    if (method === "browser.open") url = String(params?.url);
    return {
      open: url !== null,
      url,
      controlling,
      leaseId: controlling ? "lease" : undefined,
      leaseExpiresAt: controlling ? Date.now() + 30_000 : undefined,
    };
  });
  const props = { cwd: "remote://mac/repo", sessionId: "session" };
  const first = { id: "navigation-remount-1", url: "http://localhost:3000/a?b=1#c" };
  const methods = () => vi.mocked(hostFeatureRequest).mock.calls.map((call) => call[2]);
  const opened = () =>
    vi
      .mocked(hostFeatureRequest)
      .mock.calls.filter((call) => call[2] === "browser.open")
      .map((call) => call[3]?.url);
  await act(async () => root.render(createElement(BrowserPanel, props)));
  await act(async () => root.render(createElement(BrowserPanel, { ...props, navigation: first })));
  expect(methods()).toEqual([
    "browser.status",
    "browser.claim",
    "browser.open",
    "browser.resize",
    "browser.frame",
  ]);
  await act(async () => root.render(createElement(BrowserPanel, { ...props, navigation: first })));
  act(() => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(createElement(BrowserPanel, { ...props, navigation: first })));
  expect(opened()).toEqual([first.url]);
  const second = { id: "navigation-remount-2", url: "http://localhost:3000/next" };
  await act(async () => root.render(createElement(BrowserPanel, { ...props, navigation: second })));
  expect(opened()).toEqual([first.url, second.url]);
  expect(methods().filter((method) => method === "browser.claim")).toHaveLength(1);
});

it("keeps another controller's lease and reports it when an explicit request arrives", async () => {
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.claim") return { open: true, url: "http://x.test", controlling: false };
    return { open: true, url: "http://x.test", controlling: false };
  });
  await act(async () =>
    root.render(
      createElement(BrowserPanel, {
        cwd: "/project",
        navigation: { id: "navigation-held-lease", url: "http://localhost:3000/" },
      }),
    ),
  );
  const calls = vi.mocked(hostFeatureRequest).mock.calls;
  expect(calls.some((call) => call[2] === "browser.open")).toBe(false);
  expect(calls.some((call) => call[3]?.takeover === true)).toBe(false);
  expect(container.querySelector('[role="alert"]')!.textContent).toContain(
    "Browser control is unavailable",
  );
  expect(container.querySelector<HTMLInputElement>("input")!.value).toBe("http://localhost:3000/");
});

it("rejects unsafe preview URLs before taking control or navigating", async () => {
  vi.mocked(hostFeatureRequest).mockResolvedValue({ open: false, url: null, controlling: false });
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/repo", initialUrl: "file:///private" })),
  );
  expect(vi.mocked(hostFeatureRequest).mock.calls.map((call) => call[2])).toEqual([
    "browser.status",
  ]);
  expect(container.querySelector('[role="alert"]')!.textContent).toContain(
    "Use an HTTP or HTTPS address.",
  );
});

it("opens a website in one explicit action and forwards the newly acquired lease", async () => {
  let controlling = false;
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.claim") controlling = true;
    return {
      open: method === "browser.open" || method === "browser.frame",
      url: controlling ? "http://localhost:3000" : null,
      controlling,
      leaseId: controlling ? "new-lease" : undefined,
      leaseExpiresAt: controlling ? Date.now() + 30_000 : undefined,
      runtime: { installed: true, installing: false, version: "pinned" },
    };
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  expect(hostFeatureRequest).toHaveBeenCalledOnce();
  await act(async () => button("Open website").click());
  expect(vi.mocked(hostFeatureRequest).mock.calls.map((call) => call[2])).toEqual([
    "browser.status",
    "browser.claim",
    "browser.open",
    "browser.resize",
    "browser.frame",
  ]);
  expect(hostFeatureRequest).toHaveBeenCalledWith("/project", "browser.shared", "browser.open", {
    url: "http://localhost:3000",
    leaseId: "new-lease",
    sessionId: undefined,
  });
});

it("keeps another device's control and does not navigate after a failed claim", async () => {
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.claim") throw new Error("Another device controls this browser");
    return { open: false, url: null, controlling: false };
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  await act(async () => button("Open website").click());
  expect(container.querySelector('[role="alert"]')!.textContent).toContain("Another device");
  expect(vi.mocked(hostFeatureRequest).mock.calls.map((call) => call[2])).toEqual([
    "browser.status",
    "browser.claim",
  ]);
});

it("waits for another controller and acquires control when it becomes available", async () => {
  let occupied = true;
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method, params) => {
    expect(params?.takeover).toBeUndefined();
    return {
      open: true,
      url: "http://localhost:3000",
      heldBy: occupied ? { kind: "controller" } : undefined,
      controlling: method === "browser.claim",
      leaseId: method === "browser.claim" ? "owner-lease" : undefined,
      ...(method === "browser.frame" ? { data: "image", mimeType: "image/jpeg" } : {}),
    };
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(vi.mocked(hostFeatureRequest).mock.calls.some((call) => call[2] === "browser.claim")).toBe(
    false,
  );
  expect(container.querySelector("img")?.tabIndex).toBe(-1);
  occupied = false;
  await act(async () => vi.advanceTimersByTimeAsync(6000));
  expect(container.querySelector("img")?.tabIndex).toBe(0);
});

it("shows missing runtime setup before opening and never downloads or claims on entry", async () => {
  vi.mocked(hostFeatureRequest).mockResolvedValue({
    open: false,
    url: null,
    controlling: false,
    runtime: { installed: false, installing: false, version: "pinned" },
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  expect(button("Open website").matches(":disabled, [aria-disabled=true]")).toBe(true);
  expect(button("Set up bycoda browser").closest("details")).toBeNull();
  expect(vi.mocked(hostFeatureRequest).mock.calls.map((call) => call[2])).toEqual([
    "browser.status",
  ]);
});

it("keeps the preview usable when a lease expires and is reacquired", async () => {
  const deadline = Date.now() + 30_000;
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method, params) => {
    if (method === "browser.claim" && Date.now() < deadline) throw new Error("Host busy");
    const renewed = Date.now() >= deadline;
    return {
      open: true,
      url: "http://localhost:3000",
      controlling: renewed ? method === "browser.claim" || params?.leaseId === "new-lease" : true,
      leaseId: renewed ? "new-lease" : "lease",
      leaseExpiresAt: renewed ? Date.now() + 30_000 : deadline,
      ...(method === "browser.frame" ? { data: "image", mimeType: "image/jpeg" } : {}),
    };
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  await act(async () => vi.advanceTimersByTimeAsync(30_010));
  await act(async () => vi.advanceTimersByTimeAsync(10));
  expect(container.querySelector("img")?.tabIndex).toBe(0);
  expect(button("Refresh frame").matches(":disabled, [aria-disabled=true]")).toBe(false);
});

it("explains expired unheld control neutrally during delayed reacquisition without blaming another device", async () => {
  const deadline = Date.now() + 30_000;
  let releaseClaim!: (value: unknown) => void;
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method, params) => {
    if (method === "browser.claim") {
      if (Date.now() < deadline) throw new Error("Host busy");
      return new Promise((resolve) => {
        releaseClaim = resolve;
      });
    }
    return {
      open: true,
      url: "http://localhost:3000",
      controlling: Date.now() < deadline || params?.leaseId === "new-lease",
      leaseId: Date.now() < deadline ? "lease" : undefined,
      leaseExpiresAt: Date.now() < deadline ? deadline : undefined,
      ...(method === "browser.frame" ? { data: "image", mimeType: "image/jpeg" } : {}),
    };
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  await act(async () => vi.advanceTimersByTimeAsync(30_010));
  const backReason = button("Back").getAttribute("aria-description") ?? "";
  expect(backReason).toContain("Browser control is unavailable right now");
  expect(backReason).not.toContain("other device");

  await act(async () => vi.advanceTimersByTimeAsync(10));
  expect(releaseClaim).toBeTypeOf("function");
  expect(button("Back").getAttribute("aria-description")).not.toContain("other device");

  await act(async () => {
    releaseClaim({
      open: true,
      url: "http://localhost:3000",
      controlling: true,
      leaseId: "new-lease",
      leaseExpiresAt: Date.now() + 30_000,
    });
  });
  expect(button("Back").matches(":disabled, [aria-disabled=true]")).toBe(false);
});

it("clears heldBy when our own late control reply arrives past its deadline", async () => {
  const claims: ((value: unknown) => void)[] = [];
  let frameCalls = 0;
  vi.mocked(hostFeatureRequest).mockImplementation((_cwd, _capability, method) => {
    if (method === "browser.claim") {
      return new Promise((resolve) => {
        claims.push(resolve);
      });
    }
    if (method === "browser.frame" && ++frameCalls > 1) {
      return new Promise(() => {});
    }
    return Promise.resolve({
      open: true,
      url: "http://localhost:3000",
      controlling: false,
      ...(method === "browser.frame" ? { data: "image", mimeType: "image/jpeg" } : {}),
    });
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  // Wait for the control loop to issue browser.claim while unheld.
  await act(async () => vi.advanceTimersByTimeAsync(10));
  expect(claims).toHaveLength(1);
  // Advance past the lease lifetime before our own claim reply lands.
  await act(async () => vi.advanceTimersByTimeAsync(2_000));
  await act(async () => {
    claims[0]!({
      open: true,
      url: "http://localhost:3000",
      controlling: true,
      leaseId: "late-lease",
      leaseExpiresAt: Date.now() - 500,
      leaseTtlMs: 1_000,
      heldBy: { kind: "controller" },
    });
    await vi.advanceTimersByTimeAsync(0);
  });
  const backReason = button("Back").getAttribute("aria-description") ?? "";
  expect(backReason).toContain("Browser control is unavailable right now");
  expect(backReason).not.toContain("other device");
});

it("uses holder-aware dialog disabled reasons and hides lease warnings while a dialog reply is pending", async () => {
  vi.mocked(hostToolSupports).mockResolvedValue(true);
  let snapshot: Record<string, unknown> = {
    open: true,
    url: "https://example.test",
    controlling: false,
    heldBy: { kind: "controller" },
    dialog: { id: "d-held", type: "confirm", message: "Continue?" },
  };
  let finishAnswer: (() => void) | undefined;
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.dialog") {
      await new Promise<void>((resolve) => {
        finishAnswer = resolve;
      });
      snapshot = { ...snapshot, dialog: null };
    }
    return {
      ...snapshot,
      ...(method === "browser.frame" ? { data: "image", mimeType: "image/jpeg" } : {}),
    };
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  expect(button("Accept").getAttribute("aria-description")).toContain("other device");
  expect(button("Dismiss").getAttribute("aria-description")).toContain("other device");

  snapshot = {
    open: true,
    url: "https://example.test",
    controlling: false,
    heldBy: undefined,
    dialog: { id: "d-unheld", type: "confirm", message: "Continue?" },
  };
  await act(async () => button("Refresh frame").click());
  expect(button("Accept").getAttribute("aria-description")).toContain(
    "Browser control is unavailable right now",
  );
  expect(button("Accept").getAttribute("aria-description")).not.toContain("other device");

  snapshot = {
    open: true,
    url: "https://example.test",
    controlling: true,
    leaseId: "lease",
    leaseExpiresAt: Date.now() + 30_000,
    dialog: { id: "d-pending", type: "confirm", message: "Continue?" },
  };
  await act(async () => button("Refresh frame").click());
  expect(button("Accept").matches(":disabled, [aria-disabled=true]")).toBe(false);
  await act(async () => button("Accept").click());
  expect(button("Accept").matches(":disabled, [aria-disabled=true]")).toBe(true);
  expect(button("Accept").getAttribute("aria-description")).toBeNull();
  expect(button("Dismiss").getAttribute("aria-description")).toBeNull();
  await act(async () => finishAnswer?.());
});

it("loads an existing preview while another controller is using the page", async () => {
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => ({
    open: true,
    url: "https://example.test",
    controlling: false,
    heldBy: { kind: "controller" },
    ...(method === "browser.frame"
      ? { data: "image", mimeType: "image/jpeg", width: 640, height: 360 }
      : {}),
  }));
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  expect(vi.mocked(hostFeatureRequest).mock.calls.map((call) => call[2])).toEqual([
    "browser.status",
    "browser.frame",
  ]);
  expect(container.querySelector("img")).not.toBeNull();
  expect(container.querySelector("img")?.tabIndex).toBe(-1);
  expect(button("Refresh frame").matches(":disabled, [aria-disabled=true]")).toBe(false);
  expect(container.querySelector("input")!.value).toBe("https://example.test");
});

it("uses the current lease and host frame dimensions for input", async () => {
  let controlling = false;
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.claim") controlling = true;
    return {
      open: true,
      url: "https://example.test",
      controlling,
      ...(controlling ? { leaseId: "current-lease", leaseExpiresAt: Date.now() + 30_000 } : {}),
      ...(method === "browser.frame"
        ? { data: "image", mimeType: "image/jpeg", width: 640, height: 360 }
        : {}),
    };
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  await act(async () => vi.advanceTimersByTimeAsync(10));
  const img = container.querySelector("img")!;
  vi.spyOn(img, "getBoundingClientRect").mockReturnValue({
    left: 10,
    top: 20,
    width: 320,
    height: 180,
  } as DOMRect);
  await act(async () =>
    img.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 170, clientY: 110 })),
  );
  expect(hostFeatureRequest).toHaveBeenCalledWith("/project", "browser.shared", "browser.input", {
    kind: "click",
    x: 320,
    y: 180,
    leaseId: "current-lease",
    requestId: expect.any(String),
  });
});

it("does not enable input on a closed browser just because control was claimed", async () => {
  vi.mocked(hostFeatureRequest).mockResolvedValue({
    open: false,
    url: null,
    controlling: true,
    leaseId: "lease",
    leaseExpiresAt: Date.now() + 30_000,
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  expect(button("Open website").matches(":disabled, [aria-disabled=true]")).toBe(false);
  expect(button("Refresh frame").matches(":disabled, [aria-disabled=true]")).toBe(true);
  expect(container.querySelector("img")).toBeNull();
});

it("does not fetch a frame when an old host's status arrives after switching projects", async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(hostFeatureRequest).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/old" })));
  vi.mocked(hostFeatureRequest).mockResolvedValue({ open: false, url: null, controlling: false });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/new" })));
  await act(async () => finish({ open: true, url: "https://old.test", controlling: true }));
  expect(container.textContent).not.toContain("https://old.test");
  expect(
    vi.mocked(hostFeatureRequest).mock.calls.filter((call) => call[2] === "browser.frame"),
  ).toHaveLength(0);
});

it("blocks duplicate requests before React paints the busy state", async () => {
  vi.mocked(hostFeatureRequest).mockResolvedValue({ open: true, url: null, controlling: true });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  let finish!: (value: unknown) => void;
  vi.mocked(hostFeatureRequest).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await act(async () => {
    button("Refresh frame").click();
    button("Refresh frame").click();
  });
  expect(hostFeatureRequest).toHaveBeenCalledTimes(3);
  await act(async () => finish({ open: false, url: null, controlling: false }));
});
it("shows an unavailable state and recovers through retry when the initial host read fails", async () => {
  vi.mocked(hostFeatureRequest)
    .mockRejectedValueOnce(new Error("Host offline"))
    .mockResolvedValueOnce({ open: false, url: null, controlling: false });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
  expect(container.textContent).toContain("Browser unavailable");
  expect(container.textContent).not.toContain("Checking browser…");
  const status = container.querySelector("[data-browser-status-dot]")!;
  expect(status.getAttribute("data-tone")).toBe("danger");
  await act(async () => button("Retry").click());
  expect(container.querySelector("[data-browser-status-dot]")!.getAttribute("data-tone")).toBe(
    "warning",
  );
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain("Browser closed");
});

it("sets up the browser only on an explicit request on the owning host", async () => {
  let installed = false;
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.setup") installed = true;
    return {
      open: false,
      url: null,
      controlling: false,
      runtime: { installed, installing: false, version: "pinned" },
    };
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "remote://mac/repo" })));
  expect(hostFeatureRequest).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain("Browser setup required");
  await act(async () => button("Set up bycoda browser").click());
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "remote://mac/repo",
    "browser.shared.setup",
    "browser.setup",
    { leaseId: undefined },
  );
  expect(button("Set up bycoda browser")).toBeUndefined();
});

it("refreshes live view by default and pauses while disabled, hidden or unmounted", async () => {
  vi.mocked(hostFeatureRequest).mockResolvedValue({
    open: true,
    url: "https://example.test",
    controlling: true,
  });
  await act(async () => root.render(createElement(BrowserPanel, { cwd: "remote://mac/repo" })));
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(hostFeatureRequest).toHaveBeenCalledTimes(3);
  const liveSwitch = container.querySelector<HTMLButtonElement>("[aria-pressed]")!;
  await act(async () => liveSwitch.click());
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(hostFeatureRequest).toHaveBeenCalledTimes(3);
  await act(async () => liveSwitch.click());
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(hostFeatureRequest).toHaveBeenCalledTimes(3);
  hidden.mockReturnValue(false);
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(hostFeatureRequest).toHaveBeenCalledTimes(4);
  await act(async () => root.render(null));
  await act(async () => vi.advanceTimersByTime(3000));
  expect(hostFeatureRequest).toHaveBeenCalledTimes(4);
  hidden.mockRestore();
});

it("uses the explicitly selected local browser and blocks conversation annotations on a different host", async () => {
  vi.mocked(hostToolRequest).mockResolvedValue({
    open: true,
    url: "http://localhost:5173",
    controlling: true,
    leaseId: "selected-lease",
    leaseExpiresAt: Date.now() + 30_000,
    data: "local-frame",
    mimeType: "image/jpeg",
    navigationId: "local-nav",
    runtime: { installed: false, installing: false, version: "pinned" },
  });
  await act(async () =>
    root.render(
      createElement(BrowserPanel, {
        cwd: "remote://macbook/repo",
        sessionId: "mac-session",
        composerSessionId: "shell-session",
        hostTarget: { kind: "local" },
        hostLabel: "This computer",
      }),
    ),
  );
  expect(container.textContent).toContain("Shared bycoda browser");
  expect(container.textContent).not.toContain("Shared host browser, This computer");
  expect(
    button("Select element and add to composer").matches(":disabled, [aria-disabled=true]"),
  ).toBe(true);
  await act(async () => button("Select element and add to composer").click());
  // The setup action renders after the blocked annotation attempt settles.
  await vi.waitFor(() => expect(button("Set up bycoda browser")).toBeDefined());
  await act(async () => button("Set up bycoda browser").click());
  expect(hostToolRequest).toHaveBeenCalledWith(
    "remote://macbook/repo",
    "browser.shared.setup",
    "browser.setup",
    {
      leaseId: "selected-lease",
      sessionId: "mac-session",
      ownerPresentationScope: expect.any(String),
    },
    { kind: "local" },
  );
  expect(hostFeatureRequest).not.toHaveBeenCalled();
  expect(
    vi.mocked(hostToolRequest).mock.calls.every((call) => call[3]?.sessionId === "mac-session"),
  ).toBe(true);
});

it("keeps same-owner browser annotation calls on the original conversation project", async () => {
  const state = {
    open: true,
    url: "http://localhost:3000",
    controlling: true,
    leaseId: "lease",
    leaseExpiresAt: Date.now() + 30_000,
    navigationId: "owner-nav",
  };
  vi.mocked(hostToolRequest).mockResolvedValue({
    ...state,
    data: "owner-frame",
    mimeType: "image/jpeg",
  });
  vi.mocked(hostFeatureRequest).mockResolvedValue({ ...state, annotationId: "selection" });
  await act(async () =>
    root.render(
      createElement(BrowserPanel, {
        cwd: "remote://macbook/repo",
        sessionId: "owner-session",
        hostTarget: { kind: "machine", machineId: "mac" },
        annotationsAllowed: true,
      }),
    ),
  );
  await act(async () => button("Select element and add to composer").click());
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "remote://macbook/repo",
    "browser.annotation",
    "browser.annotation.start",
    {
      sessionId: "owner-session",
      annotationId: undefined,
      navigationId: "owner-nav",
      leaseId: "lease",
    },
  );
});

it("clears live frames and control on a target switch and ignores a late old-host frame", async () => {
  let finish!: (value: unknown) => void;
  let frames = 0;
  vi.mocked(hostToolRequest).mockImplementation(
    async (_cwd, _capability, method, _params, target) => {
      if (target?.kind === "local") return { open: false, url: null, controlling: false };
      if (method === "browser.frame" && ++frames > 1)
        return new Promise((resolve) => {
          finish = resolve;
        });
      return {
        open: true,
        url: "https://old.test",
        controlling: true,
        leaseId: "old-lease",
        leaseExpiresAt: Date.now() + 30_000,
        data: "old-frame",
        mimeType: "image/jpeg",
      };
    },
  );
  await act(async () =>
    root.render(
      createElement(BrowserPanel, {
        cwd: "/repo",
        hostTarget: { kind: "machine", machineId: "old" },
      }),
    ),
  );
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/repo", hostTarget: { kind: "local" } })),
  );
  await act(async () =>
    finish({
      open: true,
      url: "https://old.test",
      controlling: true,
      data: "late-frame",
      mimeType: "image/jpeg",
    }),
  );
  expect(container.querySelector("img")).toBeNull();
  expect(
    container.querySelector<HTMLButtonElement>("[aria-pressed]")!.getAttribute("aria-pressed"),
  ).toBe("true");
  expect(container.textContent).not.toContain("https://old.test");
  expect(button("Open website").matches(":disabled, [aria-disabled=true]")).toBe(false);
  expect(button("Refresh frame").matches(":disabled, [aria-disabled=true]")).toBe(true);
  await act(async () => vi.advanceTimersByTime(3000));
  expect(frames).toBe(2);
  expect(hostFeatureRequest).not.toHaveBeenCalled();
});

it("applies the saved viewport after claiming an explicit initial open", async () => {
  localStorage.setItem("bycoda.toolPreferences.browserViewport.v1", JSON.stringify("phone"));
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => ({
    open: method !== "browser.status",
    controlling: true,
    leaseId: "lease",
  }));
  await act(async () =>
    root.render(
      createElement(BrowserPanel, { cwd: "/project", initialUrl: "https://example.test" }),
    ),
  );
  const calls = vi.mocked(hostFeatureRequest).mock.calls;
  const claim = calls.findIndex((call) => call[2] === "browser.claim");
  const open = calls.findIndex((call) => call[2] === "browser.open");
  const resize = calls.findIndex((call) => call[2] === "browser.resize");
  expect(claim).toBeGreaterThanOrEqual(0);
  expect(open).toBeGreaterThan(claim);
  expect(resize).toBeGreaterThan(open);
  expect(calls[resize][3]).toMatchObject({ width: 390, height: 844 });
  localStorage.removeItem("bycoda.toolPreferences.browserViewport.v1");
});

it("applies the latest viewport default when settings change before opening", async () => {
  const key = "bycoda.toolPreferences.browserViewport.v1";
  localStorage.setItem(key, JSON.stringify("phone"));
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => ({
    open: method !== "browser.status",
    controlling: true,
    leaseId: "lease",
  }));
  try {
    await act(async () =>
      root.render(
        createElement(BrowserPanel, {
          cwd: "/project",
          active: false,
          initialUrl: "https://example.test",
        }),
      ),
    );
    localStorage.setItem(key, JSON.stringify("full-hd"));
    await act(async () =>
      root.render(
        createElement(BrowserPanel, {
          cwd: "/project",
          active: true,
          initialUrl: "https://example.test",
        }),
      ),
    );
    const resize = vi
      .mocked(hostFeatureRequest)
      .mock.calls.find((call) => call[2] === "browser.resize");
    expect(resize?.[3]).toMatchObject({ width: 1920, height: 1080 });
  } finally {
    localStorage.removeItem(key);
  }
});

it("fits the page to the panel, follows it, and leaves a size an agent chose alone", async () => {
  let viewport = { width: 1280, height: 720 };
  let stage = { width: 900, height: 600 };
  using _width = vi
    .spyOn(HTMLElement.prototype, "clientWidth", "get")
    .mockImplementation(() => stage.width);
  using _height = vi
    .spyOn(HTMLElement.prototype, "clientHeight", "get")
    .mockImplementation(() => stage.height);
  const resized = new Set<() => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private targets = new Set<Element>();
      private notify = () =>
        this.deliver([...this.targets].map((target) => ({ target }) as ResizeObserverEntry));
      constructor(private deliver: (entries: ResizeObserverEntry[]) => void) {
        resized.add(this.notify);
      }
      observe(target: Element) {
        this.targets.add(target);
        queueMicrotask(this.notify);
      }
      unobserve(target: Element) {
        this.targets.delete(target);
      }
      disconnect() {
        this.targets.clear();
      }
    },
  );
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method, params) => {
    if (method === "browser.resize")
      viewport = { width: Number(params?.width), height: Number(params?.height) };
    return {
      open: true,
      controlling: true,
      leaseId: "lease",
      leaseExpiresAt: Date.now() + 600_000,
      documentId: "page",
      viewport,
    };
  });
  const resizes = () =>
    vi
      .mocked(hostFeatureRequest)
      .mock.calls.filter((call) => call[2] === "browser.resize")
      .map(([, , , params]) => `${params?.width}x${params?.height}`);
  const layout = async (width: number, height: number) => {
    stage = { width, height };
    await act(async () => {
      for (const notify of resized) notify();
      await vi.advanceTimersByTimeAsync(400);
    });
  };
  toolPreferences.browserLiveView.save(false);
  try {
    await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
    await act(async () => vi.advanceTimersByTimeAsync(400));
    expect(resizes()).toEqual(["900x600"]);
    // Dragging a divider resizes the page once, when the panel settles.
    await act(async () => {
      for (const width of [880, 860, 840]) {
        stage = { width, height: 600 };
        for (const notify of resized) notify();
        await vi.advanceTimersByTimeAsync(50);
      }
    });
    await layout(820, 600);
    expect(resizes()).toEqual(["900x600", "820x600"]);
    viewport = { width: 390, height: 844 };
    await act(async () => button("Refresh frame").click());
    await layout(700, 500);
    expect(resizes()).toHaveLength(2);
  } finally {
    localStorage.removeItem(toolPreferences.browserLiveView.key);
  }
});

it("uses the mounted home and search defaults without opening or claiming on mount", async () => {
  const home = "bycoda.toolPreferences.browserHomeUrl.v1";
  const engine = "bycoda.toolPreferences.browserSearchEngine.v1";
  localStorage.setItem(home, JSON.stringify("https://home.example"));
  localStorage.setItem(engine, JSON.stringify("google"));
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => ({
    open: method === "browser.open" || method === "browser.frame",
    controlling: method !== "browser.status",
    leaseId: "lease",
    runtime: { installed: true },
  }));
  try {
    await act(async () => root.render(createElement(BrowserPanel, { cwd: "/project" })));
    const address = container.querySelector<HTMLInputElement>("input")!;
    expect(address.value).toBe("https://home.example");
    expect(vi.mocked(hostFeatureRequest).mock.calls.map((call) => call[2])).toEqual([
      "browser.status",
    ]);
    localStorage.setItem(engine, JSON.stringify("bing"));
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        address,
        "cats & dogs",
      );
      address.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Open website").click());
    expect(
      vi.mocked(hostFeatureRequest).mock.calls.find((call) => call[2] === "browser.open")?.[3],
    ).toMatchObject({ url: "https://www.google.com/search?q=cats%20%26%20dogs" });
    expect(address.value).toBe("https://www.google.com/search?q=cats%20%26%20dogs");
  } finally {
    localStorage.removeItem(home);
    localStorage.removeItem(engine);
  }
});

it("retries a failed lease renewal and stays eligible to reconnect while visible", async () => {
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "browser.claim") throw new Error("Host unreachable");
    return {
      open: true,
      url: "http://localhost:3000/",
      controlling: true,
      leaseId: "lease",
      leaseExpiresAt: 1_030_000,
      navigationId: "page",
    };
  });
  const claims = () =>
    vi.mocked(hostFeatureRequest).mock.calls.filter((call) => call[2] === "browser.claim").length;
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "session" })),
  );
  await act(async () => vi.advanceTimersByTimeAsync(21_000));
  expect(claims()).toBe(1);
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(claims()).toBe(2);
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  const attempts = claims();
  expect(attempts).toBeGreaterThan(2);
  expect(attempts).toBeLessThanOrEqual(6);
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(claims()).toBeGreaterThan(attempts);
  await act(async () =>
    root.render(
      createElement(BrowserPanel, { cwd: "/project", sessionId: "session", active: false }),
    ),
  );
  const hiddenAttempts = claims();
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(claims()).toBe(hiddenAttempts);
  expect(
    vi
      .mocked(hostFeatureRequest)
      .mock.calls.some((call) => call[2] === "browser.claim" && call[3]?.takeover === true),
  ).toBe(false);
});

it("syncs an already-open start page to the shared Host Browser when previewRequestId updates", async () => {
  let hostOpen = false;
  let hostUrl: string | null = null;
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => ({
    open: hostOpen,
    url: hostUrl,
    controlling: false,
    heldBy: hostOpen ? "agent" : undefined,
    ...(method === "browser.frame"
      ? { data: "YWJj", mimeType: "image/jpeg", width: 1280, height: 720 }
      : {}),
  }));
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId: "session" })),
  );
  expect(container.querySelector("img")).toBeNull();
  hostOpen = true;
  hostUrl = "http://localhost:5173/dashboard";
  await act(async () =>
    root.render(
      createElement(BrowserPanel, {
        cwd: "/project",
        sessionId: "session",
        previewRequestId: "sync-1",
      }),
    ),
  );
  expect(container.querySelector("img")).toBeTruthy();
  expect(container.querySelector<HTMLInputElement>("input")?.value).toBe(
    "http://localhost:5173/dashboard",
  );
});

it("shows the Host stream for an agent page the native one does not share", async () => {
  vi.mocked(isTauri).mockReturnValue(true);
  nativePages();
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => ({
    open: true,
    url: "http://localhost:5173/agent-page",
    controlling: false,
    heldBy: "agent",
    ...(method === "browser.frame"
      ? { data: "YWJj", mimeType: "image/jpeg", width: 1280, height: 720 }
      : {}),
  }));
  await act(async () =>
    root.render(
      createElement(BrowserPanel, {
        cwd: "/project",
        sessionId: "session",
        initialUrl: "http://localhost:3000/",
      }),
    ),
  );
  expect(container.querySelector("[data-embedded-browser]")).toBeTruthy();
  await act(async () =>
    root.render(
      createElement(BrowserPanel, {
        cwd: "/project",
        sessionId: "session",
        initialUrl: "http://localhost:3000/",
        previewRequestId: "sync-2",
      }),
    ),
  );
  expect(container.querySelector("[data-embedded-browser]")).toBeNull();
  expect(container.querySelector("img")).toBeTruthy();
  expect(container.querySelector<HTMLInputElement>("input")?.value).toBe(
    "http://localhost:5173/agent-page",
  );
});

it("streams input over the frames socket without waiting and handles a refusal", async () => {
  vi.mocked(isTauri).mockReturnValue(true);
  vi.stubGlobal("createImageBitmap", vi.fn());
  const send = vi.fn(async (_message: string) => {});
  let refuse!: (message: string) => void;
  vi.mocked(openBrowserFrameStream).mockImplementation(async (_cwd, _target, _scope, onEvent) => {
    refuse = (message) => onEvent!(JSON.stringify({ type: "inputFailed", seq: 1, message }));
    return { read: () => new Promise<ArrayBuffer>(() => {}), close: async () => {}, send };
  });
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) =>
    frameAnswer(method, { documentId: "doc" }),
  );
  await act(async () =>
    root.render(
      createElement(BrowserPanel, { cwd: "remote://mac/project", sessionId: "streamed" }),
    ),
  );
  const image = mockedImage();
  await act(async () => {
    image.click();
    image.click();
  });
  expect(send.mock.calls.map(([message]) => JSON.parse(message))).toEqual([
    expect.objectContaining({ type: "input", seq: 1, documentId: "doc" }),
    expect.objectContaining({ seq: 2, input: expect.objectContaining({ kind: "click" }) }),
  ]);
  expect(inputCalls()).toHaveLength(0);
  await act(async () => refuse("Claim browser control before changing it"));
  expect(container.textContent).toContain("Claim browser control before changing it");
  await act(async () => image.click());
  expect(send).toHaveBeenCalledTimes(2);
});
