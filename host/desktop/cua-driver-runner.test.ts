import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HostStore } from "../store";
import { HostDesktopControl } from "./desktop-control-host";
import { matchesAppAccess } from "./chatgpt-input";
import type { CuaDriverClient, CuaToolResult } from "./cua-driver-client";
import { createCuaDriverRunner, cuaActionEnvelope, cuaKeys, cuaTree } from "./cua-driver-runner";
import { learnDesktopApps } from "./desktop-app-names";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const notepad = {
  window_id: 42,
  pid: 7,
  app_name: "notepad.exe",
  title: "Untitled - Notepad",
  minimized: false,
  is_on_screen: true,
  z_index: 3,
};
const elements = [
  {
    element_token: "s0000000a:0",
    depth: 1,
    role: "Edit",
    label: "Text editor",
    actions: ["set_value"],
  },
  { element_token: "s0000000a:1", depth: 1, role: "Button", label: "Save", enabled: false },
  {
    element_token: "s0000000a:2",
    depth: 2,
    role: "MenuItem",
    label: "Save as",
    actions: ["invoke"],
  },
];

function fakeClient(
  responses: Record<string, (args: Record<string, unknown>) => CuaToolResult> = {},
) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const client = {
    generation: 1,
    calls,
    async call(_binary: string, name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      if (responses[name]) return responses[name](args);
      if (name === "list_windows")
        return {
          structuredContent: {
            windows: [
              notepad,
              { ...notepad, window_id: 43, title: "" },
              { ...notepad, window_id: 44, pid: 9, app_name: "notepad++.exe", title: "x" },
            ],
          },
        };
      if (name === "get_window_state")
        return {
          structuredContent: {
            snapshot_id: "s0000000a",
            elements,
            elements_complete: true,
            window_title: notepad.title,
          },
        };
      return {
        structuredContent: { effect: "confirmed" },
        content: [{ type: "text", text: "ok" }],
      };
    },
    close() {},
  };
  return client;
}
/** One runner per client, as HostDesktopControl holds one for the driver process. */
const runners = new WeakMap<object, ReturnType<typeof createCuaDriverRunner>>();
const runnerOf = (client: ReturnType<typeof fakeClient>) => {
  const runner =
    runners.get(client) ?? createCuaDriverRunner(client as unknown as CuaDriverClient, "win32");
  runners.set(client, runner);
  return runner;
};
const run = (client: ReturnType<typeof fakeClient>, args: string[]) =>
  runnerOf(client)("C:\\cua-driver.exe", ["--session", "ns", ...args], {
    signal: new AbortController().signal,
    timeoutMs: 5000,
    useChatGpt: true,
    maxBuffer: 1024 * 1024,
    env: {},
  }).then((result) => ({ ...result, envelope: JSON.parse(result.stdout) }));

it("uses fresh scoped Windows inventory for focus without waiting for a desktop-wide scan", async () => {
  const client = fakeClient();
  let pid = notepad.pid;
  const read = async (app: string) => {
    expect(app).toBe("notepad");
    return [
      { ...notepad, pid },
      { ...notepad, app_name: "notepad++.exe", window_id: 88 },
    ];
  };
  runners.set(
    client,
    createCuaDriverRunner(client as unknown as CuaDriverClient, "win32", undefined, read),
  );
  const listed = await run(client, ["list-windows", "--app=notepad"]);
  expect(listed.envelope.data).toHaveLength(1);
  const snapshot = await run(client, ["snapshot", "--app=notepad", "--window-id=42"]);
  const focus = [
    "focus-window",
    "--app=notepad",
    "--window-id=42",
    "--expected-pid=7",
    "--observed-ref=" + snapshot.envelope.data.tree.ref_id,
  ];
  expect((await run(client, focus)).envelope.ok).toBe(true);
  pid++;
  expect((await run(client, focus)).envelope.ok).toBe(false);
  expect(client.calls.map((call) => call.name)).toEqual(["get_window_state", "bring_to_front"]);
});

it("lists only the exact app's titled windows and one app per process", async () => {
  const client = fakeClient();
  const apps = await run(client, ["list-apps", "--app", "notepad"]);
  expect(apps.envelope).toMatchObject({
    ok: true,
    command: "list-apps",
    data: { apps: [{ name: "notepad", pid: 7 }] },
  });
  const windows = await run(client, ["list-windows", "--app=notepad"]);
  expect(windows.envelope.data).toEqual([
    { id: "42", title: "Untitled - Notepad", app_name: "notepad.exe", pid: 7 },
  ]);
});

