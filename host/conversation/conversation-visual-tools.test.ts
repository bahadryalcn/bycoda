import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { callVisualConversationTool } from "./conversation-visual-tools";
import { validateConversationTool } from "./conversation-tools";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true })));
const root = () => {
  const path = mkdtempSync(join(tmpdir(), "bycoda-inline-"));
  roots.push(path);
  return path;
};
const allow = () => true;

it("saves only on explicit instruction through its own relay without applying or rendering", async () => {
  const saveBackground = vi.fn(async () => ({
    saved: true,
    applied: false,
    designId: "saved-one",
  }));
  const applyBackground = vi.fn();
  const input = {
    title: "Robotun adası",
    html: "<b>island</b>",
    target: "global",
    confirmed: true,
  };
  expect(validateConversationTool("visuals.saveBackground", input)).toBeUndefined();
  await expect(
    callVisualConversationTool(
      root(),
      "visuals.saveBackground",
      { ...input, confirmed: false },
      allow,
      { saveBackground },
    ),
  ).rejects.toThrow("Explicit owner");
  await expect(
    callVisualConversationTool(
      root(),
      "visuals.saveBackground",
      { ...input, designId: "one" },
      allow,
      { saveBackground },
    ),
  ).rejects.toThrow("version");
  expect(saveBackground).not.toHaveBeenCalled();
  expect(
    await callVisualConversationTool(root(), "visuals.saveBackground", input, allow, {
      saveBackground,
      applyBackground,
    }),
  ).toMatchObject({ saved: true, applied: false });
  expect(saveBackground).toHaveBeenCalledExactlyOnceWith(input);
  expect(applyBackground).not.toHaveBeenCalled();
});

it("reads current background through authenticated desktop without requiring workspace HTML", async () => {
  const input = { target: "project", offset: 32000, expectedPath: "/assets/scene.html" };
  const requests: Record<string, unknown>[] = [];
  const options = {
    readBackground: async (request: Record<string, unknown>) => {
      requests.push(request);
      return { kind: "html", html: "part", visualScheme: { dark: true, theme: {} } };
    },
  };
  expect(validateConversationTool("visuals.background", input)).toBeUndefined();
  const reply = await callVisualConversationTool(
    root(),
    "visuals.background",
    input,
    allow,
    options,
  );
  expect(reply).toMatchObject({
    kind: "html",
    html: "part",
    threeCapabilities: expect.arrayContaining(["CircleGeometry", "PointLight"]),
  });
  // The palette is for the preview renderer, not for the agent's context.
  expect(reply).not.toHaveProperty("visualScheme");
  expect(requests).toEqual([input]);
  await expect(
    callVisualConversationTool(root(), "visuals.background", input, () => false, options),
  ).rejects.toThrow("revoked");
  expect(requests).toHaveLength(1);
});

it("applies only an owner-directed validated confined source through the desktop", async () => {
  const cwd = root();
  writeFileSync(join(cwd, "scene.html"), "<b>Quiet scene</b>");
  const input = { title: "Quiet", path: "scene.html", target: "project", confirmed: true };
  const calls: Record<string, unknown>[] = [];
  const options = {
    applyBackground: async (request: Record<string, unknown>) => {
      calls.push(request);
      return { applied: true };
    },
  };
  expect(validateConversationTool("visuals.applyBackground", input)).toBeUndefined();
  await expect(
    callVisualConversationTool(
      cwd,
      "visuals.applyBackground",
      { ...input, confirmed: false },
      allow,
      options,
    ),
  ).rejects.toThrow("Explicit");
  await expect(
    callVisualConversationTool(
      cwd,
      "visuals.applyBackground",
      { ...input, path: "../outside.html" },
      allow,
      options,
    ),
  ).rejects.toThrow();
  expect(calls).toHaveLength(0);
  expect(
    await callVisualConversationTool(cwd, "visuals.applyBackground", input, allow, options),
  ).toEqual({ applied: true });
  expect(calls).toEqual([
    { html: "<b>Quiet scene</b>", title: "Quiet", target: "project", confirmed: true },
  ]);
  await expect(
    callVisualConversationTool(cwd, "visuals.applyBackground", input, () => false, options),
  ).rejects.toThrow("revoked");
});

it("applies a 1.5 MiB workspace background that the 1 MiB preview cap would refuse", async () => {
  const cwd = root();
  const html = `<!--${"a".repeat(1_500_000)}--><b>Big</b>`;
  writeFileSync(join(cwd, "big.html"), html);
  const calls: Record<string, unknown>[] = [];
  await callVisualConversationTool(
    cwd,
    "visuals.applyBackground",
    { title: "Big", path: "big.html", target: "project", confirmed: true },
    allow,
    {
      applyBackground: async (request: Record<string, unknown>) => {
        calls.push(request);
        return { applied: true };
      },
    },
  );
  expect(calls).toHaveLength(1);
  expect(calls[0]?.html).toBe(html);
});

