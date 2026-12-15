import { describe, expect, it, vi } from "vitest";
import {
  McpAppBridge,
  mcpAppStyleVariables,
  ownerJustActed,
  type McpAppDisplayMode,
  type McpAppHostActions,
  type McpAppHostContext,
} from "./mcpAppBridge";
import { readMcpAppData, type McpAppData } from "./mcpApp";

const app: McpAppData = {
  server: "Clerk",
  tool: "list_users",
  sessionId: "s",
  input: { application: "app_1" },
  result: { content: [], structuredContent: { id: "user_1" } },
};

function setup(overrides: Partial<McpAppHostActions> = {}) {
  let mode: McpAppDisplayMode = "inline";
  let theme: McpAppHostContext["theme"] = "dark";
  const actions: McpAppHostActions = {
    context: () => ({
      theme,
      locale: "en",
      displayMode: mode,
      availableDisplayModes: ["inline", "fullscreen"],
      platform: "desktop",
      styles: { variables: {} },
    }),
    callTool: vi.fn(async () => ({ content: [{ type: "text", text: "ok" }] })),
    readResource: vi.fn(async () => ({ contents: [] })),
    updateModelContext: vi.fn(async () => {}),
    openLink: vi.fn(async () => {}),
    message: vi.fn(async () => {}),
    requestDisplayMode: vi.fn((next: McpAppDisplayMode) => (mode = next)),
    resize: vi.fn(),
    ...overrides,
  };
  const bridge = new McpAppBridge(app, () => actions);
  const sent: Record<string, any>[] = [];
  let live = true;
  const port = { source: {}, current: () => live, send: (payload: any) => sent.push(payload) };
  const post = (message: Record<string, unknown>, from = port) =>
    bridge.receive({ jsonrpc: "2.0", ...message }, from);
  const reply = async (id: number) => {
    await vi.waitFor(() => expect(sent.some((item) => item.id === id)).toBe(true));
    return sent.find((item) => item.id === id)!;
  };
  const start = () => {
    post({ id: 1, method: "ui/initialize", params: { protocolVersion: "2026-01-26" } });
    post({ method: "ui/notifications/initialized" });
  };
  return {
    bridge,
    actions,
    sent,
    port,
    post,
    reply,
    start,
    leave: () => (live = false),
    setTheme: (next: McpAppHostContext["theme"]) => (theme = next),
  };
}