it("lists the default visible window first and still respects an explicit window ID", async () => {
  const windows = [
    { ...notepad, window_id: 10, minimized: true, z_index: 12 },
    { ...notepad, window_id: 11, is_on_screen: false, z_index: 9 },
    notepad,
    { ...notepad, window_id: 12, z_index: 7 },
  ];
  const client = fakeClient({ list_windows: () => ({ structuredContent: { windows } }) });
  const listed = await run(client, ["list-windows", "--app=notepad"]);
  expect(listed.envelope.data[0].id).toBe("12");
  expect(listed.envelope.data).toHaveLength(4);
  await run(client, ["snapshot", "--app=notepad"]);
  await run(client, ["snapshot", "--app=notepad", "--window-id=42"]);
  const missing = await run(client, ["snapshot", "--app=notepad", "--window-id=99"]);
  expect(missing.envelope.ok).toBe(false);
  expect(
    client.calls.filter((c) => c.name === "get_window_state").map((c) => c.args.window_id),
  ).toEqual([12, 42]);
});

it("renders a nested snapshot whose refs carry the driver generation", async () => {
  const client = fakeClient();
  const { envelope } = await run(client, ["snapshot", "--app", "notepad", "-i", "--compact"]);
  expect(envelope.data.snapshot_id).toBe("c1-s0000000a");
  expect(envelope.data.window).toEqual({ id: "42" });
  const tree = envelope.data.tree;
  expect(tree.children[1]).toMatchObject({ ref_id: "@c1-s0000000a:1", states: ["disabled"] });
  expect(tree.children[1].children[0]).toMatchObject({
    ref_id: "@c1-s0000000a:2",
    name: "Save as",
  });
  expect(client.calls.at(-1)).toMatchObject({
    name: "get_window_state",
    args: { pid: 7, window_id: 42, include_screenshot: false },
  });
});

it("acts on the driver token and refuses refs from an earlier driver run", async () => {
  const client = fakeClient();
  const typed = await run(client, [
    "type",
    "--timeout-ms",
    "5000",
    "--",
    "@c1-s0000000a:0",
    "hello",
  ]);
  expect(client.calls.at(-1)).toEqual({
    name: "type_text",
    args: { element_token: "s0000000a:0", text: "hello" },
  });
  expect(typed.envelope.data.disposition).toEqual({
    delivery: "delivered_verified",
    retry: "unsafe",
  });
  await run(client, ["--headed", "double-click", "--timeout-ms", "5000", "--", "@c1-s0000000a:2"]);
  expect(client.calls.at(-1)).toEqual({
    name: "click",
    args: { element_token: "s0000000a:2", count: 2, delivery_mode: "foreground" },
  });
  client.generation = 2;
  const calls = client.calls.length;
  const stale = await run(client, ["click", "--timeout-ms", "5000", "--", "@c1-s0000000a:2"]);
  expect(client.calls).toHaveLength(calls);
  expect(stale.exitCode).toBe(1);
  expect(stale.envelope.error).toMatchObject({
    code: "stale_element_token",
    disposition: { delivery: "not_delivered", retry: "safe" },
  });
  const staleKey = await run(client, [
    "--headed",
    "press",
    "--app=notepad",
    "--window-id=42",
    "--observed-ref=@c1-s0000000a:2",
    "--",
    "return",
  ]);
  expect(client.calls.slice(calls).map((call) => call.name)).toEqual(["list_windows"]);
  expect(staleKey.envelope.error).toMatchObject({
    code: "stale_element_token",
    disposition: { delivery: "not_delivered", retry: "safe" },
  });
});

it("refuses unmapped actions without dispatching anything", async () => {
  const client = fakeClient();
  const { envelope } = await run(client, [
    "focus",
    "--timeout-ms",
    "5000",
    "--",
    "@c1-s0000000a:0",
  ]);
  expect(client.calls).toHaveLength(0);
  expect(envelope.error).toMatchObject({
    code: "unsupported_action",
    disposition: { delivery: "not_delivered" },
  });
});

it("binds Computer Use access to the exact editor, ephemeral thread and empty form", () => {
  const params = {
    threadId: "thread",
    serverName: "cua_repl",
    environmentId: "local",
    mode: "form",
    requestedSchema: { type: "object", properties: {} },
    _meta: {
      codex_approval_kind: "mcp_tool_call",
      connector_id: "computer-use",
      tool_params: { app: "winword.exe" },
    },
  };
  const accepts = (overrides: Record<string, unknown>) =>
    matchesAppAccess({ ...params, ...overrides }, "thread", "winword.exe");
  expect(accepts({})).toBe(true);
  for (const override of [
    { threadId: "other" },
    { serverName: "other" },
    { environmentId: "remote" },
    { mode: "url" },
    { requestedSchema: { type: "object", properties: { secret: { type: "string" } } } },
    { _meta: { ...params._meta, connector_id: "other" } },
    { _meta: { ...params._meta, tool_params: { app: "other.exe" } } },
    { _meta: { ...params._meta, tool_params: { app: "winword.exe", persist: true } } },
  ])
    expect(accepts(override)).toBe(false);
});

