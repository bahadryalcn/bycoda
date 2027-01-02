import { PassThrough } from "node:stream";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  voiceGlobalToolAllowed,
  voiceThreadToolAllowed,
} from "../../src/shared/model/voiceToolScope";
import { roomManagementToolAllowed } from "../assistant/management/assistant-management-dispatch";
import {
  conversationAuthorizationScope,
  runConversationMcp,
  sessionConversationToolCatalog,
  validateSessionConversationTool,
} from "../conversation/conversation-tools";
import { crewToolAllowed } from "../crews/crew-tools";
import { externalMcpCatalog, managedMcpCatalog } from "../mcp/http/grant-scope";
import {
  HEADLESS_IMAGE_LIMIT_BYTES,
  HEADLESS_TEXT_LIMIT,
  HeadlessPages,
  compareVersions,
  watcherSessions,
  type BykitCommand,
} from "./headless-pages";
import { HeadlessRequests } from "./headless-network";
import {
  headlessCalls,
  headlessFirstTarget,
  headlessLooks,
  headlessPageArgs,
  headlessSessionName,
} from "./headless-tools";

const fake = fileURLToPath(new URL("./fixtures/fake-bykit.mjs", import.meta.url));
const folders: string[] = [];

describe("shutdown watcher discovery", () => {
  it("matches only this Windows binary and parses quoted paths", () => {
    const binary = "C:\\Program Files\\bycoda\\runtime\\v1\\bin\\bykit.exe";
    const other = "C:\\Program Files\\bycoda\\runtime\\v2\\bin\\bykit.exe";
    const rows = [
      {
        ExecutablePath: binary.toUpperCase(),
        CommandLine: `"${binary}" __session-watch shell-1 123 456`,
      },
      { ExecutablePath: other, CommandLine: `"${other}" __session-watch other 1 2` },
      {
        ExecutablePath: "C:\\other\\bykit.exe",
        CommandLine: '"C:\\other\\bykit.exe" __session-watch wrong 1 2',
      },
      { ExecutablePath: binary, CommandLine: `"${binary}" page --session nope` },
    ];
    expect(watcherSessions(JSON.stringify(rows), binary, true)).toEqual(["shell-1"]);
  });

  it("matches only this Unix binary and validates session names", () => {
    const binary = "/opt/bycoda/runtime/v1/bin/bykit";
    const rows = [
      `12 ${binary} __session-watch own_1 1 2`,
      "13 /opt/bycoda/runtime/v2/bin/bykit __session-watch other 1 2",
      `14 ${binary} __session-watch ../invalid 1 2`,
    ].join("\n");
    expect(watcherSessions(rows, binary, false)).toEqual(["own_1"]);
  });
});
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
function folder() {
  const path = mkdtempSync(join(tmpdir(), "headless-page-"));
  folders.push(path);
  return path;
}

function service(
  options: {
    mode?: string;
    version?: string;
    command?: BykitCommand | null;
    grace?: number;
    stepsBudgetMs?: number;
    shotBytes?: number;
  } = {},
) {
  const root = folder();
  const log = join(root, "calls.jsonl");
  const pages = new HeadlessPages({
    locate: async () =>
      options.command === null
        ? undefined
        : (options.command ?? { file: process.execPath, args: [fake] }),
    env: () => ({
      ...process.env,
      FAKE_BYKIT_LOG: log,
      FAKE_BYKIT_MODE: options.mode ?? "ok",
      FAKE_BYKIT_VERSION: options.version ?? "0.2.4",
      FAKE_BYKIT_SHOT_BYTES: String(options.shotBytes ?? 8),
    }),
    deadlineGraceMs: options.grace,
    stepsBudgetMs: options.stepsBudgetMs,
  });
  const calls = () => {
    try {
      return readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { args: string[]; cwd: string })
        .filter((call) => call.args[0] !== "--version");
    } catch {
      return [];
    }
  };
  const context = (sessionId = "session-a", projectId = "project-1") => ({
    projectId,
    sessionId,
    root,
    authorized: async () => true,
  });
  return { pages, calls, context, root };
}

