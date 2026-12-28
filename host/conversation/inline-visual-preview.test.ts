import { expect, it, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { HostDomainRefusalError } from "../domains/context";
import type { BrowserLoader } from "../browser/shared-browser";
import { previewInlineVisual } from "./inline-visual-preview";

/** The real module; the Host types only the part of it that the shared browser uses. */
const playwright = (() => import("@playwright/test")) as unknown as BrowserLoader;

it("returns a real screenshot while keeping script interaction inside an opaque offline sandbox", async () => {
  const html = `<h1 id="title">Loading</h1><script>(async()=>{let parentAccess='denied';try{void parent.document.body;parentAccess='EXPOSED'}catch{}let network='denied';try{await fetch('https://example.invalid/probe');network='EXPOSED'}catch{}document.querySelector('#title').textContent=JSON.stringify({script:'ran',parent:parentAccess,network,native:typeof window.__TAURI_INTERNALS__})})();</script><iframe src="https://example.invalid/frame"></iframe>`;
  const result = await previewInlineVisual(
    { title: "Sandbox preview", html, height: 360 },
    { width: 728, dark: true },
    () => true,
    playwright,
  );
  expect(result.text).toContain('"script":"ran"');
  expect(result.text).toContain('"parent":"denied"');
  expect(result.text).toContain('"network":"denied"');
  expect(result.text).toContain('"native":"undefined"');
  const image = Buffer.from(result.frame.data, "base64");
  expect(image.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  expect(image.length).toBeGreaterThan(1000);
  expect(result.contentHeight).toBeGreaterThanOrEqual(80);
  expect(result.contentHeight).toBeLessThan(400);
  const out = resolve("temp/verification/2026-10-29-redesign-remainder/inline");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "agent-preview.jpg"), image);
  writeFileSync(
    join(out, "agent-preview.json"),
    JSON.stringify(
      {
        evidence:
          "real dev Chromium injected loader; optional installed Host browser runtime unverified",
        text: result.text,
        width: result.width,
        height: result.contentHeight,
      },
      null,
      2,
    ),
  );
}, 30000);

it("rechecks revocation before launch and after rendering without publishing an image", async () => {
  let checks = 0;
  await expect(
    previewInlineVisual(
      { title: "Denied", html: "<h1>Test</h1>", height: 160 },
      { width: 728, dark: true },
      () => ++checks === 1,
      playwright,
    ),
  ).rejects.toThrow("revoked");
});

it("draws with the viewer's palette and names what would read badly in the conversation", async () => {
  const preview = (html: string) =>
    previewInlineVisual(
      { title: "Criteria", html, height: 360 },
      { width: 728, dark: true, theme: { "--background": "rgb(0, 0, 0)", "--card": "#131415" } },
      () => true,
      playwright,
    );
  const heavy = await preview(
    `<style>body{background:#f6f8f7;color:#0f172a}p{font-size:11px}</style><p>Every label on this page is small</p>`,
  );
  expect(heavy.issues).toEqual([
    expect.stringContaining("rgb(246, 248, 247)"),
    expect.stringMatching(/^100% of the text is smaller than 12px \(smallest 11px\)/),
  ]);
  expect(heavy.next).toContain("Fix the issues");

  const calm = await preview(
    `<style>.card{background:var(--card)}small{font-size:11px}</style><div class="card"><p>Body text at the base size, with enough words to matter</p><small>v2</small></div><button>Save</button><output></output><script>document.querySelector('output').textContent=getComputedStyle(document.querySelector('.card')).backgroundColor+' '+(getComputedStyle(document.querySelector('button')).fontFamily===getComputedStyle(document.body).fontFamily)</script>`,
  );
  expect(calm).not.toHaveProperty("issues");
  expect(calm.text).toContain("rgb(19, 20, 21) true");
  expect(calm.next).toContain(`height ${calm.contentHeight}`);
}, 30000);

it("names a page that is cut at the side of a phone, and accepts one that reflows", async () => {
  const preview = (columns: string) =>
    previewInlineVisual(
      {
        title: "Before and after",
        html: `<style>main{display:grid;gap:12px;grid-template-columns:${columns}}</style><main><p>Before</p><p>After</p></main>`,
        height: 360,
      },
      { width: 728, dark: true },
      () => true,
      playwright,
    );
  const fixed = await preview("340px 340px");
  expect(fixed.issues).toEqual([expect.stringMatching(/^On a 360px phone the page is \d+px wide/)]);
  expect(fixed.width).toBe(728);
  const fluid = await preview("repeat(auto-fit,minmax(min(100%,240px),1fr))");
  expect(fluid).not.toHaveProperty("issues");
}, 30000);

it("reports unavailable optional runtime without installing or broadening permissions", async () => {
  await expect(
    previewInlineVisual(
      { title: "Missing", html: "test", height: 160 },
      { width: 728, dark: true },
      () => true,
      async () => {
        throw Error("Runtime not configured");
      },
    ),
  ).rejects.toThrow("Runtime not configured");
});