it("offers window input even when a document has no accessible controls", async () => {
  const client = fakeClient({
    get_window_state: () => ({ structuredContent: { snapshot_id: "s0000000a", elements: [] } }),
  });
  const { envelope } = await run(client, ["snapshot", "--app", "notepad"]);
  const ref = envelope.data.tree.ref_id;
  expect(ref).toBe("@c1-s0000000a:window");
  const press = [
    "--headed",
    "press",
    "--app",
    "notepad",
    "--window-id",
    "42",
    "--expected-pid=7",
    "--observed-ref=" + ref,
    "--",
    "Ctrl+V",
  ];
  expect((await run(client, press)).envelope.ok).toBe(true);
  expect(client.calls.at(-1)).toMatchObject({
    name: "hotkey",
    args: { pid: 7, window_id: 42, keys: ["ctrl", "v"], delivery_mode: "foreground" },
  });
  client.generation++;
  expect((await run(client, press)).envelope.error.code).toBe("stale_element_token");
});

it("routes approved Word body input through open ChatGPT and never replays uncertain input", async () => {
  let open = true;
  const word = { ...notepad, app_name: "WINWORD.EXE", title: "Document1 - Word" };
  const client = fakeClient({
    list_windows: () => ({
      structuredContent: {
        windows: open ? [word, { ...notepad, app_name: "ChatGPT.exe", window_id: 66 }] : [word],
      },
    }),
  });
  const sent: string[] = [];
  runners.set(
    client,
    createCuaDriverRunner(client as unknown as CuaDriverClient, "win32", async (input) => {
      await input.check();
      sent.push(input.text);
      return "unknown";
    }),
  );
  const snapshot = async () =>
    (await run(client, ["snapshot", "--app", "winword"])).envelope.data.tree;
  const doc = (await snapshot()).children.find((n: { role: string }) => n.role === "action");
  expect(doc?.ref_id).toBe("@c1-s0000000a:chatgpt-document");
  expect(client.calls.filter((call) => call.name === "list_windows")).toHaveLength(1);
  const args = ["type", "--", doc.ref_id, "örnek metin"];
  expect((await run(client, args)).envelope.error.code).toBe("foreground_required");
  expect((await run(client, ["--headed", ...args])).envelope.error.disposition.retry).toBe(
    "unsafe",
  );
  open = false;
  expect((await run(client, ["--headed", ...args])).envelope.error.code).toBe(
    "chatgpt_unavailable",
  );
  expect((await snapshot()).children.some((n: { role: string }) => n.role === "action")).toBe(
    false,
  );
  expect(sent).toEqual(["örnek metin"]);
  expect(client.calls.some((c) => c.name === "type_text")).toBe(false);
});

it("uses a bound ChatGPT window for arbitrary apps without changing focus to a document", async () => {
  const app = { ...notepad, app_name: "Sample Studio.exe", title: "Canvas" };
  const windows = [app, { ...notepad, app_name: "ChatGPT.exe", window_id: 51 }];
  const client = fakeClient({
    list_windows: () => ({ structuredContent: { windows } }),
    verify_state: () => ({
      structuredContent: {
        status: "satisfied",
        predicates: [{ observed_json: '{"element_index":2}' }],
      },
    }),
  });
  const inputs: unknown[] = [];
  runners.set(
    client,
    createCuaDriverRunner(client as unknown as CuaDriverClient, "win32", async (input) => {
      await input.check();
      inputs.push([input.executable, input.action, input.text]);
      return "sent";
    }),
  );
  const { tree } = (await run(client, ["snapshot", "--app", "Sample Studio"])).envelope.data;
  const ref = tree.ref_id;
  const press = [
    "--headed",
    "press",
    "--app=Sample Studio",
    "--window-id=42",
    "--expected-pid=7",
    "--observed-ref=" + ref,
    "--",
    "Ctrl+Shift+S",
  ];
  expect((await run(client, press)).envelope.ok).toBe(true);
  expect((await run(client, ["--headed", "type", "--", ref, "draft"])).envelope.ok).toBe(true);
  expect((await run(client, ["--headed", "click", "--", "@c1-s0000000a:2"])).envelope.ok).toBe(
    true,
  );
  expect(inputs).toEqual([
    ["sample studio.exe", "press", "Control_L+Shift_L+s"],
    ["sample studio.exe", "type", "draft"],
    ["sample studio.exe", "click", "Save as"],
  ]);
  expect((await run(client, ["type", "--", ref, "x"])).envelope.error.code).toBe(
    "foreground_required",
  );
  expect((await run(client, [...press.slice(0, -1), "Cmd+L"])).envelope.error.code).toBe(
    "invalid_key",
  );
  app.title = "Changed";
  expect((await run(client, press)).envelope.error.code).toBe("target_changed");
  expect(inputs).toHaveLength(3);
});