describe("MCP app bridge", () => {
  it("advertises the host methods and both display modes, then sends the tool call", () => {
    const { sent, start } = setup();
    start();
    expect(sent[0]).toMatchObject({
      id: 1,
      result: {
        hostInfo: { name: "Bycoda" },
        hostCapabilities: {
          serverTools: {},
          serverResources: {},
          openLinks: {},
          updateModelContext: {},
          message: { text: {} },
        },
        hostContext: { displayMode: "inline", availableDisplayModes: ["inline", "fullscreen"] },
      },
    });
    expect(sent[1]).toEqual({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-input",
      params: { arguments: { application: "app_1" } },
    });
    expect(sent[2]).toMatchObject({ method: "ui/notifications/tool-result", params: app.result });
  });

  it("leaves out the message capability when the card cannot send", () => {
    const { sent, post } = setup({ message: undefined });
    post({ id: 1, method: "ui/initialize", params: {} });
    expect(sent[0].result.hostCapabilities).not.toHaveProperty("message");
    post({ id: 2, method: "ui/message", params: { role: "user", content: [] } });
    expect(sent[1].error).toEqual({ code: -32000, message: "Message was not sent." });
  });

  it("passes a stable operation ID separately and refuses an invalid one", async () => {
    const { actions, start, post, reply } = setup();
    start();
    for (const id of [2, 3]) {
      post({
        id,
        method: "tools/call",
        params: { name: "save", _meta: { "bycoda.dev/requestId": "save-1" } },
      });
      await reply(id);
      expect(actions.callTool).toHaveBeenLastCalledWith("save", {}, "save-1");
    }
    post({
      id: 4,
      method: "tools/call",
      params: { name: "save", _meta: { "bycoda.dev/requestId": "" } },
    });
    expect((await reply(4)).error.code).toBe(-32602);
    expect(actions.callTool).toHaveBeenCalledTimes(2);
  });

  it("calls tools and reads ui:// resources through the card, with generic failures", async () => {
    const callTool = vi.fn(async () => {
      throw new Error("Host said: secret detail");
    });
    const { actions, start, post, reply } = setup({ callTool });
    start();
    post({ id: 2, method: "tools/call", params: { name: "get_user", arguments: { id: "u" } } });
    expect(callTool).toHaveBeenCalledWith("get_user", { id: "u" });
    expect((await reply(2)).error).toEqual({ code: -32000, message: "Request failed." });
    post({ id: 3, method: "resources/read", params: { uri: "ui://clerk/view" } });
    expect((await reply(3)).result).toEqual({ contents: [] });
    expect(actions.readResource).toHaveBeenCalledWith("ui://clerk/view");
    post({ id: 4, method: "resources/read", params: { uri: "https://example.test" } });
    expect((await reply(4)).error.code).toBe(-32602);
    post({ id: 5, method: "tools/call", params: { arguments: {} } });
    expect((await reply(5)).error.code).toBe(-32602);
  });

  it("stores model context from text blocks and structured content", async () => {
    const { actions, start, post, reply } = setup();
    start();
    post({
      id: 2,
      method: "ui/update-model-context",
      params: { content: [{ type: "text", text: "Picked" }], structuredContent: { id: "u" } },
    });
    expect((await reply(2)).result).toEqual({});
    expect(actions.updateModelContext).toHaveBeenCalledWith({
      text: "Picked",
      structured: { id: "u" },
    });
    post({ id: 3, method: "ui/update-model-context", params: {} });
    await reply(3);
    expect(actions.updateModelContext).toHaveBeenLastCalledWith({});
    post({
      id: 4,
      method: "ui/update-model-context",
      params: { content: [{ type: "image", data: "AA==" }] },
    });
    expect((await reply(4)).error.code).toBe(-32602);
    post({
      id: 5,
      method: "ui/update-model-context",
      params: { content: [{ type: "text", text: "x".repeat(17 * 1024) }] },
    });
    expect((await reply(5)).error.code).toBe(-32602);
  });

  it("opens only http(s) links", async () => {
    const { actions, start, post, reply } = setup();
    start();
    post({ id: 2, method: "ui/open-link", params: { url: "https://example.test/a" } });
    expect((await reply(2)).result).toEqual({});
    expect(actions.openLink).toHaveBeenCalledWith("https://example.test/a");
    post({ id: 3, method: "ui/open-link", params: { url: "file:///etc/passwd" } });
    expect((await reply(3)).error.code).toBe(-32602);
    expect(actions.openLink).toHaveBeenCalledTimes(1);
  });

  it("grants fullscreen, honors the app's declared modes and reports context changes", async () => {
    const { actions, sent, post, reply, setTheme, bridge } = setup();
    post({ id: 1, method: "ui/initialize", params: {} });
    post({ method: "ui/notifications/initialized" });
    post({ id: 2, method: "ui/request-display-mode", params: { mode: "fullscreen" } });
    expect((await reply(2)).result).toEqual({ mode: "fullscreen" });
    post({ id: 3, method: "ui/request-display-mode", params: { mode: "pip" } });
    expect((await reply(3)).result).toEqual({ mode: "fullscreen" });
    expect(actions.requestDisplayMode).toHaveBeenCalledTimes(1);
    bridge.contextChanged();
    setTheme("light");
    bridge.contextChanged();
    bridge.contextChanged();
    const changes = sent.filter((item) => item.method === "ui/notifications/host-context-changed");
    expect(changes.map((item) => item.params)).toEqual([
      { displayMode: "fullscreen" },
      { theme: "light" },
    ]);

    const inlineOnly = setup();
    inlineOnly.post({
      id: 1,
      method: "ui/initialize",
      params: { appCapabilities: { availableDisplayModes: ["inline"] } },
    });
    inlineOnly.post({ id: 2, method: "ui/request-display-mode", params: { mode: "fullscreen" } });
    expect((await inlineOnly.reply(2)).result).toEqual({ mode: "inline" });
  });

  it("answers unsupported methods, oversize messages and frames that did not initialize", async () => {
    const { sent, start, post, reply, port, actions } = setup();
    post({ id: 9, method: "tools/call", params: { name: "t" } });
    expect((await reply(9)).error.code).toBe(-32002);
    start();
    post({ id: 2, method: "ui/download-file", params: {} });
    expect((await reply(2)).error).toEqual({
      code: -32601,
      message: "Unsupported MCP app method.",
    });
    post({
      id: 3,
      method: "tools/call",
      params: { name: "t", arguments: { x: "y".repeat(300_000) } },
    });
    expect((await reply(3)).error.code).toBe(-32600);
    const other = { ...port, source: {} };
    post({ id: 4, method: "tools/call", params: { name: "t" } }, other);
    expect((await reply(4)).error.code).toBe(-32002);
    post({ id: { bad: true }, method: "ping" });
    expect(sent.some((item) => typeof item.id === "object")).toBe(false);
    post({ id: 5, method: "ping" });
    expect((await reply(5)).result).toEqual({});
    expect(actions.callTool).not.toHaveBeenCalled();
  });

  it("runs at most 16 requests at once", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const callTool = vi.fn(async () => {
      await gate;
      return {};
    });
    const { start, post, reply } = setup({ callTool });
    start();
    for (let id = 10; id < 26; id++) post({ id, method: "tools/call", params: { name: "t" } });
    post({ id: 26, method: "tools/call", params: { name: "t" } });
    expect((await reply(26)).error.message).toMatch(/Too many/);
    release();
    expect((await reply(25)).result).toEqual({});
  });

  it("asks a running app to tear down and drops replies for a frame that left", async () => {
    const { bridge, sent, start, post, leave } = setup();
    start();
    bridge.teardown();
    expect(sent.at(-1)).toMatchObject({ method: "ui/resource-teardown", params: {} });
    expect(bridge.ready).toBe(false);
    // A reloaded frame initializes again.
    post({ id: 7, method: "ui/initialize", params: {} });
    post({ method: "ui/notifications/initialized" });
    expect(bridge.ready).toBe(true);
    leave();
    expect(bridge.ready).toBe(false);
  });

  it("maps the page theme to the MCP Apps style names", () => {
    expect(
      mcpAppStyleVariables({ "--background": "#000", "--foreground": "#fff", "--radius": "8px" }),
    ).toEqual({
      "--background": "#000",
      "--foreground": "#fff",
      "--radius": "8px",
      "--color-background-primary": "#000",
      "--color-text-primary": "#fff",
      "--border-radius-md": "8px",
    });
  });

  it("keeps the called tool in stored app data and refuses a malformed one", () => {
    expect(readMcpAppData(app)).toEqual(app);
    const { tool: _tool, ...older } = app;
    expect(readMcpAppData(older)).toEqual(older);
    expect(readMcpAppData({ ...app, tool: 5 })).toBeUndefined();
    expect(readMcpAppData({ ...app, tool: "" })).toBeUndefined();
  });

  it("opens a link only on a positive report that the owner just used the page", () => {
    expect(ownerJustActed({ isActive: true })).toBe(true);
    // A webview without the API, or one that reports nothing, refuses.
    for (const activation of [undefined, {}, { isActive: false }, { isActive: "yes" }])
      expect(ownerJustActed(activation as { isActive?: boolean } | undefined)).toBe(false);
  });
});
