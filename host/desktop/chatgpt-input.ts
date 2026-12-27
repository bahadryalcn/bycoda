import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { z } from "zod";
import {
  createChildProcessHandle,
  killChild,
  resolveCodexBinary,
  spawnChild,
  unwatchChild,
  watchChild,
} from "../../src/integrations/harness/core/child";
import { JsonRpcClient } from "../../src/integrations/harness/core/jsonRpc";

export type ChatGptInput = {
  action: "press" | "type" | "append" | "click";
  role?: string;
  windowId: number;
  executable: string;
  text: string;
  signal: AbortSignal;
  check: () => Promise<void>;
};
type Delivery =
  | "sent"
  | "unknown"
  | "chatgpt_unavailable"
  | "chatgpt_permission_denied"
  | "control_unmatched"
  | "document_not_found";

// Bind only the single app access question to this already approved desktop effect.
// Never persist a plugin grant, answer a form, or approve a different connector.
export function matchesAppAccess(params: unknown, threadId: string, executable: string) {
  return (
    !!threadId &&
    z
      .object({
        threadId: z.literal(threadId),
        serverName: z.literal("cua_repl"),
        environmentId: z.literal("local"),
        mode: z.literal("form"),
        requestedSchema: z.strictObject({
          type: z.literal("object"),
          properties: z.strictObject({}),
        }),
        _meta: z.object({
          codex_approval_kind: z.literal("mcp_tool_call"),
          connector_id: z.literal("computer-use"),
          tool_params: z.strictObject({ app: z.literal(executable) }),
        }),
      })
      .safeParse(params).success
  );
}

// Fixed local Computer Use cells. No model turn, user JavaScript or unscoped input.
// Windows cannot typeText(text, index). Locate the document, click it, then re-observe.
const selectDocument = String.raw`
var body = async () => {
  let state = await app.getAXState({emit:false});
  for (let retry=0; retry<2 && state.startsWith("Accessibility state unavailable"); retry++) {
    state = await app.getAXState({emit:false});
  }
  const tree = state.split("\n\n")[0];
  const docs = [...tree.matchAll(/^\t+(\d+) (document(?: |$).*)$/gm)];
  return docs.length === 1 ? docs[0] : null;
};
var doc = await body();
if (doc) { await app.click(Number(doc[1])); nodeRepl.write("selected"); }
`;

const keysyms = new Map(
  Object.entries({
    ctrl: "Control_L",
    shift: "Shift_L",
    alt: "Alt_L",
    win: "Super_L",
    return: "Return",
    escape: "Escape",
    tab: "Tab",
    delete: "Delete",
    backspace: "BackSpace",
    home: "Home",
    end: "End",
    left: "Left",
    right: "Right",
    up: "Up",
    down: "Down",
    pageup: "Page_Up",
    pagedown: "Page_Down",
    space: "space",
    insert: "Insert",
  }),
);
/** CUA uses keysyms. Unsupported names stay with the native driver. */
export function chatGptKeys(keys: string[]) {
  const mapped = keys.map(
    (key) =>
      keysyms.get(key) ??
      (/^[a-z0-9]$/.test(key)
        ? key
        : /^f(?:[1-9]|1\d|2[0-4])$/.test(key)
          ? key.toUpperCase()
          : undefined),
  );
  return mapped.every(Boolean) ? mapped.join("+") : undefined;
}

type Cell = (code: string, sendsInput?: boolean) => Promise<string | undefined>;

/** Only fixed operations cross the bridge. Never reuse an index from a different accessibility tree. */
export async function dispatchChatGptInput(input: ChatGptInput, cell: Cell): Promise<Delivery> {
  const value = JSON.stringify(input.text);
  if (input.action === "click") {
    if (!input.role || !input.text || /[\r\n]/.test(input.text)) return "control_unmatched";
    // Match and click in one cell. Only an explicit no-match proves nothing was sent.
    const result = await cell(
      String.raw`
      const label = ${value};
      const role = ${JSON.stringify(input.role.toLowerCase())};
      const rows = (await app.getAXState({emit:false})).split("\n\n")[0].split("\n");
      const hits = rows.map(row => /^\t+(\d+) ([\w-]+) (.+)$/.exec(row))
        .filter(r => r && r[2].toLowerCase() === role && (r[3] === label || r[3] === JSON.stringify(label)));
      if (hits.length === 1) {
        await app.click(Number(hits[0][1]));
        nodeRepl.write("sent");
      } else {
        nodeRepl.write("unmatched");
      }
    `,
      true,
    );
    if (result === "unmatched") return "control_unmatched";
    return result === "sent" ? "sent" : "unknown";
  }
  if (input.action === "append") {
    if ((await cell(selectDocument, true)) !== "selected") return "document_not_found";
    const observed = await cell(
      'var current=await body(); if(current && current[2]===doc[2]) nodeRepl.write("ready");',
    );
    if (observed !== "ready") return "unknown";
    // A UIA click can select the contents. Collapse the selection only for explicit append.
    const ready = await cell(
      'await app.pressKey("Control_L+End"); current=await body(); if(current && current[2]===doc[2]) nodeRepl.write("end");',
      true,
    );
    if (ready !== "end") return "unknown";
  }
  const method = input.action === "press" ? "pressKey" : "typeText";
  const result = await cell(
    "await app." + method + "(" + value + ');nodeRepl.write("sent");',
    true,
  );
  return result === "sent" ? "sent" : "unknown";
}