it("does not retry denied or uncertain keys through another provider", async () => {
  const client = fakeClient({
    list_windows: () => ({
      structuredContent: {
        windows: [notepad, { ...notepad, app_name: "ChatGPT.exe", window_id: 51 }],
      },
    }),
  });
  let outcome: "unknown" | "chatgpt_permission_denied" | "chatgpt_unavailable" = "unknown";
  runners.set(
    client,
    createCuaDriverRunner(client as unknown as CuaDriverClient, "win32", async () => outcome),
  );
  const ref = (await run(client, ["snapshot", "--app=notepad"])).envelope.data.tree.ref_id;
  const press = [
    "--headed",
    "press",
    "--app=notepad",
    "--window-id=42",
    "--observed-ref=" + ref,
    "--",
    "Enter",
  ];
  expect((await run(client, press)).envelope.error.disposition.retry).toBe("unsafe");
  outcome = "chatgpt_permission_denied";
  expect((await run(client, press)).envelope.error.code).toBe(outcome);
  expect(client.calls.filter((c) => c.name === "press_key")).toHaveLength(0);
  outcome = "chatgpt_unavailable";
  expect((await run(client, press)).envelope.ok).toBe(true);
  expect(client.calls.filter((c) => c.name === "press_key")).toHaveLength(1);
});

it("sends key chords to the exact window", async () => {
  const client = fakeClient();
  await run(client, [
    "press",
    "--timeout-ms",
    "5000",
    "--app",
    "notepad",
    "--window-id",
    "42",
    "--",
    "Ctrl+Shift+S",
  ]);
  expect(client.calls.at(-1)).toEqual({
    name: "hotkey",
    args: { pid: 7, window_id: 42, keys: ["ctrl", "shift", "s"] },
  });
  await run(client, ["press", "--app", "notepad", "--window-id", "42", "--", "Enter"]);
  expect(client.calls.at(-1)).toEqual({
    name: "press_key",
    args: { pid: 7, window_id: 42, key: "return" },
  });
  expect(cuaKeys("cmd + esc")).toEqual(["win", "escape"]);
  // Aliases that become Alt+F4 or Win+L are refused before anything is sent.
  for (const chord of ["Option+F4", "Cmd+L", "Command+L"]) {
    const before = client.calls.length;
    const refused = await run(client, [
      "press",
      "--app",
      "notepad",
      "--window-id",
      "42",
      "--",
      chord,
    ]);
    expect(refused.envelope.error.code, chord).toBe("invalid_key");
    expect(
      client.calls.slice(before).some((call) => ["hotkey", "press_key"].includes(call.name)),
    ).toBe(false);
  }
});

it("maps refused and failed driver results to safe and uncertain dispositions", () => {
  expect(
    cuaActionEnvelope("click", {
      isError: true,
      structuredContent: { status: "refused", refusal: { code: "background_unavailable" } },
    }).error,
  ).toMatchObject({
    code: "background_unavailable",
    disposition: { delivery: "not_delivered", retry: "safe" },
  });
  expect(cuaActionEnvelope("click", { isError: true }).error?.disposition).toEqual({
    delivery: "delivery_uncertain",
    retry: "unsafe",
  });
  expect(cuaActionEnvelope("click", {}).data).toMatchObject({
    disposition: { delivery: "delivered_unverified", retry: "unsafe" },
  });
  expect(
    cuaActionEnvelope("type", {
      structuredContent: {
        effect: "unverifiable",
        escalation: { reason: "delivery_failed", target: "foreground" },
      },
    }).error,
  ).toMatchObject({
    code: "delivery_failed",
    disposition: { delivery: "delivery_uncertain", retry: "unsafe" },
  });
  expect(cuaTree([], "c1-s1", "Empty")).toEqual({ role: "window", name: "Empty", children: [] });
});

