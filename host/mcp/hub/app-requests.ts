import { dirname } from "node:path";
import { assertDomainAuthority, type HostDomainContext } from "../../domains/context";
import { readInlineVisual } from "../../conversation/inline-visual-store";
import { inlineVisualIds } from "../../conversation/inline-visual-retention";
import {
  conversationExternalMcp,
  type ConversationExternalMcp,
  type McpAppCaller,
} from "../../conversation/conversation-external-mcp-tools";
import { hubGatewayTools } from "./external-tools";
import type { McpHub } from "./hub";
import {
  MCP_APP_LIMITS,
  McpAppCallToolParamsSchema,
  McpAppModelContextParamsSchema,
  McpAppReadResourceParamsSchema,
  type McpAppCallToolResult,
  type McpAppModelContextResult,
  type McpAppReadResourceResult,
} from "../../../src/shared/model/host-contracts/mcp-apps";
import type { McpAppData } from "../../../src/features/sessions/model/mcpApp";
import { mcpAppModelContexts, type McpAppModelContexts } from "./app-model-context";
import type { McpDelegation } from "./approval-policy";
import type { ConversationDelegation } from "../../delegation/service";

type StoredSession = {
  projectId: string;
  session: {
    blocks: readonly { inlineVisual?: unknown }[];
    harness: string;
    runtimeMode?: string;
    modelSettings?: Record<string, string>;
    title?: string;
  };
};

export type McpAppRequestPorts = {
  session(sessionId: string): Promise<StoredSession>;
  projectCwd(projectId: string): Promise<string | undefined>;
  /** Host data folder holding the stored app views. */
  dataDir: string;
  mcp(): Pick<ConversationExternalMcp, "callFromApp" | "readFromApp">;
  contexts?: McpAppModelContexts;
  /** The Host's one delegation reading (`ConversationDelegation.mcpDelegation`). */
  delegation(
    sessionId: string,
    settings?: Readonly<Record<string, string>>,
  ): Promise<McpDelegation | undefined>;
};

/** Requests in flight per (session, view), shared by every transport. */
const inFlight = new Map<string, number>();

async function bounded<T>(key: string, run: () => Promise<T>): Promise<T> {
  const count = inFlight.get(key) ?? 0;
  if (count >= MCP_APP_LIMITS.inFlight) throw new Error("Too many MCP app requests are running.");
  inFlight.set(key, count + 1);
  try {
    return await run();
  } finally {
    const left = (inFlight.get(key) ?? 1) - 1;
    if (left > 0) inFlight.set(key, left);
    else inFlight.delete(key);
  }
}

/**
 * Owner RPCs for MCP App views (`sessions.mcpApp.*`). Like `sessions.inlineVisual`, the view must
 * be in that session's transcript; in addition its stored record must name that session. The
 * server always comes from the record, never from the request.
 */
export function createMcpAppRequests(ports: McpAppRequestPorts) {
  const contexts = ports.contexts ?? mcpAppModelContexts;

  async function view(sessionId: string, visualId: string, context: HostDomainContext) {
    await assertDomainAuthority(context);
    const stored = await ports.session(sessionId);
    if (!inlineVisualIds(stored.session).includes(visualId))
      throw new Error("Visual is unavailable in this conversation");
    const source = await readInlineVisual(ports.dataDir, visualId);
    if (!source.app || source.app.sessionId !== sessionId)
      throw new Error("This visual is not an MCP app of this conversation");
    await assertDomainAuthority(context);
    return { stored, app: source.app };
  }

  async function caller(
    sessionId: string,
    visualId: string,
    stored: StoredSession,
    app: McpAppData,
    context: HostDomainContext,
  ): Promise<McpAppCaller> {
    return {
      sessionId,
      visualId,
      projectId: stored.projectId,
      provider: stored.session.harness,
      cwd: await ports.projectCwd(stored.projectId),
      modelSettings: stored.session.modelSettings,
      runtimeMode: stored.session.runtimeMode,
      server: app.server,
      authorized: () => context.authorized(),
      parentSession: async (id) => {
        const parent = await ports.session(id);
        // A parent is always in the child's project; anything else bounds the child.
        if (parent.projectId !== stored.projectId) return undefined;
        return { runtimeMode: parent.session.runtimeMode, title: parent.session.title };
      },
      delegation: () => ports.delegation(sessionId, stored.session.modelSettings),
    };
  }

  return {
    async callTool(params: unknown, context: HostDomainContext): Promise<McpAppCallToolResult> {
      const input = McpAppCallToolParamsSchema.parse(params);
      if (Buffer.byteLength(JSON.stringify(input.arguments)) > MCP_APP_LIMITS.messageBytes)
        throw new Error("MCP app tool arguments are too large.");
      const { stored, app } = await view(input.sessionId, input.visualId, context);
      return (await bounded(`${input.sessionId}\0${input.visualId}`, async () =>
        ports
          .mcp()
          .callFromApp(
            await caller(input.sessionId, input.visualId, stored, app, context),
            input.name,
            input.arguments,
            input.confirmed === true,
            input.requestId,
          ),
      )) as McpAppCallToolResult;
    },

    async readResource(
      params: unknown,
      context: HostDomainContext,
    ): Promise<McpAppReadResourceResult> {
      const input = McpAppReadResourceParamsSchema.parse(params);
      const { stored, app } = await view(input.sessionId, input.visualId, context);
      return (await bounded(`${input.sessionId}\0${input.visualId}`, async () =>
        ports
          .mcp()
          .readFromApp(
            await caller(input.sessionId, input.visualId, stored, app, context),
            input.uri,
          ),
      )) as McpAppReadResourceResult;
    },

    async modelContext(
      params: unknown,
      context: HostDomainContext,
    ): Promise<McpAppModelContextResult> {
      const input = McpAppModelContextParamsSchema.parse(params);
      const { app } = await view(input.sessionId, input.visualId, context);
      return {
        stored: contexts.set(input.sessionId, input.visualId, {
          server: app.server,
          ...(app.tool ? { tool: app.tool } : {}),
          ...(input.text === undefined ? {} : { text: input.text }),
          ...(input.structured === undefined ? {} : { structured: input.structured }),
        }),
      };
    },
  };
}

/** The Host's own ports: its session store, data folder, delegation store and approval memory. */
export function hostMcpAppRequests(dependencies: {
  engine: {
    store: {
      session(sessionId: string): Promise<StoredSession>;
      project(projectId: string): Promise<{ cwd: string }>;
      attachmentDir: string;
    };
  };
  mcpHub: McpHub;
  conversationDesktop: Parameters<typeof conversationExternalMcp>[2];
  conversationDelegation: Pick<ConversationDelegation, "mcpDelegation">;
}) {
  const { engine, mcpHub, conversationDesktop, conversationDelegation } = dependencies;
  return createMcpAppRequests({
    session: (id) => engine.store.session(id),
    projectCwd: async (id) => (await engine.store.project(id)).cwd,
    dataDir: dirname(engine.store.attachmentDir),
    mcp: () => conversationExternalMcp(mcpHub, () => hubGatewayTools(mcpHub), conversationDesktop),
    delegation: (sessionId, settings) => conversationDelegation.mcpDelegation(sessionId, settings),
  });
}
