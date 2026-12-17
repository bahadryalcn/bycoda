// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { BrowserPanel } from "./BrowserPanel";
import { hostFeatureRequest } from "../connections/model/hostFeatureClient";
import { registerBrowserComposer } from "./browserComposer";
import { writeBrowserDraftTransfer } from "./browserDraftTransfer";
import { SELECTION_PROBE_MS } from "./hooks/useBrowserSelectionProbe";

vi.mock("../connections/model/hostFeatureClient", () => ({ hostFeatureRequest: vi.fn() }));
let container: HTMLDivElement, root: Root;
let state: Record<string, unknown>;
const element = {
  tag: "button",
  text: "Save",
  selector: "body > button",
  path: "body > button",
  ancestry: [],
  computedStyle: {},
  bounds: { x: 10, y: 20, width: 100, height: 40 },
  center: { x: 60, y: 40 },
};
const selection = {
  id: "selection",
  sessionId: "host",
  projectId: "project",
  navigationId: "nav",
  pageUrl: "https://example.test/",
  capturedAt: "now",
  viewport: { width: 1280, height: 720, scrollX: 0, scrollY: 0 },
  devicePixelRatio: 1,
  element,
  trust: "untrusted-page-data",
  limitations: [],
  screenshot: { data: "YWJj", mimeType: "image/jpeg", width: 1280, height: 720 },
};
const button = (name: string) =>
  Array.from(document.body.querySelectorAll("button")).find(
    (el) => el.textContent === name || el.getAttribute("aria-label") === name,
  )!;