async function setupWindowInput(client: ReturnType<typeof fakeClient>) {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-window-input-"));
  const binary = join(dir, "driver.exe");
  writeFileSync(binary, "fixture");
  const store = new HostStore(join(dir, "host.db"));
  const sent: string[] = [];
  const control = new HostDesktopControl(store, {
    presence: async () => ({ supported: true, locked: false }),
    prepared: async () => undefined,
    chatState: async () => "running",
    cuaRun: createCuaDriverRunner(client as unknown as CuaDriverClient, "win32", async (input) => {
      await input.check();
      sent.push(input.executable, input.text);
      return "sent";
    }),
    platform: "win32",
  });
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  cleanups.push(() => store.close());
  cleanups.push(() => control.close());
  await control.ready;
  await control.request(
    {
      op: "configure",
      expectedVersion: 0,
      configuration: {
        enabled: true,
        driver: "cua-driver",
        binaryPath: binary,
        binarySha256: createHash("sha256").update("fixture").digest("hex"),
        allowedApps: ["Design Studio"],
        allowPhysicalInput: true,
      },
    },
    { kind: "owner", id: "owner" },
  );
  const voice = { kind: "assistant" as const, id: "voice" };
  return { control, voice, sent };
}

it.each(["confirmed", "unverifiable"])(
  "focuses the first listed window once and only refreshes unverified focus (%s)",
  async (effect) => {
    const app = "Design Studio";
    const windows = [
      { ...notepad, app_name: app, window_id: 45, pid: 8, minimized: true, z_index: 9 },
      { ...notepad, app_name: app, window_id: 46, z_index: 1 },
      { ...notepad, app_name: app, window_id: 47, z_index: 5 },
    ];
    const client = fakeClient({
      list_windows: () => ({ structuredContent: { windows } }),
      bring_to_front: () => ({
        structuredContent:
          effect === "confirmed"
            ? { landed_on_target: true, target_hwnd: "0x2f", now_fg_hwnd: "0x2f" }
            : { effect },
      }),
    });
    const { control, voice } = await setupWindowInput(client);
    const listed = await control.request({ op: "windows.list", app }, voice);
    const windowId = listed.windows![0].id;
    expect(windowId).toBe("47");
    const { snapshot } = await control.request({ op: "snapshot", app, windowId }, voice);
    const input = {
      op: "act",
      action: "focus-window",
      headed: true,
      requestId: "focus",
      snapshotId: snapshot!.snapshotId,
      ref: "@" + snapshot!.snapshotId + ":window",
    };
    const focus = () =>
      control.request(
        input,
        voice,
        () => true,
        () => true,
      );
    const result = await focus();
    expect(result.operation?.delivery).toBe(
      effect === "confirmed" ? "delivered_verified" : "delivered_unverified",
    );
    expect(result.refsExpired).toBe(true);
    await focus();
    expect(client.calls.filter((call) => call.name === "bring_to_front")).toEqual([
      { name: "bring_to_front", args: { pid: 7, window_id: 47 } },
    ]);
    expect(client.calls.filter((call) => call.name === "get_window_state")).toHaveLength(
      effect === "confirmed" ? 1 : 2,
    );
  },
);

it("keeps non-editor app input bound to an approved Host snapshot and deduplicates the effect", async () => {
  const client = fakeClient({
    list_windows: () => ({
      structuredContent: {
        windows: [
          { ...notepad, app_name: "Design Studio.exe", title: "Sketch" },
          { ...notepad, app_name: "ChatGPT.exe", window_id: 77 },
        ],
      },
    }),
  });
  const { control, voice, sent } = await setupWindowInput(client);
  const { snapshot } = await control.request({ op: "snapshot", app: "Design Studio" }, voice);
  expect(snapshot?.treeJson).toContain("type at current focus");
  const input = {
    op: "act",
    action: "type",
    headed: true,
    requestId: "input",
    snapshotId: snapshot!.snapshotId,
    ref: "@" + snapshot!.snapshotId + ":window",
    text: "Sketch 2",
  };
  const denied = await control.request({ ...input, requestId: "denied" }, voice);
  expect(denied.operation?.errorCode).toBe("physical_input_not_granted");
  expect(sent).toHaveLength(0);
  for (let n = 0; n < 2; n++) {
    const result = await control.request(
      input,
      voice,
      () => true,
      () => true,
    );
    expect(result.operation?.ok).toBe(true);
  }
  expect(sent).toEqual(["design studio.exe", "Sketch 2"]);
});