/** One local app-server with the bundled Computer Use plugin and no model turn. `check` runs before
 * the process starts, before every cell and before an app access question is answered; `app` is the
 * only app that question may name. */
export function openComputerUse(ports: { check: () => Promise<void>; app: () => string }) {
  const child = createChildProcessHandle("desktop-input-" + randomUUID(), undefined, "management");
  let threadId = "",
    denied = false,
    closed = false;
  const check = async () => {
    try {
      await ports.check();
    } catch (error) {
      denied = true;
      throw error;
    }
  };
  const rpc = new JsonRpcClient(
    child,
    {
      onRequest: async (id, method, params) => {
        const allowed =
          !denied &&
          method === "mcpServer/elicitation/request" &&
          matchesAppAccess(params, threadId, ports.app()) &&
          (await check().then(
            () => true,
            () => false,
          ));
        if (!allowed) denied = true;
        await rpc
          .respond(id, allowed ? { action: "accept", content: {} } : { action: "decline" })
          .catch(() => undefined);
      },
    },
    { includeJsonrpc: false, defaultRequestTimeoutMs: 12000, label: "desktop-input" },
  );
  const stop = () => {
    closed = true;
    rpc.close(new Error("Desktop input stopped."));
  };
  /** `sending` runs right before the cell leaves, once nothing can refuse it any more. */
  const cell = async (code: string, sending?: () => void) => {
    await check();
    if (denied || closed) throw new Error("Computer Use declined.");
    sending?.();
    const result = await rpc.request<{
      isError?: boolean;
      content?: { type: string; text?: string }[];
    }>("mcpServer/tool/call", {
      threadId,
      server: "cua_repl",
      environmentId: "local",
      tool: "js",
      arguments: { title: "Bycoda desktop input", code },
    });
    if (result.isError || denied) throw new Error("Computer Use unavailable.");
    return (result.content ?? []).flatMap((item) =>
      item.type === "text" ? [item.text ?? ""] : [],
    );
  };
  watchChild(child, (line) => rpc.pushLine(line), stop);
  /** False when the owner configured a server of the same name: never use that one instead. */
  const connect = async () => {
    const binary = await resolveCodexBinary();
    await check();
    await spawnChild(
      child,
      binary.path,
      ["app-server", "-c", "features.shell_tool=false"],
      homedir(),
      { provider: "codex", id: "default" },
      "codex",
      undefined,
      undefined,
      check,
    );
    await check();
    await rpc.request("initialize", {
      clientInfo: { name: "bycoda", version: "1.0.0" },
      capabilities: { experimentalApi: true },
    });
    await rpc.notify("initialized");
    const { config } = await rpc.request<{ config: { mcp_servers?: Record<string, unknown> } }>(
      "config/read",
      { cwd: homedir(), includeLayers: false },
    );
    // Use the bundled plugin, never a user-supplied MCP server with the same name.
    const servers = Object.keys(config.mcp_servers ?? {});
    if (servers.includes("cua_repl")) return false;
    const started = await rpc.request<{ thread: { id: string } }>("thread/start", {
      ephemeral: true,
      sandbox: "read-only",
      approvalPolicy: "on-request",
      config: {
        mcp_servers: Object.fromEntries(servers.map((name) => [name, { enabled: false }])),
      },
    });
    threadId = started.thread.id;
    return true;
  };
  return {
    connect,
    cell,
    stop,
    get denied() {
      return denied;
    },
    get closed() {
      return closed;
    },
    async close() {
      stop();
      unwatchChild(child);
      await killChild(child).catch(() => undefined);
    },
  };
}

export async function sendChatGptInput(input: ChatGptInput): Promise<Delivery> {
  const { signal, windowId, executable } = input;
  if (
    !Number.isSafeInteger(windowId) ||
    windowId <= 0 ||
    !/^[^\\/:*?"<>|\p{Cc}]{1,196}\.exe$/iu.test(executable)
  )
    return "chatgpt_permission_denied";
  let dispatched = false;
  const session = openComputerUse({
    app: () => executable,
    check: async () => {
      signal.throwIfAborted();
      await input.check();
      signal.throwIfAborted();
    },
  });
  signal.addEventListener("abort", session.stop, { once: true });
  const cell: Cell = async (code, sendsInput = false) =>
    (
      await session.cell(code, () => {
        dispatched ||= sendsInput;
      })
    )[0];
  try {
    if (!(await session.connect())) return "chatgpt_unavailable";
    await cell("var app=await cua.getApp({windowId:" + windowId + "});");
    return await dispatchChatGptInput(input, cell);
  } catch {
    return dispatched
      ? "unknown"
      : session.denied && !signal.aborted
        ? "chatgpt_permission_denied"
        : "chatgpt_unavailable";
  } finally {
    signal.removeEventListener("abort", session.stop);
    await session.close();
  }
}