it("keeps a newer retained capture comment and its annotation scope after older delivery", async () => {
  const receive = vi.fn((_file: unknown) => true);
  const stop = registerBrowserComposer("/project", "shell", receive);
  try {
    await render();
    await start();
    await select();
    await act(async () => button("Keep selection and select another").click());
    await act(async () => button("Selected browser element").click());
    const field =
      document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Selection 1"]') ??
      document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!;
    const type = (value: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
          field,
          value,
        );
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    type("Submitted comment");
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = vi.mocked(hostFeatureRequest).getMockImplementation()!;
    vi.mocked(hostFeatureRequest).mockImplementation(async (...args) => {
      if (args[2] === "browser.annotation.read") await waiting;
      return original(...args);
    });
    await act(async () => button("Add selection to composer").click());
    type("New unsent comment");
    await act(async () => {
      release();
    });
    expect(receive).toHaveBeenCalledOnce();
    expect(receive.mock.calls[0][0]).toMatchObject({
      browserAnnotation: { comment: "Submitted comment" },
    });
    expect(field.value).toBe("New unsent comment");
    expect(
      vi
        .mocked(hostFeatureRequest)
        .mock.calls.some((call) => call[2] === "browser.annotation.cancel"),
    ).toBe(false);
  } finally {
    stop();
  }
});
async function render(sessionId = "host", composerSessionId = "shell") {
  await act(async () =>
    root.render(createElement(BrowserPanel, { cwd: "/project", sessionId, composerSessionId })),
  );
}
async function start() {
  await act(async () => button("Select element and add to composer").click());
}
async function select() {
  const img = container.querySelector("img")!;
  vi.spyOn(img, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 640,
    height: 360,
  } as DOMRect);
  await act(async () =>
    img.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 30, clientY: 20 })),
  );
}
beforeEach(() => {
  writeBrowserDraftTransfer("/project", "host", "project", { comment: "" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  state = {
    open: true,
    url: "https://example.test/",
    controlling: true,
    leaseId: "lease",
    leaseExpiresAt: 31000,
    navigationId: "nav",
  };
  vi.mocked(hostFeatureRequest)
    .mockReset()
    .mockImplementation(async (_cwd, _cap, method) => {
      if (method === "browser.annotation.start") state.annotationId = "annotation";
      if (method === "browser.annotation.cancel") delete state.annotationId;
      return {
        ...state,
        ...(method === "browser.frame"
          ? { data: "YWJj", mimeType: "image/jpeg", width: 1280, height: 720 }
          : {}),
        ...(method === "browser.annotation.select" || method === "browser.annotation.read"
          ? { selection }
          : {}),
      };
    });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("hides the selection dialog while its conversation is hidden", async () => {
  await render();
  await start();
  await select();
  expect(
    document.querySelector('[role="dialog"][aria-label="Selected browser element"]'),
  ).not.toBeNull();
  await act(async () =>
    root.render(
      createElement(BrowserPanel, {
        cwd: "/project",
        sessionId: "host",
        composerSessionId: "shell",
        active: false,
      }),
    ),
  );
  expect(
    document.querySelector('[role="dialog"][aria-label="Selected browser element"]'),
  ).toBeNull();
});

it("routes selection clicks to inspection, then only adds a draft attachment after review", async () => {
  const receive = vi.fn(() => true);
  const stop = registerBrowserComposer("/project", "shell", receive);
  try {
    await render();
    await start();
    await select();
    expect(hostFeatureRequest).toHaveBeenCalledWith(
      "/project",
      "browser.annotation",
      "browser.annotation.select",
      {
        sessionId: "host",
        annotationId: "annotation",
        navigationId: "nav",
        leaseId: "lease",
        x: 60,
        y: 40,
      },
    );
    expect(
      vi.mocked(hostFeatureRequest).mock.calls.some((call) => call[2] === "browser.input"),
    ).toBe(false);
    expect(receive).not.toHaveBeenCalled();
    expect(container.querySelector('[data-selected="true"]')).not.toBeNull();
    await act(async () => button("Add selection to composer").click());
    expect(receive).toHaveBeenCalledOnce();
    expect(receive.mock.calls[0][0]).toMatchObject({
      browserAnnotation: { sessionId: "host", projectId: "project" },
    });
    expect(container.textContent).toContain("Added to composer");
  } finally {
    stop();
  }
});

it("revalidates each saved capture before adding multiple selections", async () => {
  let selected = 0;
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _cap, method, params) => {
    if (method === "browser.annotation.start") state.annotationId = "annotation";
    const id =
      method === "browser.annotation.select" ? `capture-${++selected}` : String(params?.captureId);
    return {
      ...state,
      ...(method === "browser.frame"
        ? { data: "YWJj", mimeType: "image/jpeg", width: 1280, height: 720 }
        : {}),
      ...(method === "browser.annotation.select" || method === "browser.annotation.read"
        ? { selection: { ...selection, id } }
        : {}),
    };
  });
  const receive = vi.fn(() => true);
  const stop = registerBrowserComposer("/project", "shell", receive);
  try {
    await render();
    await start();
    await select();
    await act(async () => button("Keep selection and select another").click());
    await select();
    await act(async () => button("Add selection to composer").click());
    const ids = vi
      .mocked(hostFeatureRequest)
      .mock.calls.filter((call) => call[2] === "browser.annotation.read")
      .map((call) => call[3]?.captureId);
    expect(ids).toEqual(["capture-1", "capture-2"]);
    expect(receive).toHaveBeenCalledTimes(2);
  } finally {
    stop();
  }
});

it("does not resend an accepted capture after a later delivery fails", async () => {
  let selected = 0;
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _cap, method, params) => {
    if (method === "browser.annotation.start") state.annotationId = "annotation";
    const id =
      method === "browser.annotation.select" ? `capture-${++selected}` : String(params?.captureId);
    return {
      ...state,
      ...(method === "browser.frame"
        ? { data: "YWJj", mimeType: "image/jpeg", width: 1280, height: 720 }
        : {}),
      ...(method === "browser.annotation.select" || method === "browser.annotation.read"
        ? { selection: { ...selection, id } }
        : {}),
    };
  });
  const receive = vi
    .fn()
    .mockReturnValueOnce(true)
    .mockReturnValueOnce(false)
    .mockReturnValue(true);
  const stop = registerBrowserComposer("/project", "shell", receive);
  try {
    await render();
    await start();
    await select();
    await act(async () => button("Keep selection and select another").click());
    await select();
    await act(async () => button("Add selection to composer").click());
    await act(async () => button("Retry adding selection").click());
    const ids = vi
      .mocked(hostFeatureRequest)
      .mock.calls.filter((call) => call[2] === "browser.annotation.read")
      .map((call) => call[3]?.captureId);
    expect(ids).toEqual(["capture-1", "capture-2", "capture-2"]);
  } finally {
    stop();
  }
});
it("uses the same toolbar button to exit picking and resumes page input", async () => {
  await render();
  const toggle = button("Select element and add to composer");
  await start();
  expect(button("Cancel selection")).toBe(toggle);
  await act(async () => toggle.click());
  await select();
  expect(vi.mocked(hostFeatureRequest).mock.calls.at(-1)?.[2]).toBe("browser.input");
});

it("clears on remove, Escape, navigation and lease loss", async () => {
  await render();
  await start();
  await select();
  await act(async () => button("Remove selection").click());
  expect(document.body.querySelector(".host-browser-selection textarea")).toBeNull();
  await select();
  await act(async () =>
    container
      .querySelector("img")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(document.body.querySelector(".host-browser-selection textarea")).toBeNull();
  expect(state.annotationId).toBeUndefined();
  expect(button("Cancel selection")).toBeUndefined();
  await start();
  await select();
  state.navigationId = "next";
  delete state.annotationId;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SELECTION_PROBE_MS);
  });
  expect(document.body.querySelector(".host-browser-selection textarea")).toBeNull();
  expect(container.querySelector("img")?.tabIndex).toBe(-1);
  state.navigationId = "nav";
  await act(async () => button("Refresh frame").click());
  await start();
  await select();
  await act(async () => {
    vi.advanceTimersByTime(30_000);
  });
  expect(button("Cancel selection")).toBeUndefined();
  expect(
    button("Select element and add to composer").matches(":disabled, [aria-disabled=true]"),
  ).toBe(true);
});
const statusCalls = () =>
  vi.mocked(hostFeatureRequest).mock.calls.filter((call) => call[2] === "browser.status").length;