it("routes HostDesktopControl through cua-driver when the owner selects it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-cua-driver-"));
  const binary = join(dir, "cua-driver.exe");
  writeFileSync(binary, "fixture, never executable");
  const digest = createHash("sha256").update("fixture, never executable").digest("hex");
  const store = new HostStore(join(dir, "host.db"));
  const client = fakeClient();
  const control = new HostDesktopControl(store, {
    presence: async () => ({ supported: true, locked: false }),
    run: async () => {
      throw new Error("agent-desktop must not run");
    },
    cuaRun: createCuaDriverRunner(client as unknown as CuaDriverClient, "win32"),
    platform: "win32",
  });
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  cleanups.push(() => store.close());
  cleanups.push(() => control.close());
  await control.ready;
  const owner = { kind: "owner" as const, id: "owner-1" };
  const configured = await control.request(
    {
      op: "configure",
      expectedVersion: 0,
      configuration: {
        enabled: true,
        binaryPath: binary,
        binarySha256: digest,
        allowedApps: ["notepad"],
        allowPhysicalInput: false,
        driver: "cua-driver",
      },
    },
    owner,
  );
  expect(configured.configuration?.driver).toBe("cua-driver");
  const status = await control.request({ op: "status" }, owner);
  expect(status.status).toMatchObject({
    protocol: "mcp",
    permissions: { source: "cua-driver", accessibility: "not-required" },
  });
  const agent = { kind: "assistant" as const, id: "assistant-1" };
  const snapshot = await control.request({ op: "snapshot", app: "notepad" }, agent);
  expect(snapshot.snapshot).toMatchObject({ snapshotId: "c1-s0000000a", windowId: "42" });
  const acted = await control.request(
    {
      op: "act",
      requestId: "r1",
      snapshotId: "c1-s0000000a",
      ref: "@c1-s0000000a:0",
      action: "set-value",
      text: "hi",
    },
    agent,
  );
  expect(acted.operation).toMatchObject({
    state: "settled",
    ok: true,
    delivery: "delivered_verified",
  });
  expect(
    client.calls.some(
      (call) => call.name === "set_value" && call.args.element_token === "s0000000a:0",
    ),
  ).toBe(true);
});

const toggleClient = (selected: { value: boolean }, index = 3, front?: CuaToolResult) =>
  fakeClient({
    bring_to_front: () => front ?? { structuredContent: { effect: "confirmed" } },
    list_windows: () => ({
      structuredContent: {
        windows: [{ ...notepad, bounds: { x: 100, y: 50, width: 400, height: 300 } }],
      },
    }),
    get_window_state: () => ({
      structuredContent: {
        snapshot_id: "s0000000b",
        window_bounds: { x: 100, y: 50, width: 400, height: 300 },
        elements: [
          { ...elements[0], element_token: "s0000000b:0", frame: { x: 110, y: 60, w: 20, h: 10 } },
          {
            element_token: "s0000000b:3",
            element_index: 3,
            depth: 1,
            role: "CheckBox",
            label: "Word wrap",
            actions: ["invoke", "toggle"],
            frame: { x: 200, y: 100, w: 40, h: 20 },
          },
        ],
      },
    }),
    verify_state: (args) => {
      const expect = (args.expect as { element: { selected?: boolean } }[])[0].element;
      const satisfied = expect.selected === undefined || expect.selected === selected.value;
      return {
        structuredContent: {
          status: satisfied ? "satisfied" : "unsatisfied",
          predicates: [{ observed_json: JSON.stringify({ element_index: index }) }],
        },
      };
    },
    click: () => {
      selected.value = !selected.value;
      return { structuredContent: { effect: "unverifiable" } };
    },
    get_screen_size: () => ({ structuredContent: { width: 1920, height: 1080, scale_factor: 1 } }),
  });

it("checks a toggle only when its read state differs, and verifies the result", async () => {
  const selected = { value: false };
  const client = toggleClient(selected);
  await run(client, ["snapshot", "--app", "notepad"]);
  const checked = await run(client, ["check", "--timeout-ms", "5000", "--", "@c1-s0000000b:3"]);
  expect(selected.value).toBe(true);
  expect(checked.envelope.data.disposition).toEqual({
    delivery: "delivered_verified",
    retry: "unsafe",
  });
  const again = await run(client, ["check", "--timeout-ms", "5000", "--", "@c1-s0000000b:3"]);
  expect(selected.value).toBe(true);
  expect(again.envelope.data.disposition.delivery).toBe("not_delivered");
  // A selector that resolved to another row never dispatches a click.
  const other = toggleClient({ value: false }, 9);
  await run(other, ["snapshot", "--app", "notepad"]);
  const refused = await run(other, ["check", "--timeout-ms", "5000", "--", "@c1-s0000000b:3"]);
  expect(refused.envelope.error.code).toBe("state_unknown");
  expect(other.calls.some((call) => call.name === "click")).toBe(false);
});

