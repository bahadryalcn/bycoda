import {
  JsonRpcClient,
  type JsonRpcHandlers,
  type JsonRpcId,
  type JsonRpcMessage,
  type JsonRpcWriterView,
} from "./jsonRpc";
import { socialAcpServers, socialBridge } from "./socialBridge";
import { runtimeLogsAcpServers, runtimeLogsBridge } from "./runtimeLogsBridge";
import {
  conversationToolsAcpServers,
  conversationToolsBridge,
  hubPermissionScope,
} from "./conversationToolsBridge";
import { nativeOutputSink, type NativeOutputWork } from "./nativeOutputDelivery";
import type { ChildProcessHandle, ChildTurnWriter } from "./child";
import { homeDir } from "../../../platform/tauri/fs";

export type { JsonRpcMessage };

const CHILD_PURPOSE = Symbol.for("bycoda.childProcessPurpose");
const SESSION_METHODS = ["session/new", "session/load", "session/resume", "session/fork"];
function isHomeRelative(cwd: string): boolean {
  return cwd === "~" || cwd.startsWith("~/") || cwd.startsWith("~\\");
}

export type AcpHandlers = {
  onNotification?: (
    method: string,
    params: unknown,
    work?: NativeOutputWork,
  ) => void | Promise<void>;
  onRequest?: (
    id: number,
    method: string,
    params: unknown,
    work?: NativeOutputWork,
  ) => void | Promise<void>;
};

export type AcpClientOptions = {
  /** The agent's provider id: Hub servers it loads itself are not wired again. */
  provider?: string;
  /** True outside plan turns: a Host-gated MCP call is then allowed without the agent's prompt. */
  hostGated?: () => boolean;
  /** True for helper/probe/text processes that own no stored conversation and must not request session tool grants. */
  sessionless?: boolean;
};

export type AcpWriterView = Pick<
  AcpClient,
  "request" | "requestWithNativeOutput" | "notify" | "respond" | "respondError" | "isClosed"
>;

/** ACP JSON-RPC client — thin wrapper preserving the Cursor numeric-id API. */
export class AcpClient {
  private readonly rpc: JsonRpcClient;
  private readonly sessionId: string;
  private readonly sessionless: boolean;

  constructor(
    child: ChildProcessHandle,
    private readonly handlers: AcpHandlers,
    private readonly options: AcpClientOptions = {},
  ) {
    this.sessionId = child.sessionId;
    this.sessionless =
      options.sessionless === true || Reflect.get(child as object, CHILD_PURPOSE) !== undefined;
    const rpcHandlers: JsonRpcHandlers = {
      onNotification: (method, params, work) =>
        this.handlers.onNotification?.(method, params, work),
      onRequest: async (id, method, params, work) => {
        const numeric = typeof id === "number" ? id : Number(id);
        if (method === "session/request_permission" && params && typeof params === "object") {
          const request = params as {
            toolCall?: Record<string, unknown>;
            tool_call?: Record<string, unknown>;
            options?: { kind: string; optionId: string }[];
          };
          const call = request.toolCall ?? request.tool_call;
          const name = call?.name;
          const option = Array.isArray(request.options)
            ? request.options.find(
                (entry) => entry.kind === "allow_once" && typeof entry.optionId === "string",
              )
            : undefined;
          const scope =
            option && typeof name === "string"
              ? hubPermissionScope(
                  this.sessionId,
                  name,
                  call?.rawInput ?? call?.raw_input ?? call?.input ?? call?.arguments,
                )
              : undefined;
          const resolved = scope instanceof Promise ? await scope : scope;
          if (
            option &&
            (resolved === "read" || (resolved === "host" && this.options.hostGated?.() === true))
          ) {
            return await nativeOutputSink(work ?? null, () =>
              this.rpc.respond(numeric, {
                outcome: { outcome: "selected", optionId: option.optionId },
              }),
            )();
          }
        }
        return this.handlers.onRequest?.(numeric, method, params, work);
      },
    };
    this.rpc = new JsonRpcClient(child, rpcHandlers, {
      includeJsonrpc: true,
      label: "acp",
    });
  }

  pushLine(line: string) {
    this.rpc.pushLine(line);
  }

  close(error?: Error) {
    this.rpc.close(error);
  }

  rejectPending(error?: Error, options?: { keepNativeOutput?: boolean }) {
    this.rpc.rejectPending(error, options);
  }

  get isClosed(): boolean {
    return this.rpc.isClosed;
  }

  assertProcess(handle: ChildProcessHandle): void {
    this.rpc.assertProcess(handle);
  }