const cancelCalls = () =>
  vi.mocked(hostFeatureRequest).mock.calls.filter((call) => call[2] === "browser.annotation.cancel")
    .length;
/** Makes `browser.status` reject while `down.value` is set; every other call is unchanged. */
function failStatusWhile(down: { value: boolean }) {
  const original = vi.mocked(hostFeatureRequest).getMockImplementation()!;
  vi.mocked(hostFeatureRequest).mockImplementation(async (...args) => {
    if (down.value && args[2] === "browser.status") throw new Error("host unreachable");
    return original(...args);
  });
}
it("polls selection status every few seconds instead of every second", async () => {
  await render();
  await start();
  const before = statusCalls();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SELECTION_PROBE_MS - 1);
  });
  expect(statusCalls()).toBe(before);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(statusCalls()).toBe(before + 1);
});
it("keeps the selection through a transient status failure and clears the connection notice", async () => {
  await render();
  await start();
  const down = { value: true };
  failStatusWhile(down);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SELECTION_PROBE_MS);
  });
  expect(button("Cancel selection")).toBeDefined();
  expect(cancelCalls()).toBe(0);
  expect(document.body.textContent).toContain("Connection to the Host is unstable");
  expect(document.body.textContent).not.toContain("Selection expired");
  down.value = false;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(button("Cancel selection")).toBeDefined();
  expect(cancelCalls()).toBe(0);
  expect(document.body.textContent).not.toContain("Connection to the Host is unstable");
});
it("gives the selection up with a connection message after repeated status failures", async () => {
  await render();
  await start();
  failStatusWhile({ value: true });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SELECTION_PROBE_MS + 2000 * 2);
  });
  expect(button("Cancel selection")).toBeUndefined();
  expect(cancelCalls()).toBe(1);
  expect(document.body.textContent).toContain("Connection to the Host was lost");
});
it("still ends the selection when the Host reports it is no longer selecting", async () => {
  await render();
  await start();
  delete state.annotationId;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SELECTION_PROBE_MS);
  });
  expect(button("Cancel selection")).toBeUndefined();
  expect(document.body.textContent).toContain("Selection expired");
  expect(document.body.textContent).not.toContain("Connection to the Host");
});
it("preserves the element and comment when its compact editor closes", async () => {
  await render();
  await start();
  await select();
  const textarea = document.body.querySelector(".host-browser-selection textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      textarea,
      "Make this action easier to find.",
    );
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(document.body.querySelector(".host-browser-selection textarea")).toBeNull();
  expect(container.querySelector('[data-selected="true"]')).not.toBeNull();
  await act(async () => button("Selected browser element").click());
  expect(document.body.querySelector(".host-browser-selection textarea")!.value).toBe(
    "Make this action easier to find.",
  );
  expect(
    vi
      .mocked(hostFeatureRequest)
      .mock.calls.some((call) => call[2] === "browser.annotation.cancel"),
  ).toBe(false);
});
it("ignores a late capture after the target conversation changes", async () => {
  await render();
  await start();
  let finish!: (value: unknown) => void;
  vi.mocked(hostFeatureRequest).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const img = container.querySelector("img")!;
  vi.spyOn(img, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 640,
    height: 360,
  } as DOMRect);
  act(() =>
    img.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 30, clientY: 20 })),
  );
  await act(async () => {});
  await render("other-host", "other-shell");
  await act(async () => {
    finish({ ...state, selection });
  });
  expect(document.body.querySelector(".host-browser-selection textarea")).toBeNull();
  expect(button("Cancel selection")).toBeUndefined();
});

it("inspects the latest hover point when an earlier host read finishes slowly", async () => {
  await render();
  await start();
  const img = container.querySelector("img")!;
  vi.spyOn(img, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 640,
    height: 360,
  } as DOMRect);
  let finish!: (value: unknown) => void;
  vi.mocked(hostFeatureRequest).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  act(() =>
    img.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 30, clientY: 20 })),
  );
  await act(async () => {
    vi.advanceTimersByTime(100);
  });
  act(() =>
    img.dispatchEvent(
      new PointerEvent("pointermove", { bubbles: true, clientX: 200, clientY: 20 }),
    ),
  );
  await act(async () => {
    vi.advanceTimersByTime(100);
  });
  const next = { ...element, bounds: { ...element.bounds, x: 200 } };
  vi.mocked(hostFeatureRequest).mockImplementationOnce(async () => ({ ...state, hover: next }));
  await act(async () => {
    finish({ ...state, hover: element });
  });
  await act(async () => {
    vi.advanceTimersByTime(100);
  });
  expect(
    container
      .querySelector<HTMLElement>('[data-selected="false"]')
      ?.style.getPropertyValue("--inspector-inline-start"),
  ).toBe("15.625%");
  expect(hostFeatureRequest).toHaveBeenLastCalledWith(
    "/project",
    "browser.annotation",
    "browser.annotation.hover",
    {
      sessionId: "host",
      annotationId: "annotation",
      navigationId: "nav",
      leaseId: "lease",
      x: 400,
      y: 40,
    },
  );
});