it.each([
  { landed_on_target: false, target_hwnd: "0x2a", now_fg_hwnd: "0x2b" },
  { landed_on_target: true, target_hwnd: "0x2b", now_fg_hwnd: "0x2b" },
  { landed_on_target: true, target_hwnd: "0x2a", now_fg_hwnd: "0x2b" },
])("rejects conflicting foreground evidence before pointer input (%j)", async (report) => {
  const client = toggleClient({ value: false }, 3, {
    structuredContent: { effect: "confirmed", ...report },
  });
  await run(client, ["snapshot", "--app", "notepad"]);
  for (const args of [
    [
      "focus-window",
      "--app",
      "notepad",
      "--window-id",
      "42",
      "--observed-ref=@c1-s0000000b:window",
    ],
    ["hover", "--", "@c1-s0000000b:3"],
    ["drag", "--from", "@c1-s0000000b:0", "--to", "@c1-s0000000b:3"],
  ]) {
    const result = await run(client, args);
    expect(result.envelope.error).toMatchObject({
      code: "focus_not_acquired",
      disposition: { delivery: "delivery_uncertain", retry: "unsafe" },
    });
  }
  expect(client.calls.some((call) => ["move_cursor", "drag"].includes(call.name))).toBe(false);
});

it("hovers at the physical centre on a secondary 150% display", async () => {
  const bounds = { x: -1200, y: 60, width: 900, height: 600 };
  const client = fakeClient({
    list_windows: () => ({ structuredContent: { windows: [{ ...notepad, bounds }] } }),
    get_screen_size: () => ({
      structuredContent: { width: 1920, height: 1080, scale_factor: 1.5 },
    }),
    get_window_state: () => ({
      structuredContent: {
        snapshot_id: "s0000000a",
        window_bounds: bounds,
        elements: [{ ...elements[0], frame: { x: -900, y: 120, width: 60, height: 30 } }],
      },
    }),
  });
  await run(client, ["snapshot", "--app", "notepad"]);
  await run(client, ["--headed", "hover", "--", "@c1-s0000000a:0"]);
  expect(client.calls.at(-1)).toEqual({
    name: "move_cursor",
    args: { scope: "desktop", x: -870, y: 135 },
  });
});

it("waits through verify_state and drags or hovers at element centres", async () => {
  const client = toggleClient({ value: false });
  await run(client, ["snapshot", "--app", "notepad"]);
  const waited = await run(client, [
    "wait",
    "--element=@c1-s0000000b:3",
    "--app=notepad",
    "--predicate=enabled",
    "--timeout",
    "4000",
  ]);
  expect(waited.envelope.ok).toBe(true);
  expect(client.calls.at(-1)?.args).toMatchObject({
    timeout_ms: 4000,
    expect: [
      { element: { selector: { role: "CheckBox", label_contains: "Word wrap" }, enabled: true } },
    ],
  });
  // Another control with the same role and label never satisfies a wait on this row.
  const other = toggleClient({ value: false }, 9);
  await run(other, ["snapshot", "--app", "notepad"]);
  const elsewhere = await run(other, [
    "wait",
    "--element=@c1-s0000000b:3",
    "--app=notepad",
    "--predicate=enabled",
  ]);
  expect(elsewhere.envelope.ok).toBe(false);
  expect(elsewhere.envelope.error.code).toBe("state_unknown");
  await run(client, ["--headed", "hover", "--timeout-ms", "5000", "--", "@c1-s0000000b:3"]);
  expect(client.calls.at(-1)).toEqual({
    name: "move_cursor",
    args: { scope: "desktop", x: 220, y: 110 },
  });
  await run(client, [
    "--headed",
    "drag",
    "--timeout-ms",
    "5000",
    "--from",
    "@c1-s0000000b:0",
    "--to",
    "@c1-s0000000b:3",
  ]);
  expect(client.calls.at(-1)).toEqual({
    name: "drag",
    args: {
      scope: "desktop",
      from_x: 120,
      from_y: 65,
      to_x: 220,
      to_y: 110,
      delivery_mode: "foreground",
    },
  });
  expect(client.calls.at(-2)?.name).toBe("bring_to_front");
});