it("times out a page that keeps the frame busy and releases the Host-wide preview flag", async () => {
  let closed: (() => void) | undefined;
  let closes = 0;
  const frame = {
    parentFrame: () => ({}),
    waitForLoadState: async () => undefined,
    // Never answers until the browser is closed, like a frame stuck in an endless loop.
    evaluate: () =>
      new Promise((_, reject) => {
        closed = () => reject(new Error("Target closed"));
      }),
  };
  const page = {
    on: () => undefined,
    setContent: async () => undefined,
    evaluate: async () => undefined,
    frames: () => [frame],
    waitForTimeout: async () => undefined,
  };
  const browser = {
    newContext: async () => ({
      route: async () => undefined,
      routeWebSocket: async () => undefined,
      newPage: async () => page,
    }),
    close: async () => {
      closes += 1;
      closed?.();
    },
  };
  const load = async () => ({ chromium: { launch: async () => browser } }) as never;
  await expect(
    previewInlineVisual(
      { title: "Busy", html: "<p>x</p>", height: 160 },
      { width: 728, dark: true },
      () => true,
      load,
      50,
    ),
  ).rejects.toThrow("timed out");
  expect(closes).toBeGreaterThan(0);
  // The flag is free again: a later preview is not refused as already running.
  await expect(
    previewInlineVisual(
      { title: "Next", html: "x", height: 160 },
      { width: 728, dark: true },
      () => true,
      async () => {
        throw Error("Runtime not configured");
      },
    ),
  ).rejects.toThrow("Runtime not configured");
});

function fakeBrowserLoader() {
  const frame = {
    parentFrame: () => ({}),
    waitForLoadState: async () => undefined,
    evaluate: async () => ({ height: 180, characters: 0, smallCharacters: 0, smallest: 0 }),
    locator: () => ({ innerText: async () => "ready" }),
  };
  const page = {
    on: () => undefined,
    setContent: async () => undefined,
    evaluate: async () => undefined,
    frames: () => [frame],
    waitForTimeout: async () => undefined,
    setViewportSize: async () => undefined,
    screenshot: async () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
  };
  const browser = {
    newContext: async () => ({
      route: async () => undefined,
      routeWebSocket: async () => undefined,
      newPage: async () => page,
    }),
    close: async () => undefined,
  };
  return async () => ({ chromium: { launch: async () => browser } }) as never;
}

it("waits cleanly through cold-start BROWSER_INSTALLING and renders once ready", async () => {
  const readyLoad = fakeBrowserLoader();
  let ready = false;
  const setup = vi.fn(async () => {
    ready = true;
  });
  const load = vi.fn(async () => {
    if (!ready) {
      throw new HostDomainRefusalError(
        "BROWSER_INSTALLING",
        "conflict",
        true,
        "The host browser is installing automatically. Retry shortly.",
      );
    }
    return readyLoad();
  });

  const result = await previewInlineVisual(
    { title: "Cold setup", html: "<p>ok</p>", height: 180 },
    { width: 728, dark: true },
    () => true,
    load,
    5_000,
    { setup, pollIntervalMs: 10 },
  );
  expect(setup).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledTimes(2);
  expect(result.text).toBe("ready");

  // Also polls cleanly without an explicit setup hook when load() triggers background install.
  let attempts = 0;
  const polledLoad = vi.fn(async () => {
    attempts += 1;
    if (attempts < 3) {
      throw new HostDomainRefusalError(
        "BROWSER_INSTALLING",
        "conflict",
        true,
        "The host browser is installing automatically. Retry shortly.",
      );
    }
    return readyLoad();
  });
  const polled = await previewInlineVisual(
    { title: "Polled setup", html: "<p>ok</p>", height: 180 },
    { width: 728, dark: true },
    () => true,
    polledLoad,
    5_000,
    { pollIntervalMs: 10 },
  );
  expect(polledLoad).toHaveBeenCalledTimes(3);
  expect(polled.text).toBe("ready");
});

it("preserves BROWSER_INSTALLING and releases the Host-wide lock when bounded wait expires", async () => {
  const installingError = new HostDomainRefusalError(
    "BROWSER_INSTALLING",
    "conflict",
    true,
    "The host browser is installing automatically. Retry shortly.",
  );
  await expect(
    previewInlineVisual(
      { title: "Still installing", html: "<p>x</p>", height: 160 },
      { width: 728, dark: true },
      () => true,
      async () => {
        throw installingError;
      },
      120,
      { pollIntervalMs: 15, installWaitMs: 50 },
    ),
  ).rejects.toMatchObject({ code: "BROWSER_INSTALLING" });

  // Lock must be released so the next preview runs cleanly.
  const next = await previewInlineVisual(
    { title: "Recovered", html: "<p>x</p>", height: 160 },
    { width: 728, dark: true },
    () => true,
    fakeBrowserLoader(),
  );
  expect(next.text).toBe("ready");
});
