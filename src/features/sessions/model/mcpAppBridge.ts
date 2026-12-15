import { MCP_APP_LIMITS, mcpOperationId } from "../../../shared/model/host-contracts/mcp-apps";
import type { InlineVisualTheme } from "./inlineVisual";
import { MCP_APP_PROTOCOL, mcpAppMessage, mcpRecord, type McpAppData } from "./mcpApp";

export type McpAppDisplayMode = "inline" | "fullscreen";
export const MCP_APP_DISPLAY_MODES: readonly McpAppDisplayMode[] = ["inline", "fullscreen"];

export type McpAppHostContext = {
  theme: "light" | "dark";
  locale: string;
  displayMode: McpAppDisplayMode;
  availableDisplayModes: McpAppDisplayMode[];
  platform: "desktop";
  styles: { variables: Record<string, string> };
};

/** One message channel to the frame that sent a message; `send` drops once the frame is gone. */
export type McpAppPort = { source: unknown; current(): boolean; send(payload: unknown): void };

/**
 * What the card does for each request. A rejection reaches the app only as a generic error, so
 * no Host or RPC error text ever enters the frame.
 */
export type McpAppHostActions = {
  context(): McpAppHostContext;
  callTool(name: string, args: Record<string, unknown>, requestId?: string): Promise<unknown>;
  readResource(uri: string): Promise<unknown>;
  updateModelContext(value: { text?: string; structured?: Record<string, unknown> }): Promise<void>;
  openLink(url: string): Promise<void>;
  /** Absent while the card cannot offer a chat message. */
  message?: (text: string) => Promise<void>;
  /** Returns the mode the card actually shows. */
  requestDisplayMode(mode: McpAppDisplayMode): McpAppDisplayMode;
  resize(height: number): void;
};

type Id = string | number;
const FAILED = "Request failed.";
const encoder = new TextEncoder();

/** MCP Apps style names a view's SDK applies, read from the same theme as the page variables. */
const STYLE_VARIABLES: readonly (readonly [string, keyof InlineVisualTheme])[] = [
  ["--color-background-primary", "--background"],
  ["--color-background-secondary", "--card"],
  ["--color-background-tertiary", "--muted"],
  ["--color-text-primary", "--foreground"],
  ["--color-text-secondary", "--muted-foreground"],
  ["--color-border-primary", "--border"],
  ["--color-ring-primary", "--ring"],
  ["--color-text-danger", "--destructive"],
  ["--color-text-success", "--success"],
  ["--color-text-warning", "--warning"],
  ["--color-text-info", "--info"],
  ["--font-sans", "--font-sans"],
  ["--font-mono", "--font-mono"],
  ["--border-radius-md", "--radius"],
];

/**
 * True only when the browser positively reports a fresh owner gesture. A missing or unknown
 * activation state refuses, so an app cannot open links unprompted on a WebView without the API.
 */
export const ownerJustActed = (activation: { isActive?: unknown } | undefined): boolean =>
  activation?.isActive === true;

/** The page's own variable names plus the MCP Apps names, so either kind of view can restyle. */
export function mcpAppStyleVariables(theme: InlineVisualTheme): Record<string, string> {
  const variables: Record<string, string> = {};
  for (const [name, value] of Object.entries(theme))
    if (value && value.length <= 400) variables[name] = value;
  for (const [name, source] of STYLE_VARIABLES) {
    const value = theme[source];
    if (value && value.length <= 400) variables[name] = value;
  }
  return variables;
}

function validId(value: unknown): Id | undefined {
  if (typeof value === "string" && value.length <= 128) return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
}

/** Text blocks only; other content kinds are refused rather than dropped. */
function contextText(content: unknown): string | undefined | null {
  if (content === undefined) return undefined;
  if (!Array.isArray(content) || content.length > 64) return null;
  const texts: string[] = [];
  for (const block of content) {
    const part = mcpRecord(block);
    if (part?.type !== "text" || typeof part.text !== "string") return null;
    texts.push(part.text);
  }
  return texts.join("\n");
}