it("renders a workspace visual over 512,000 bytes that stays within 512,000 characters", async () => {
  const cwd = root();
  const html = `<!--${"ç".repeat(300_000)}--><b>Wide</b>`;
  expect(Buffer.byteLength(html, "utf8")).toBeGreaterThan(512_000);
  writeFileSync(join(cwd, "wide.html"), html);
  const dataDir = root();
  const published = (await callVisualConversationTool(
    cwd,
    "visuals.render",
    { title: "Wide", path: "wide.html" },
    allow,
    { dataDir },
  )) as { bycodaInlineVisual: { id: string } };
  const body = readFileSync(
    join(dataDir, "inline-visuals", `${published.bycodaInlineVisual.id}.json`),
    "utf8",
  );
  expect(JSON.parse(body)).toMatchObject({ html });
});

it.each(["light", "dark"])(
  "uses project UI colors in %s previews and freezes both palettes",
  async (appearance) => {
    const cwd = root();
    const dataDir = root();
    writeFileSync(
      join(cwd, "globals.css"),
      `
    @theme { --font-sans: var(--font-ibm-plex-sans), sans-serif; }
    :root { --background: 0 0% 100%; --foreground: #111; --radius: 0.75rem;
      --primary: #008080; --accent: url(https://example.org); --info: </style><script>bad()</script>; }
    .dark { --background: #222; --primary: #88ffaa; }
    .dark .other { --primary: #bad; }
  `,
    );
    const input = {
      title: "Editor",
      html: `<!doctype html><body data-project-ui><button class="primary">Save</button>
    <script>document.body.append(getComputedStyle(document.querySelector('button')).backgroundColor)</script>`,
    };
    const preview = await callVisualConversationTool(
      cwd,
      "visuals.preview",
      { ...input, appearance },
      allow,
      {
        browser: {
          load: () =>
            import("@playwright/test") as unknown as ReturnType<
              import("../browser/shared-browser").BrowserLoader
            >,
          status: async () => ({ installed: true, installing: false }),
          setup: async () => {
            throw new Error("Unexpected setup");
          },
        },
      },
    );
    expect(preview).toMatchObject({
      text: expect.stringContaining(
        appearance === "dark" ? "rgb(136, 255, 170)" : "rgb(0, 128, 128)",
      ),
    });
    const result = (await callVisualConversationTool(
      cwd,
      "visuals.render",
      { ...input, height: 240 },
      allow,
      { dataDir },
    )) as { bycodaInlineVisual: { id: string } };
    const { html } = JSON.parse(
      readFileSync(join(dataDir, "inline-visuals", result.bycodaInlineVisual.id + ".json"), "utf8"),
    );
    expect(html).toContain("--background:light-dark(hsl(0 0% 100%),#222)");
    expect(html).toContain("--radius:0.75rem");
    expect(html).toContain('"ibm plex sans"');
    expect(html).not.toMatch(/example.org|bad\(\)|#bad/);
  },
);

it("publishes an immutable workspace snapshot and preview does not publish", async () => {
  const cwd = root();
  writeFileSync(join(cwd, "chart.html"), "<h1>Original</h1>");
  const input = { title: "Chart", path: "chart.html" };
  const preview = await callVisualConversationTool(cwd, "visuals.preview", input, allow, {
    browser: {
      load: () =>
        import("@playwright/test") as unknown as ReturnType<
          import("../browser/shared-browser").BrowserLoader
        >,
      status: async () => ({ installed: true, installing: false }),
      setup: async () => {
        throw new Error("Installed runtime must not be set up again");
      },
    },
  });
  expect(preview).not.toHaveProperty("bycodaInlineVisual");
  expect(preview).toMatchObject({ width: 728, console: [] });
  const dataDir = root();
  const published = (await callVisualConversationTool(
    cwd,
    "visuals.render",
    { ...input, height: 200 },
    allow,
    { dataDir },
  )) as { bycodaInlineVisual: { id: string } };
  writeFileSync(join(cwd, "chart.html"), "<h1>Changed</h1>");
  const { id } = published.bycodaInlineVisual;
  expect(published.bycodaInlineVisual).toEqual({
    version: 2,
    id,
    title: "Chart",
    height: 200,
  });
  const body = readFileSync(join(dataDir, "inline-visuals", `${id}.json`), "utf8");
  expect(createHash("sha256").update(body).digest("hex")).toBe(id);
  expect(JSON.parse(body)).toMatchObject({
    html: "<h1>Original</h1>",
    title: "Chart",
  });
});

it("previews in the viewer's mode and palette, and with the app default when no window answers", async () => {
  const input = {
    title: "Ground",
    html: `<output></output><script>document.querySelector('output').textContent=getComputedStyle(document.body).backgroundColor</script>`,
  };
  const browser = {
    load: () =>
      import("@playwright/test") as unknown as ReturnType<
        import("../browser/shared-browser").BrowserLoader
      >,
    status: async () => ({ installed: true, installing: false }),
    setup: async () => undefined,
  };
  const preview = (readTheme: () => Promise<unknown>, appearance?: string) =>
    callVisualConversationTool(
      root(),
      "visuals.preview",
      { ...input, ...(appearance ? { appearance } : {}) },
      allow,
      { browser, readTheme },
    );
  const viewer = async () => ({ dark: false, theme: { "--background": "rgb(250, 240, 230)" } });
  expect(await preview(viewer)).toMatchObject({
    appearance: "light",
    palette: "viewer",
    text: "rgb(250, 240, 230)",
  });
  // The viewer's light colors say nothing about the dark mode the agent asked for.
  expect(await preview(viewer, "dark")).toMatchObject({
    appearance: "dark",
    palette: "app default",
  });
  expect(
    await preview(async () => {
      throw new Error("Desktop is not connected.");
    }),
  ).toMatchObject({ appearance: "dark", palette: "app default" });
}, 30000);

it("keeps workspace and authenticated session authority over file publication", async () => {
  const cwd = root(),
    other = root();
  writeFileSync(join(other, "private.html"), "secret");
  await expect(
    callVisualConversationTool(
      cwd,
      "visuals.render",
      { title: "Other", path: join(other, "private.html") },
      allow,
    ),
  ).rejects.toThrow();
  await expect(
    callVisualConversationTool(
      cwd,
      "visuals.render",
      { title: "Chart", html: "<h1>Chart</h1>" },
      () => false,
    ),
  ).rejects.toThrow("revoked");
  let checks = 0;
  await expect(
    callVisualConversationTool(
      cwd,
      "visuals.render",
      { title: "Chart", html: "<h1>Chart</h1>" },
      () => ++checks === 1,
    ),
  ).rejects.toThrow("revoked");
  expect(() =>
    validateConversationTool("visuals.render", {
      title: "Chart",
      html: "test",
      sessionId: "other",
    }),
  ).toThrow();
});

it("rejects ambiguous source and oversized JSON before a provider can truncate it", async () => {
  const cwd = root();
  await expect(
    callVisualConversationTool(
      cwd,
      "visuals.render",
      { title: "Chart", html: "html", path: "a.html" },
      allow,
    ),
  ).rejects.toThrow("exactly one");
  await expect(
    callVisualConversationTool(
      cwd,
      "visuals.render",
      { title: "Chart", html: "x".repeat(512_001) },
      allow,
    ),
  ).rejects.toThrow("512000");
  await expect(
    callVisualConversationTool(cwd, "visuals.render", { title: "Chart", html: "<b>x</b>" }, allow),
  ).rejects.toThrow("storage is unavailable");
});

it("starts the one-time preview browser setup in the background and answers without waiting", async () => {
  let setups = 0;
  let finish: () => void = () => {};
  const browser = {
    load: async () => {
      throw new Error("Preview must not load a missing runtime");
    },
    status: async () => ({ installed: false, installing: setups > 0, lastError: "npm missing" }),
    setup: () => {
      setups++;
      return new Promise<void>((done) => (finish = done));
    },
  };
  const result = await callVisualConversationTool(
    root(),
    "visuals.preview",
    { title: "Chart", html: "<b>x</b>" },
    allow,
    { browser },
  );
  expect(result).toMatchObject({ ready: false, installing: true, previousError: "npm missing" });
  expect(setups).toBe(1);
  finish();
  await expect(
    callVisualConversationTool(
      root(),
      "visuals.preview",
      { title: "Chart", html: "<b>x</b>" },
      () => false,
      { browser },
    ),
  ).rejects.toThrow("revoked");
  expect(setups).toBe(1);
});

it("counts background HTML in UTF-8 bytes, not characters", async () => {
  const saveBackground = vi.fn(async () => ({ saved: true }));
  const base = { title: "Wide", target: "global", confirmed: true };
  // 1,048,577 two-byte characters is 2,097,154 bytes: under the character cap, over the byte cap.
  await expect(
    callVisualConversationTool(
      root(),
      "visuals.saveBackground",
      { ...base, html: "é".repeat(1_048_577) },
      allow,
      { saveBackground },
    ),
  ).rejects.toThrow("limit is 2 MiB");
  expect(saveBackground).not.toHaveBeenCalled();
  await callVisualConversationTool(
    root(),
    "visuals.saveBackground",
    { ...base, html: "é".repeat(1_048_576) },
    allow,
    { saveBackground },
  );
  expect(saveBackground).toHaveBeenCalledTimes(1);
  expect(() =>
    validateConversationTool("visuals.saveBackground", {
      ...base,
      title: "t".repeat(41),
      html: "<b>x</b>",
    }),
  ).toThrow();
});