  withWriter(writer: ChildTurnWriter): AcpWriterView {
    // This exact view is captured before any bridge Promise is scheduled.
    const rpc = this.rpc.withWriter(writer);
    return Object.freeze({
      get isClosed() {
        return rpc.isClosed;
      },
      request: <T>(
        method: string,
        params?: unknown,
        timeoutMs = 0,
        consume?: (value: T, work: NativeOutputWork | null) => T | Promise<T>,
      ) => this.requestOwned(rpc, method, params, timeoutMs, consume),
      requestWithNativeOutput: <T>(
        method: string,
        params: unknown,
        consume: (value: T, work: NativeOutputWork | null) => T | Promise<T>,
        timeoutMs = 0,
      ) => this.requestOwned(rpc, method, params, timeoutMs, consume),
      notify: (method: string, params?: unknown) => rpc.notify(method, params),
      respond: (id: number, result: unknown, onActualWrite?: (write: Promise<void>) => void) =>
        rpc.respond(id, result, onActualWrite),
      respondError: (id: number, error: { code: number; message: string; data?: unknown }) =>
        rpc.respondError(id, error),
    });
  }

  request<T>(
    method: string,
    params?: unknown,
    timeoutMs = 0,
    consume?: (value: T, work: NativeOutputWork | null) => T | Promise<T>,
  ): Promise<T> {
    return this.requestOwned(this.rpc, method, params, timeoutMs, consume);
  }

  private requestOwned<T>(
    rpc: JsonRpcClient | JsonRpcWriterView,
    method: string,
    params?: unknown,
    timeoutMs = 0,
    consume?: (value: T, work: NativeOutputWork | null) => T | Promise<T>,
  ): Promise<T> {
    // ACP requires an absolute cwd; "~" (the project-less session folder) is the home folder.
    const tilde =
      SESSION_METHODS.includes(method) && params && typeof params === "object"
        ? (params as { cwd?: unknown }).cwd
        : undefined;
    if (typeof tilde === "string" && isHomeRelative(tilde)) {
      return homeDir().then((home) => {
        const cwd = tilde === "~" ? home : `${home.replace(/[\\/]+$/, "")}/${tilde.slice(2)}`;
        return this.requestOwned(
          rpc,
          method,
          { ...(params as Record<string, unknown>), cwd },
          timeoutMs,
          consume,
        );
      });
    }
    if (
      !this.sessionless &&
      SESSION_METHODS.includes(method) &&
      params &&
      typeof params === "object" &&
      "mcpServers" in params
    ) {
      const sessionId = this.sessionId.replace(/#\d+$/, "");
      return Promise.all([
        socialBridge(sessionId),
        runtimeLogsBridge(sessionId),
        conversationToolsBridge(sessionId),
      ]).then(([bridge, logs, conversation]) => {
        const value = params as Record<string, unknown>;
        const servers = Array.isArray(value.mcpServers) ? value.mcpServers : [];
        const existingNames = new Set(
          servers
            .map((server) =>
              server && typeof server === "object"
                ? (server as { name?: unknown }).name
                : undefined,
            )
            .filter((name): name is string => typeof name === "string"),
        );
        return rpc.request<T>(
          method,
          {
            ...value,
            mcpServers: [
              ...servers.filter(
                (server) =>
                  !(
                    (bridge || conversation?.hubGroups?.includes("social")) &&
                    server?.name === "bycoda-social"
                  ) &&
                  !(
                    (logs || conversation?.hubGroups?.includes("runtime-logs")) &&
                    server?.name === "bycoda-runtime-logs"
                  ) &&
                  !(conversation && server?.name === "bycoda-conversation"),
              ),
              ...socialAcpServers(conversation?.hubGroups?.includes("social") ? null : bridge),
              ...runtimeLogsAcpServers(
                conversation?.hubGroups?.includes("runtime-logs") ? null : logs,
              ),
              ...conversationToolsAcpServers(conversation, this.options.provider).filter(
                (server) => server.name !== "bykit" || !existingNames.has("bykit"),
              ),
            ],
          },
          timeoutMs,
          ...(consume ? ([consume] as const) : []),
        );
      });
    }
    return rpc.request<T>(method, params, timeoutMs, ...(consume ? ([consume] as const) : []));
  }

  requestWithNativeOutput<T>(
    method: string,
    params: unknown,
    consume: (value: T, work: NativeOutputWork | null) => T | Promise<T>,
    timeoutMs = 0,
  ): Promise<T> {
    return this.request(method, params, timeoutMs, consume);
  }

  notify(method: string, params?: unknown): Promise<void> {
    return this.rpc.notify(method, params);
  }

  respond(
    id: number,
    result: unknown,
    onActualWrite?: (write: Promise<void>) => void,
  ): Promise<void> {
    return this.rpc.respond(id as JsonRpcId, result, onActualWrite);
  }

  respondError(
    id: number,
    error: { code: number; message: string; data?: unknown },
  ): Promise<void> {
    return this.rpc.respondError(id as JsonRpcId, error);
  }
}