describe("headless.page argv mapping", () => {
  it("maps every parameter to its bykit flag, never through a shell", () => {
    expect(
      headlessPageArgs("bc0123456789ab-main", {
        url: "http://127.0.0.1:5173/",
        text: "main",
        html: "header",
        eval: "-1 + document.title.length",
        console: true,
        hover: ["#menu"],
        click: ["#a", "-b"],
        realClick: ["#save", "12,12"],
        drag: ["#card", "#done"],
        fill: ["#search=a = b"],
        select: ["#state=open"],
        press: ["Control+k", "-"],
        waitFor: ".panel",
        waitMs: 250,
        size: "800x600",
        theme: "dark",
        timeoutSeconds: 12,
      }),
    ).toEqual([
      "page",
      "http://127.0.0.1:5173/",
      "--session=bc0123456789ab-main",
      "--all",
      "--timeout=12",
      "--html=header",
      "--eval=-1 + document.title.length",
      "--console",
      "--hover=#menu",
      "--click=#a",
      "--click=-b",
      "--real-click=#save",
      "--real-click=12,12",
      "--drag",
      "#card",
      "#done",
      "--fill=#search=a = b",
      "--select=#state=open",
      "--press=Control+k",
      "--press=-",
      "--wait-for=.panel",
      "--wait=250",
      "--size=800x600",
      "--theme=dark",
      "--text=main",
    ]);
  });

  it("puts a bare --text last and omits the url for a follow-up call", () => {
    expect(headlessPageArgs("bcx-main", { text: "" })).toEqual([
      "page",
      "--session=bcx-main",
      "--all",
      "--timeout=30",
      "--text",
    ]);
    expect(headlessPageArgs("bcx-main", { console: false })).toEqual([
      "page",
      "--session=bcx-main",
      "--all",
      "--timeout=30",
    ]);
  });
});

