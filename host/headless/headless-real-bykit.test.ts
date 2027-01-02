import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { copyBykit } from "../../scripts/setup/bykit.mjs";
import { HeadlessPages, type HeadlessContext } from "./headless-pages";
import type { HeadlessLook, HeadlessPageInput } from "./headless-tools";

/**
 * The page check with the bykit that ships with the app (the pin in scripts/setup/bykit.mjs) and
 * a real browser. BYCODA_TEST_BYKIT names another binary, such as an unreleased build.
 */
const fixture = new URL("./fixtures/page/index.html", import.meta.url);
let folder: string;
let server: Server;
let url: string;
let pages: HeadlessPages;
let context: HeadlessContext;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "bycoda-real-bykit-"));
  const file =
    process.env.BYCODA_TEST_BYKIT ??
    (await copyBykit({ target: `${process.platform}-${process.arch}`, folder })).path;
  const html = await readFile(fixture);
  server = createServer((request, response) => {
    response.statusCode = request.url === "/" ? 200 : 404;
    response.setHeader("content-type", "text/html");
    response.end(request.url === "/" ? html : "");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  pages = new HeadlessPages({
    locate: async () => ({ file }),
    // bykit keeps the browser sandbox. Ubuntu lets only an installed Chrome create one, so on
    // Linux bykit finds that one itself.
    env: () => ({
      ...(process.platform === "linux" ? {} : { BYKIT_BROWSER: chromium.executablePath() }),
      ...process.env,
    }),
  });
  context = { projectId: "p", sessionId: folder, root: folder, authorized: async () => true };
  // The first start of a browser can take long on a busy computer; the steps then reuse it.
  const first = await pages.page({ url, timeoutSeconds: 60 }, context);
  expect(first.ok, first.text).toBe(true);
}, 150_000);

afterAll(async () => {
  await pages?.closeAll();
  server?.closeAllConnections();
  server?.close();
  await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}, 60_000);

/** Loads the fixture again, so the tests share no state. */
async function check(steps: HeadlessLook[], own: HeadlessPageInput = {}) {
  const page = await pages.page({ url, timeoutSeconds: 8, ...own, steps }, context);
  const evals = [...page.text.matchAll(/^--- eval ---\n(.*)$/gm)].map((match) => match[1]);
  return { ...page, evals };
}
const isOpen = "document.querySelector('#palette').open";

it("presses shortcuts, clicks a point and gives the page focus", async () => {
  const page = await check([
    { eval: "(document.querySelector('#next').focus(),[document.hasFocus(),...log].join())" },
    { press: ["Control+k"], eval: isOpen },
    { realClick: ["5,5"], eval: isOpen },
  ]);
  expect(page.text).not.toContain("failed");
  expect(page.evals).toEqual(["true,focus", "true", "false"]);
}, 60_000);

it("runs input and waits of a step as written, and eval last", async () => {
  const page = await check([
    { realClick: ["#open"], eval: isOpen },
    // Both steps lost a round in a measured run: the click ran before the key.
    { eval: "[...log].join()", press: ["Escape"], waitMs: 100, realClick: ["#next"] },
    { realClick: ["#open"], waitFor: "#palette[open]", fill: ["#query=a"], eval: "query.value" },
  ]);
  expect(page).toMatchObject({ ok: true });
  expect(page.evals).toEqual(["true", "Escape,focus,next", "a"]);
}, 60_000);

it("keeps one failed step from failing the next ones", async () => {
  const page = await check([
    { realClick: ["#open"] },
    { realClick: ["#next"] },
    { realClick: ["#next"], eval: "log.includes('next')" },
    { realClick: ["#outside"] },
  ]);
  expect(page.text.match(/^=== .+ ===$/gm)).toEqual([
    "=== open ===",
    "=== step 1 ===",
    "=== step 2, failed ===",
    "=== step 3 ===",
    "=== step 4 ===",
  ]);
  expect(page.text).toContain("[pressed Escape first: after the failed step, dialog#palette");
  expect(page.evals).toEqual(["true"]);
}, 60_000);

it("reports every request of the call, also one made between two steps", async () => {
  const inside = await check([{ realClick: ["#next"] }], { network: true });
  expect(inside.text).toMatch(/^=== network: 1 requests, 0 failed, 0 external ===$/m);

  const late = "setTimeout(()=>fetch('https://late.invalid/x?token=secret').catch(()=>0),150),1";
  const outside = await check(
    [{ realClick: ["#outside"], waitMs: 100 }, { eval: late, screenshot: true }, {}],
    { network: true },
  );
  expect(outside.text).toMatch(/^=== network: 3 requests, \d failed, 2 external ===$/m);
  expect(outside.text).toContain("https://outside.invalid/track");
  expect(outside.text).toContain("https://late.invalid/x");
  expect(outside.text).not.toContain("secret");
  expect(outside.text).not.toContain("--- network");
}, 60_000);