/**
 * The host side of the MCP Apps protocol for one card. Only the frame that sent `ui/initialize`
 * may use the Host-backed methods; a reloaded frame initializes again. Requests are bounded in
 * size and number, and unsupported methods get a JSON-RPC error.
 */
export class McpAppBridge {
  private port: McpAppPort | undefined;
  private initialized = false;
  private sent: McpAppHostContext | undefined;
  private appModes: readonly string[] | undefined;
  private pending = 0;
  private teardowns = 0;

  constructor(
    private readonly app: McpAppData,
    private readonly actions: () => McpAppHostActions,
  ) {}

  /** The initialized frame is still the one on screen. */
  get ready(): boolean {
    return this.initialized && this.port?.current() === true;
  }

  receive(value: unknown, port: McpAppPort): void {
    const message = mcpRecord(value);
    if (message?.jsonrpc !== "2.0" || typeof message.method !== "string") return;
    const hasId = message.id !== undefined;
    const id = validId(message.id);
    if (hasId && id === undefined) return;
    let json: string | undefined;
    try {
      json = JSON.stringify(message);
    } catch {
      json = undefined;
    }
    if (json === undefined || encoder.encode(json).byteLength > MCP_APP_LIMITS.messageBytes) {
      if (id !== undefined) this.fail(port, id, -32600, "Message too large.");
      return;
    }
    // postMessage keeps undefined values; read the JSON form the Host would see.
    const params = mcpRecord((JSON.parse(json) as { params?: unknown }).params) ?? {};
    if (id === undefined) this.notification(message.method, params, port);
    else this.request(id, message.method, params, port);
  }

  /** Sends the changed parts of the host context to an initialized app. */
  contextChanged(): void {
    if (!this.ready || !this.sent || !this.port) return;
    const next = this.actions().context();
    const changes: Record<string, unknown> = {};
    for (const key of Object.keys(next) as (keyof McpAppHostContext)[])
      if (JSON.stringify(next[key]) !== JSON.stringify(this.sent[key])) changes[key] = next[key];
    this.sent = next;
    if (Object.keys(changes).length)
      this.port.send({
        jsonrpc: "2.0",
        method: "ui/notifications/host-context-changed",
        params: changes,
      });
  }

  /**
   * Asks an initialized app to wrap up before its frame goes away. The frame leaves with the card,
   * so the app may not get to answer; nothing waits for it. A frame shown again (a hidden
   * transcript coming back) loads anew and initializes again.
   */
  teardown(): void {
    if (this.ready)
      this.port!.send({
        jsonrpc: "2.0",
        id: `bycoda-teardown-${++this.teardowns}`,
        method: "ui/resource-teardown",
        params: {},
      });
    this.port = undefined;
    this.initialized = false;
    this.sent = undefined;
  }

  private notification(method: string, params: Record<string, unknown>, port: McpAppPort) {
    if (port.source !== this.port?.source) return;
    if (method === "ui/notifications/initialized") {
      if (this.initialized) return;
      this.initialized = true;
      port.send({
        jsonrpc: "2.0",
        method: "ui/notifications/tool-input",
        params: { arguments: this.app.input },
      });
      port.send({
        jsonrpc: "2.0",
        method: "ui/notifications/tool-result",
        params: this.app.result,
      });
      // Anything that changed between the initialize answer and now.
      this.contextChanged();
      return;
    }
    if (
      method === "ui/notifications/size-changed" &&
      typeof params.height === "number" &&
      Number.isFinite(params.height)
    )
      this.actions().resize(params.height);
  }