describe("headless.page steps", () => {
  const url = "http://127.0.0.1/";

  it("runs input and waits in the written order, and reads once at the end", () => {
    const args = (input: Parameters<typeof headlessCalls>[0]) =>
      headlessCalls(input).map((call) =>
        headlessPageArgs("s", call).filter((arg) => !/^(page|--(session|all|timeout))/.test(arg)),
      );
    // Measured: the click used to run first, under the dialog that Escape should have closed.
    expect(args({ press: ["Escape"], realClick: ["#a"], fill: ["#b=c"] })).toEqual([
      ["--press=Escape", "--real-click=#a", "--fill=#b=c"],
    ]);
    expect(
      args({ url, eval: "1", press: ["Escape"], waitMs: 300, click: ["#a"], waitFor: "#b" }),
    ).toEqual([
      [url, "--console", "--press=Escape", "--wait=300"],
      ["--eval=1", "--click=#a", "--wait-for=#b"],
    ]);
  });

  it("looks for a cover only where the real mouse comes first", () => {
    expect(headlessFirstTarget({ size: "1x1", realClick: ["#a"], press: ["b"] })).toBe("#a");
    expect(headlessFirstTarget({ drag: ["#a", "#b"] })).toBe("#a");
    for (const look of [{ press: ["Escape"], realClick: ["#a"] }, { realClick: ["5,5"] }, {}])
      expect(headlessFirstTarget(look)).toBeUndefined();
  });

  it("keeps size and theme until a step changes them and never reloads", () => {
    const looks = headlessLooks({
      url,
      label: "two",
      theme: "light",
      screenshot: true,
      steps: [{ click: ["#theme"] }, { size: "390x844" }, { theme: "dark", eval: "1" }],
    });
    expect(looks.map((look) => [look.url, look.size, look.theme, look.screenshot])).toEqual([
      [url, undefined, "light", true],
      [undefined, undefined, "light", undefined],
      [undefined, "390x844", "light", undefined],
      [undefined, "390x844", "dark", undefined],
    ]);
    for (const look of looks) expect(look).toMatchObject({ label: "two", console: true });
    // Fields that do nothing alone add no look of their own.
    expect(headlessLooks({ size: "390x844", console: true, steps: [{ text: "h1" }] })).toEqual([
      expect.objectContaining({ size: "390x844", text: "h1" }),
    ]);
  });

  it("returns every picture of one call and continues after a failed step", async () => {
    const { pages, calls, context } = service();
    const result = await pages.page(
      {
        url,
        screenshot: true,
        steps: [{ click: ["#missing"] }, { press: ["Nope"] }, { eval: "1", screenshot: true }],
      },
      context(),
    );
    expect(result).toMatchObject({ ok: false, exitCode: 1 });
    expect(result.frames).toHaveLength(2);
    expect(result.text.match(/^=== .+ ===$/gm)).toEqual([
      "=== open, picture 1 ===",
      "=== step 1, failed ===",
      "=== step 2, failed ===",
      "=== step 3, picture 2 ===",
    ]);
    expect(result.text).toContain("waiting for #missing");
    expect(result.text).toContain("--press expects a character");
    expect(calls().filter((call) => call.args.includes(url))).toHaveLength(1);
  });

  it("runs no step without the page and starts none after the time limit", async () => {
    const broken = service({ mode: "page-error" });
    const failed = await broken.pages.page({ url, steps: [{}, {}] }, broken.context());
    expect(failed.ok).toBe(false);
    expect(broken.calls()).toHaveLength(1);

    const slow = service({ stepsBudgetMs: 0 });
    const late = await slow.pages.page({ url, steps: [{}, {}] }, slow.context());
    expect(late.ok).toBe(false);
    expect(late.text).toContain("=== step 1 and later: not run");
    expect(slow.calls()).toHaveLength(1);
  });

  it("opens a URL again in a step and keeps going when that one is refused", async () => {
    const { pages, calls, context } = service();
    const steps = [{ fill: ["#name=Ada"] }, { url }, { url: "file:///C:/other.html" }, {}];
    const result = await pages.page({ url, steps }, context());
    expect(result.text.match(/^=== .+ ===$/gm)).toEqual([
      "=== open ===",
      "=== step 1 ===",
      "=== step 2 ===",
      "=== step 3, failed ===",
      "=== step 4 ===",
    ]);
    expect(calls().filter((call) => call.args.includes(url))).toHaveLength(2);
    expect(() =>
      validateSessionConversationTool("headless.page", { steps: [{ fill: ["#name"] }] }),
    ).toThrow(/fill/);
  });

  it("limits all pictures of a call together", async () => {
    const bytes = HEADLESS_IMAGE_LIMIT_BYTES / 2 + 1;
    const { pages, context } = service({ shotBytes: bytes });
    const shot = { screenshot: true };
    const result = await pages.page({ url, ...shot, steps: [shot] }, context());
    expect(result.frames).toHaveLength(1);
    expect(result.text).toContain("use a smaller size");
  });

  it("stops when the authority ends between two steps", async () => {
    const { pages, calls, context } = service();
    let checks = 0;
    const authorized = async () => ++checks < 3;
    await expect(
      pages.page({ url, steps: [{}, {}] }, { ...context(), authorized }),
    ).rejects.toThrow("Session authority revoked.");
    expect(calls()).toHaveLength(1);
  });
});

