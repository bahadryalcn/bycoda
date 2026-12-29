// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const native = vi.hoisted(() => ({
  tauri: true,
  invoke: vi.fn<() => Promise<string[]>>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => native.tauri,
  invoke: () => native.invoke(),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.resetModules();
  native.tauri = true;
  native.invoke.mockReset();
  delete (window as { queryLocalFonts?: unknown }).queryLocalFonts;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("installedFonts", () => {
  it("distinguishes rejected reads from unavailable, avoids auto-retry on resubscription, deduplicates concurrent retries, and caches success", async () => {
    native.invoke.mockRejectedValueOnce(new Error("font query failed"));
    const mod = await import("./installedFonts");

    const seen: string[] = [];
    function Subscriber({ tag }: { tag: string }) {
      const fonts = mod.useInstalledFonts();
      seen.push(`${tag}:${fonts.status}:${fonts.all.length}`);
      return createElement("div", { "data-tag": tag }, `${fonts.status}:${fonts.all.join(",")}`);
    }

    await act(async () => root.render(createElement(Subscriber, { tag: "first" })));
    await flush();
    expect(native.invoke).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe("error:");

    // Unmount and resubscribe: must stay in error without automatically re-prompting.
    await act(async () => root.render(null));
    await act(async () => root.render(createElement(Subscriber, { tag: "second" })));
    await flush();
    expect(native.invoke).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe("error:");

    // Concurrent user-triggered retries share one in-flight call and notify all subscribers.
    let resolveRetry!: (fonts: string[]) => void;
    native.invoke.mockReturnValueOnce(
      new Promise<string[]>((resolve) => {
        resolveRetry = resolve;
      }),
    );
    await act(async () =>
      root.render(
        createElement(
          "div",
          null,
          createElement(Subscriber, { tag: "a" }),
          createElement(Subscriber, { tag: "b" }),
        ),
      ),
    );

    let p1!: Promise<void>;
    let p2!: Promise<void>;
    await act(async () => {
      p1 = mod.retryInstalledFonts();
      p2 = mod.retryInstalledFonts();
    });
    expect(native.invoke).toHaveBeenCalledTimes(2);
    expect(container.textContent).toBe("loading:loading:");

    await act(async () => {
      resolveRetry(["Cascadia Code", "Segoe UI"]);
      await Promise.all([p1, p2]);
    });
    expect(container.textContent).toBe("ready:Cascadia Code,Segoe UIready:Cascadia Code,Segoe UI");

    // Once ready, subsequent retries and subscriptions reuse the cached result.
    await act(async () => {
      await mod.retryInstalledFonts();
    });
    expect(native.invoke).toHaveBeenCalledTimes(2);
  });

  it("reports unavailable (not error) when browser Local Font Access API is unsupported or native list is empty", async () => {
    native.tauri = false;
    const browserMod = await import("./installedFonts");
    function Reader() {
      const fonts = browserMod.useInstalledFonts();
      return createElement("div", null, fonts.status);
    }
    await act(async () => root.render(createElement(Reader)));
    await flush();
    expect(container.textContent).toBe("unavailable");
    expect(native.invoke).not.toHaveBeenCalled();

    vi.resetModules();
    native.tauri = true;
    native.invoke.mockResolvedValueOnce([]);
    const linuxMod = await import("./installedFonts");
    function LinuxReader() {
      const fonts = linuxMod.useInstalledFonts();
      return createElement("div", null, fonts.status);
    }
    await act(async () => root.render(createElement(LinuxReader)));
    await flush();
    expect(container.textContent).toBe("unavailable");
  });
});