  private request(id: Id, method: string, params: Record<string, unknown>, port: McpAppPort) {
    const actions = this.actions();
    if (method === "ui/initialize") {
      this.port = port;
      this.initialized = false;
      const declared = mcpRecord(params.appCapabilities)?.availableDisplayModes;
      this.appModes = Array.isArray(declared)
        ? declared.filter((mode): mode is string => typeof mode === "string")
        : undefined;
      this.sent = actions.context();
      return port.send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: MCP_APP_PROTOCOL,
          hostInfo: { name: "Bycoda", version: "1" },
          hostCapabilities: {
            openLinks: {},
            serverTools: {},
            serverResources: {},
            updateModelContext: { text: {}, structuredContent: {} },
            ...(actions.message ? { message: { text: {} } } : {}),
          },
          hostContext: this.sent,
        },
      });
    }
    if (method === "ping") return this.respond(port, id, {});
    if (port.source !== this.port?.source)
      return this.fail(port, id, -32002, "The app has not initialized.");
    switch (method) {
      case "tools/call": {
        const name = params.name;
        const args = params.arguments ?? {};
        if (typeof name !== "string" || !name.trim() || name.length > 200 || !mcpRecord(args))
          return this.fail(port, id, -32602, "tools/call needs a tool name and object arguments.");
        const requestId = mcpOperationId(params._meta);
        if (requestId === null) return this.fail(port, id, -32602, "Invalid bycoda.dev/requestId.");
        return this.answer(port, id, () =>
          actions.callTool(
            name,
            args as Record<string, unknown>,
            ...(requestId ? [requestId] : []),
          ),
        );
      }
      case "resources/read": {
        const uri = params.uri;
        if (typeof uri !== "string" || !uri.startsWith("ui://") || uri.length > 2048)
          return this.fail(port, id, -32602, "Only ui:// resources can be read.");
        return this.answer(port, id, () => actions.readResource(uri));
      }
      case "ui/update-model-context": {
        const text = contextText(params.content);
        const structured = params.structuredContent;
        if (text === null || (structured !== undefined && !mcpRecord(structured)))
          return this.fail(port, id, -32602, "Model context needs text blocks or an object.");
        const value = {
          ...(text ? { text } : {}),
          ...(structured === undefined
            ? {}
            : { structured: structured as Record<string, unknown> }),
        };
        if (
          encoder.encode(JSON.stringify(value)).byteLength >
          MCP_APP_LIMITS.modelContextBytes + 64
        )
          return this.fail(port, id, -32602, "Model context is too large.");
        return this.answer(port, id, () => actions.updateModelContext(value).then(() => ({})));
      }
      case "ui/open-link": {
        const url = params.url;
        if (typeof url !== "string" || !/^https?:\/\//i.test(url) || url.length > 8192)
          return this.fail(port, id, -32602, "Only http(s) links can be opened.");
        return this.answer(port, id, () => actions.openLink(url).then(() => ({})));
      }
      case "ui/message": {
        if (!actions.message) return this.fail(port, id, -32000, "Message was not sent.");
        const text = mcpAppMessage(params);
        if (!text) return this.fail(port, id, -32602, "Expected a non-empty user text message.");
        const send = actions.message;
        return this.answer(port, id, () => send(text).then(() => ({})), "Message was not sent.");
      }
      case "ui/request-display-mode": {
        const current = actions.context().displayMode;
        const mode = params.mode;
        const allowed =
          MCP_APP_DISPLAY_MODES.includes(mode as McpAppDisplayMode) &&
          (this.appModes === undefined || this.appModes.includes(mode as string));
        return this.respond(port, id, {
          mode: allowed ? actions.requestDisplayMode(mode as McpAppDisplayMode) : current,
        });
      }
      default:
        return this.fail(port, id, -32601, "Unsupported MCP app method.");
    }
  }

  private answer(port: McpAppPort, id: Id, run: () => Promise<unknown>, failure = FAILED) {
    if (this.pending >= MCP_APP_LIMITS.inFlight)
      return this.fail(port, id, -32000, "Too many requests are running.");
    this.pending += 1;
    void run().then(
      (result) => {
        this.pending -= 1;
        this.respond(port, id, mcpRecord(result) ?? {});
      },
      () => {
        this.pending -= 1;
        this.fail(port, id, -32000, failure);
      },
    );
  }

  /** A frame that reloaded or left meanwhile gets nothing: the port drops it. */
  private respond(port: McpAppPort, id: Id, result: Record<string, unknown>) {
    port.send({ jsonrpc: "2.0", id, result });
  }

  private fail(port: McpAppPort, id: Id, code: number, message: string) {
    port.send({ jsonrpc: "2.0", id, error: { code, message } });
  }
}