describe("headless.page process", () => {
  const url = "http://127.0.0.1:5173/";
  const input = {
    url,
    screenshot: true,
    steps: [{ click: ["#missing"] }, { eval: "1", screenshot: true }],
  };
  const kinds = (calls: { args: string[] }[]) => calls.map((call) => call.args[0]);

  it("runs a whole call in two processes, and a later one in one", async () => {
    const { pages, calls, context } = service({ version: "0.4.41" });
    const alone = service();
    const own = await alone.pages.page(input, alone.context());
    const first = await pages.page(input, context());
    // The answer is the same as from a process for each call.
    expect(first).toEqual(own);
    expect(first.frames).toHaveLength(2);
    expect(kinds(calls())).toEqual(["page", "daemon"]);
    await pages.page(input, context());
    expect(kinds(calls())).toEqual(["page", "daemon", "daemon"]);
    // Without its browser the session starts one again, outside the shared process.
    await pages.close({}, context());
    await pages.page({ url }, context());
    expect(kinds(calls()).slice(3)).toEqual(["page", "page"]);
  });

  it("uses a process for each call when the worker does not know them", async () => {
    const { pages, calls, context } = service({ version: "0.4.41", mode: "worker-old" });
    const result = await pages.page(input, context());
    expect(result.frames).toHaveLength(2);
    expect(kinds(calls()).filter((kind) => kind === "daemon")).toHaveLength(1);
  });

  it("never sends an action again after the worker ended or hung", async () => {
    const steps = [{ click: ["#pay"] }];
    const died = service({ version: "0.4.41", mode: "worker-dies" });
    const lost = await died.pages.page({ url, steps }, died.context());
    expect(lost.text).toContain("the bykit worker ended");
    expect(kinds(died.calls())).toEqual(["page", "daemon"]);

    const hung = service({ version: "0.4.41", mode: "worker-hangs", grace: 0 });
    const late = await hung.pages.page({ url, timeoutSeconds: 3, steps }, hung.context());
    expect(late.text).toContain("did not finish within");
    expect(kinds(hung.calls())).toEqual(["page", "daemon"]);
  });
});

describe("headless session names", () => {
  it("derives bc + 12 hex + label from project and session", () => {
    const name = headlessSessionName("project-1", "session-a");
    expect(name).toMatch(/^bc[0-9a-f]{12}-main$/);
    expect(headlessSessionName("project-1", "session-a")).toBe(name);
    const longest = headlessSessionName("p", "s", "abcdefghijkl");
    expect(longest.length).toBeLessThanOrEqual(27);
    expect(longest).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
    expect(headlessSessionName("project-1", "session-b")).not.toBe(name);
    expect(headlessSessionName("project-2", "session-a")).not.toBe(name);
    // The NUL separator keeps the two identities apart.
    expect(headlessSessionName("ab", "c")).not.toBe(headlessSessionName("a", "bc"));
  });

  it("keeps each conversation on its own session", async () => {
    const { pages, calls, context } = service();
    await pages.page({ url: "http://127.0.0.1/" }, context("session-a"));
    await pages.page({ url: "http://127.0.0.1/", label: "two" }, context("session-a"));
    await pages.page({}, context("session-b"));
    const sessions = calls().map((call) => call.args.find((arg) => arg.startsWith("--session=")));
    expect(sessions).toEqual([
      `--session=${headlessSessionName("project-1", "session-a")}`,
      `--session=${headlessSessionName("project-1", "session-a", "two")}`,
      `--session=${headlessSessionName("project-1", "session-b")}`,
    ]);
    // Closing B's main session never touches A's.
    await pages.close({}, context("session-b"));
    expect(pages.trackedSessions("project-1", "session-a")).toHaveLength(2);
    expect(pages.trackedSessions("project-1", "session-b")).toEqual([]);
  });

  it("never accepts a caller-supplied session name", () => {
    expect(() =>
      validateSessionConversationTool("headless.page", { session: "bcother-main" }),
    ).toThrow("headless.page: unknown or protected field");
    // Seen in a real run: `viewport`, then `size` as an object. The first refusal shows the form.
    expect(() =>
      validateSessionConversationTool("headless.page", { viewport: { width: 390, height: 844 } }),
    ).toThrow(/unknown or protected field \(viewport\)\..* size \("390x844"\)/);
    expect(() =>
      validateSessionConversationTool("headless.page", { size: { width: 390, height: 844 } }),
    ).toThrow(/headless\.page\.size: expected a text string\. .*"WIDTHxHEIGHT"/);
    for (const label of ["Main", "../x", "abcdefghijklm", ""])
      expect(() => validateSessionConversationTool("headless.page", { label }), label).toThrow();
    expect(() => validateSessionConversationTool("headless.close", { label: "a-1" })).not.toThrow();
  });
});