it("launches a bare name only when exactly one installed app matches it", async () => {
  const brave = "C:\\Program Files\\Brave\\brave.exe";
  const client = fakeClient({
    list_apps: () => ({
      structuredContent: {
        apps: [
          {
            name: "Brave",
            bundle_id: brave,
            launch_path: `"${brave}" --source-shortcut-location=start-menu`,
          },
          {
            name: "Notepad++",
            bundle_id: "C:\\npp\\notepad++.exe",
            launch_path: "C:\\npp\\notepad++.exe",
          },
        ],
      },
    }),
  });
  await run(client, ["launch", "--timeout", "10000", "--", "brave"]);
  expect(client.calls.at(-1)).toEqual({
    name: "launch_app",
    args: { launch_path: `"${brave}" --source-shortcut-location=start-menu` },
  });
  const missing = await run(client, ["launch", "--timeout", "10000", "--", "npp-like-unknown"]);
  expect(client.calls.at(-1)?.name).toBe("list_apps");
  expect(missing.envelope.error).toMatchObject({
    code: "app_not_found",
    disposition: { delivery: "not_delivered" },
  });
});

it("opens a Store app by the owner's name and finds its window in the shared frame process", async () => {
  learnDesktopApps([
    {
      name: "Hesap Makinesi",
      executable: "CalculatorApp.exe",
      aliases: ["WindowsCalculator", "Calculator"],
    },
  ]);
  const window = {
    window_id: 101,
    pid: 44,
    app_name: "ApplicationFrameHost.exe",
    title: "Hesap Makinesi",
    bounds: { x: 0, y: 0, width: 400, height: 500 },
  };
  const client = fakeClient({
    list_apps: () => ({
      structuredContent: {
        apps: [
          {
            name: "Windows Hesap Makinesi",
            bundle_id: "Microsoft.WindowsCalculator_8wekyb3d8bbwe",
            launch_path: "shell:appsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
          },
        ],
      },
    }),
    list_windows: () => ({ structuredContent: { windows: [window] } }),
  });
  runners.set(
    client,
    createCuaDriverRunner(client as unknown as CuaDriverClient, "win32", undefined, async () => [
      { ...window, app_name: "CalculatorApp.exe", minimized: false, z_index: 1 },
    ]),
  );
  try {
    await run(client, ["launch", "--timeout", "10000", "--", "Hesap Makinesi"]);
    expect(client.calls.at(-1)).toEqual({
      name: "launch_app",
      args: { aumid: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App" },
    });
    const apps = await run(client, ["list-apps", "--app", "CalculatorApp.exe"]);
    expect(apps.envelope.data).toEqual({ apps: [{ name: "CalculatorApp.exe", pid: 44 }] });
  } finally {
    learnDesktopApps([]);
  }
});

it("delegates minimize-window, close-window and :window Unicode typing to ByPilot and normalizes media keys", async () => {
  expect(cuaKeys("volup")).toEqual(["volume_up"]);
  expect(cuaKeys("playpause")).toEqual(["media_play_pause"]);
  const byPilot = {
    windowAction: vi.fn(async () => ({
      ok: true,
      verified: true,
      delivery: "delivered_verified" as const,
      message: "Done.",
    })),
    pointerAction: vi.fn(async () => ({
      ok: true,
      verified: true,
      delivery: "delivered_verified" as const,
      message: "Typed.",
    })),
  };
  const client = fakeClient();
  const runner = createCuaDriverRunner(
    client as unknown as CuaDriverClient,
    "win32",
    undefined,
    undefined,
    byPilot,
  );
  const exec = async (args: string[]) =>
    JSON.parse(
      (
        await runner("C:/cua-driver.exe", ["--session", "s", ...args], {
          signal: new AbortController().signal,
          timeoutMs: 5000,
          maxBuffer: 1024 * 1024,
          env: {},
        })
      ).stdout,
    );
  const snap = await exec(["snapshot", "--app", "notepad"]);
  expect(snap.ok).toBe(true);
  const min = await exec([
    "--headed",
    "minimize-window",
    "--app",
    "notepad",
    "--window-id",
    "42",
    "--expected-pid=7",
    "--observed-ref=@c1-s0000000a:window",
  ]);
  expect(min.ok).toBe(true);
  expect(byPilot.windowAction).toHaveBeenCalledWith({
    windowId: "42",
    pid: 7,
    app: "notepad.exe",
    action: "minimize",
  });
  const typed = await exec([
    "--headed",
    "type",
    "--timeout-ms",
    "5000",
    "--",
    "@c1-s0000000a:window",
    "Merhaba ğüşiöç",
  ]);
  expect(typed.ok).toBe(true);
  expect(byPilot.pointerAction).toHaveBeenCalledWith({
    target: "window",
    windowId: "42",
    pid: 7,
    action: "type",
    text: "Merhaba ğüşiöç",
  });
});