describe("headless.page execution", () => {
  it("runs in the conversation folder and returns bykit's output with exit 0", async () => {
    const { pages, calls, context, root } = service();
    const result = await pages.page({ url: "http://127.0.0.1/", text: "" }, context());
    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.text).toContain("�\nFixture · http://127.0.0.1/");
    expect(result.text).toContain("hello");
    // macOS reports the temp folder through its /private link.
    expect(realpathSync(calls()[0].cwd).toLowerCase()).toBe(realpathSync(root).toLowerCase());
  });

  it("returns a page error (exit 1) as text so the agent sees it", async () => {
    const { pages, context } = service({ mode: "page-error" });
    const result = await pages.page({ eval: "missing" }, context());
    expect(result).toMatchObject({ ok: false, exitCode: 1 });
    expect(result.text).toContain("page script failed: ReferenceError");
  });

  it("returns a screenshot of the same page in the same call and leaves no file behind", async () => {
    const { pages, calls, context } = service();
    const result = await pages.page(
      { url: "http://127.0.0.1/", size: "390x844", theme: "dark", screenshot: true },
      context(),
    );
    expect(result.frame).toEqual({
      mimeType: "image/png",
      data: Buffer.alloc(8, 7).toString("base64"),
    });
    const [page, shot] = calls().map((call) => call.args);
    // The picture answers the call, so console problems come with it, not the whole body text.
    expect(page).toContain("--console");
    const session = page.find((arg) => arg.startsWith("--session="));
    const out = shot.find((arg) => arg.startsWith("--out="))!;
    expect(shot).toEqual([
      "shot",
      session,
      out,
      "--wait=400",
      "--timeout=30",
      "--size=390x844",
      "--theme=dark",
    ]);
    expect(existsSync(out.slice(6))).toBe(false);
  });

  it("keeps the page result when the screenshot fails or is too large", async () => {
    const failed = service({ mode: "shot-error" });
    const broken = await failed.pages.page({ text: "", screenshot: true }, failed.context());
    expect(broken).toMatchObject({ ok: true, exitCode: 0 });
    expect(broken.frame).toBeUndefined();
    expect(broken.text).toContain("hello");
    expect(broken.text).toContain("[no screenshot: the browser closed]");

    const large = service({ shotBytes: HEADLESS_IMAGE_LIMIT_BYTES + 1 });
    const big = await large.pages.page({ text: "", screenshot: true }, large.context());
    expect(big.frame).toBeUndefined();
    expect(big.text).toContain("use a smaller size");
  });

  it("turns exit 2 into a validation error with bykit's message", async () => {
    const { pages, context } = service({ mode: "invalid" });
    await expect(pages.page({ text: "" }, context())).rejects.toThrow(
      /^Invalid headless\.page input: session bc[0-9a-f]{12}-main has no page yet: give a URL$/,
    );
  });

  it("reports another exit status as a failure", async () => {
    const { pages, context } = service({ mode: "crash" });
    await expect(pages.page({}, context())).rejects.toThrow("bykit exited with 3");
  });

  it("clips long output and says so", async () => {
    const { pages, context } = service({ mode: "big" });
    const result = await pages.page({}, context());
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThan(HEADLESS_TEXT_LIMIT + 200);
    expect(result.text).toContain(`output clipped at ${HEADLESS_TEXT_LIMIT} characters`);
  });

  it("stops a call at timeoutSeconds plus the grace deadline", async () => {
    const { pages, context } = service({ mode: "hang", grace: 200 });
    const started = Date.now();
    await expect(pages.page({ timeoutSeconds: 1 }, context())).rejects.toThrow(
      "did not finish within 1 s and was stopped",
    );
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("rejects file:// outside the conversation folder before running bykit", async () => {
    const { pages, calls, context, root } = service();
    const outside = join(folder(), "page.html");
    writeFileSync(outside, "<p>outside</p>");
    mkdirSync(join(root, "site"));
    const inside = join(root, "site", "index.html");
    writeFileSync(inside, "<p>inside</p>");
    for (const url of [
      pathToFileURL(outside).href,
      pathToFileURL(join(root, "missing.html")).href,
      "javascript:alert(1)",
      "ftp://example.com/",
      "not a url",
    ])
      await expect(pages.page({ url }, context()), url).rejects.toThrow(
        "url must be an http:// or https:// URL",
      );
    expect(calls()).toEqual([]);
    await expect(pages.page({ url: pathToFileURL(inside).href }, context())).resolves.toMatchObject(
      { ok: true },
    );
  });

  it("refuses a revoked conversation before any process starts", async () => {
    const { pages, calls, context } = service();
    await expect(
      pages.page({ url: "http://127.0.0.1/" }, { ...context(), authorized: async () => false }),
    ).rejects.toThrow("Session authority revoked");
    expect(calls()).toEqual([]);
  });
});

describe("headless.page network report", () => {
  const row = (url: string, state = "200") => `GET ${state} ${url} · Fetch · 1 B · 2 ms`;
  const section = (...rows: string[]) =>
    ["Fixture", `--- network: ${rows.length} requests, 0 failed ---`, ...rows, "--- eval ---"].join(
      "\n",
    );
  const record = (...urls: string[]) =>
    `--- eval ---\n${JSON.stringify({ host: "app.test", full: false, urls })}`;

  it("counts as external only what is neither the page's host nor this computer", () => {
    const requests = new HeadlessRequests(["https://app.test/start"]);
    const text = requests.take(
      section(
        row("https://app.test/a?q=…"),
        row("http://localhost:3000/api"),
        row("http://[::1]:3000/api"),
        row("data:image/png"),
        row("https://app.test.evil.example/x"),
        row("https://cdn.example/x", "net::ERR_FAILED (CORS MissingAllowOriginHeader)"),
        // An address that bykit hides must not pass as an internal one.
        row("https://…"),
      ),
    );
    expect(text).toBe("Fixture\n--- eval ---");
    requests.addDocument(record("https://app.test/a", "https://app.test/favicon.ico"));
    const report = requests.report().split("\n");
    expect(report[0]).toBe("=== network: 7 requests, 1 failed, 3 external ===");
    expect(report.slice(1, 4).join()).toMatch(/evil\.example.*cdn\.example.*https:\/\/…/);
  });

  it("adds what only the page saw, and says when the list may miss something", () => {
    const requests = new HeadlessRequests([]);
    requests.take(section(row("https://app.test/a")));
    requests.addDocument(record("https://app.test/a", "https://late.example/x"));
    expect(requests.report()).toContain("https://late.example/x · seen by the page");
    expect(requests.report()).not.toContain("incomplete");
    requests.addDocument(undefined);
    expect(requests.report()).toContain("may be incomplete");
  });

  it("keeps every external row in sight when a page makes many own requests", () => {
    const requests = new HeadlessRequests(["http://127.0.0.1/"]);
    const own = Array.from({ length: 200 }, (_, index) => row(`http://127.0.0.1/${index}`));
    requests.take(section(...own, row("https://cdn.example/x")));
    const report = requests.report().split("\n");
    expect(report[0]).toBe("=== network: 201 requests, 0 failed, 1 external ===");
    expect(report[1]).toContain("cdn.example");
    expect(report.at(-1)).toMatch(/^\(\+160 more/);
  });
});

describe("bykit version gate", () => {
  it("rejects 0.2.2 with a message naming the version", async () => {
    const { pages, calls, context } = service({ version: "0.2.2" });
    await expect(pages.page({ url: "http://127.0.0.1/" }, context())).rejects.toThrow(
      "headless.page needs bykit 0.2.4 or newer; this Host has 0.2.2.",
    );
    expect(calls()).toEqual([]);
    const bundled = service({
      command: { file: process.execPath, args: [fake], version: "0.2.2" },
    });
    await expect(bundled.pages.bykit()).rejects.toThrow("this Host has 0.2.2.");
  });

  it("accepts 0.2.4 and newer", async () => {
    await expect(service({ version: "0.2.4" }).pages.bykit()).resolves.toMatchObject({
      version: "0.2.4",
    });
    await expect(service({ version: "0.10.0" }).pages.bykit()).resolves.toMatchObject({
      version: "0.10.0",
    });
    expect(compareVersions("0.2.10", "0.2.4")).toBe(1);
    expect(compareVersions("0.2.4", "0.2.4")).toBe(0);
  });

  it("names a missing binary", async () => {
    await expect(service({ command: null }).pages.bykit()).rejects.toThrow(
      "this Host has none (no bundled bykit and none on PATH).",
    );
    const vanished = service({
      command: { file: join(folder(), "bykit-missing.exe"), version: "0.2.4" },
    });
    await expect(
      vanished.pages.page({ url: "http://127.0.0.1/" }, vanished.context()),
    ).rejects.toThrow("this Host has none (the bykit binary is missing).");
  });
});

describe("headless.close and shutdown", () => {
  it("closes one labelled session", async () => {
    const { pages, calls, context } = service();
    await pages.page({ url: "http://127.0.0.1/", label: "two" }, context());
    const result = await pages.close({ label: "two" }, context());
    expect(result).toMatchObject({ ok: true, exitCode: 0 });
    expect(calls().at(-1)?.args).toEqual([
      "page",
      `--session=${headlessSessionName("project-1", "session-a", "two")}`,
      "--close",
    ]);
    expect(pages.trackedSessions("project-1", "session-a")).toEqual([]);
  });

  it("closes every page of one conversation in one call, and no other conversation's", async () => {
    const { pages, calls, context } = service();
    for (const label of ["a", "b", "c"])
      await pages.page({ url: "http://127.0.0.1/", label }, context("session-a"));
    await pages.page({ url: "http://127.0.0.1/" }, context("session-b"));
    const result = await pages.close({ all: true }, context("session-a"));
    expect(result).toMatchObject({ ok: true, text: "Closed 3 of 3 pages." });
    expect(calls().filter((call) => call.args.includes("--close"))).toHaveLength(3);
    expect(pages.trackedSessions("project-1", "session-a")).toEqual([]);
    expect(pages.trackedSessions("project-1", "session-b")).toHaveLength(1);
    expect(await pages.close({ all: true }, context("session-a"))).toMatchObject({ ok: true });
  });

  it("names the pages that one call could not close and keeps them tracked", async () => {
    const { pages, context } = service({ mode: "close-incomplete" });
    for (const label of ["a", "b"])
      await pages.page({ url: "http://127.0.0.1/", label }, context());
    const result = await pages.close({ all: true }, context());
    expect(result).toMatchObject({ ok: false, exitCode: 1 });
    expect(result.text).toContain("Closed 0 of 2 pages.");
    expect(result.text).toContain("was not closed completely");
    expect(pages.trackedSessions("project-1", "session-a")).toHaveLength(2);
  });

  it("keeps a session tracked when bykit could not close it completely", async () => {
    const { pages, calls, context } = service({ mode: "close-incomplete" });
    const name = headlessSessionName("project-1", "session-a");
    await pages.page({ url: "http://127.0.0.1/" }, context());
    const result = await pages.close({}, context());
    expect(result).toMatchObject({ ok: false, exitCode: 1 });
    expect(result.text).toContain("was not closed completely");
    expect(pages.trackedSessions("project-1", "session-a")).toEqual([name]);
    // Shutdown tries the same session again.
    await pages.closeAll();
    expect(calls().filter((call) => call.args.includes("--close"))).toHaveLength(2);
  });

  it("closes every tracked session at shutdown and refuses new calls", async () => {
    const { pages, calls, context } = service();
    await pages.page({ url: "http://127.0.0.1/" }, context("session-a"));
    await pages.page({ url: "http://127.0.0.1/" }, context("session-b"));
    await pages.closeAll();
    const closed = calls()
      .filter((call) => call.args.includes("--close"))
      .map((call) => call.args[1]);
    expect(closed.sort()).toEqual(
      [
        `--session=${headlessSessionName("project-1", "session-a")}`,
        `--session=${headlessSessionName("project-1", "session-b")}`,
      ].sort(),
    );
    await expect(pages.page({}, context())).rejects.toThrow("shutting down");
  });
});

describe("headless tool exposure", () => {
  it("is a session write tool with execution effects", () => {
    for (const action of ["headless.page", "headless.close"]) {
      expect(conversationAuthorizationScope(action)).toBe("write");
      const tool = sessionConversationToolCatalog().find((entry) => entry.action === action)!;
      expect(tool.annotations.readOnlyHint).toBe(false);
      expect(tool.description).toContain("untrusted");
    }
    const managed = managedMcpCatalog().find((entry) => entry.id === "conversation:headless.page")!;
    expect(managed).toMatchObject({
      family: "headless",
      supported: true,
      effects: ["execution", "local-state"],
      cancellation: ["conversation:headless.close"],
      presentation: "none",
    });
  });

  it("stays out of voice, Room, external MCP and read-only crew scopes", () => {
    const grant = {
      id: "g",
      name: "g",
      projectId: "p",
      createdAt: 1,
      expiresAt: 2,
      scopes: { conversation: ["read", "write"] as ("read" | "write")[] },
    };
    for (const action of ["headless.page", "headless.close"]) {
      expect(voiceGlobalToolAllowed("conversation", action)).toBe(false);
      expect(voiceThreadToolAllowed("conversation", action)).toBe(false);
      expect(roomManagementToolAllowed("conversation", action)).toBe(false);
      expect(roomManagementToolAllowed("conversation", action, "project-1")).toBe(false);
      expect(externalMcpCatalog("conversation", grant).some((tool) => tool.action === action)).toBe(
        false,
      );
      expect(crewToolAllowed({ preset: "read-only" }, action)).toBe(false);
    }
  });
});

it("sends every picture of a stepped call as its own image, after one text", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let raw = "";
  output.on("data", (chunk) => (raw += String(chunk)));
  const frames = ["one", "two"].map((data) => ({ mimeType: "image/png", data }));
  const running = runConversationMcp(
    input,
    output,
    async () => ({ ok: true, exitCode: 0, text: "=== step 1, picture 1 ===", frames }),
    { codingSession: true },
  );
  const call = {
    id: "conversation:headless.page",
    input: { steps: [{ screenshot: true }, { screenshot: true }] },
  };
  input.end(
    `${JSON.stringify({ id: 1, method: "tools/call", params: { name: "conversation_tools_call", arguments: call } })}\n`,
  );
  await running;
  const { content } = JSON.parse(raw).result;
  expect(JSON.parse(content[0].text)).toEqual({
    ok: true,
    exitCode: 0,
    text: "=== step 1, picture 1 ===",
  });
  expect(content.slice(1)).toEqual(frames.map((frame) => ({ type: "image", ...frame })));
});

it("takes every look field the start text names in a step too", () => {
  // Two of five measured runs put `console` in a step and lost a round to the refusal.
  const step = { click: ["#theme"], press: ["Escape"], eval: "1", console: true };
  expect(() =>
    validateSessionConversationTool("headless.page", { console: true, steps: [step] }),
  ).not.toThrow();
  expect(headlessLooks({ steps: [{ ...step, console: false }] })[0]).toMatchObject({
    console: true,
  });
});
