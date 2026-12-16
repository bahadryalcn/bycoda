import {
  messagingServices,
  managedPrefix as prefix,
} from "../../src/shared/model/managedIntegrations";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import {
  REMOTE_INBOX_PROVIDERS,
  type RemoteInboxReceipt,
} from "../../src/features/inbox/model/remoteInbox";
import { callResult } from "../mcp/hub/tool-results";
import { pageRows } from "../mcp/hub/execution-plan";
import { MANAGED_MESSAGE_TOOLS } from "./managed-messages";

export type ManagedRequest = (
  action: "inbox.providers.connections" | "inbox.providers.list" | "inbox.result",
  args: Record<string, unknown>,
  cachedOnly: boolean,
) => Promise<unknown>;
const work = new Set<string>(REMOTE_INBOX_PROVIDERS);
const providers = new Set([...work, ...messagingServices]);
export function managedProvider(server: string) {
  if (!server.startsWith(prefix)) return;
  const id = server.slice(prefix.length);
  if (providers.has(id)) return id;
}
const list = z.strictObject({
  search: z.string().max(500).optional(),
  assignedToMe: z.boolean().optional(),
  state: z.enum(["open", "all"]).optional(),
  githubKinds: z
    .array(z.enum(["issue", "pr"]))
    .max(2)
    .optional(),
});
const status = z.strictObject({});
const item = z.object({
  provider: z.string(),
  kind: z.string(),
  number: z.number(),
  title: z.string(),
  url: z.string(),
  state: z.string(),
  repo: z.string(),
  updatedAt: z.string(),
  identifier: z.string().optional(),
  id: z.string().optional(),
});
const connection = z.object({ provider: z.string(), connected: z.boolean() });

/** Every managed read returns `{ items }`; plans and programs select it when path is omitted. */
export const MANAGED_ROWS_PATH = "items";

export function managedDescription(id: string, tool?: string) {
  const server = prefix + id;
  const name = work.has(id) ? "list" : "status";
  if (tool !== undefined && tool !== name) throw new Error("Unknown Bycoda integration tool.");
  return {
    server,
    name,
    access: "read" as const,
    description: work.has(id)
      ? "List project Inbox items. Row: provider, kind (GitHub issue or pr), number, title, url, state, repo, updatedAt (ISO), optional identifier (issue key) and id. Direct calls return up to 20 rows. For more rows, counts or matching, read once in an mcp.execute program; rows arrive as Row[]."
      : "Connection status only. No private messages. Row: provider, connected.",
    signature: name + "(input)",
    inputSchema: z.toJSONSchema(work.has(id) ? list : status),
    outputSchema: z.toJSONSchema(z.object({ items: z.array(work.has(id) ? item : connection) })),
  };
}

async function receipt(
  request: ManagedRequest,
  action: "inbox.providers.connections" | "inbox.providers.list",
  args: Record<string, unknown>,
  cachedOnly: boolean,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  let response = (await request(action, args, cachedOnly)) as RemoteInboxReceipt;
  while (response.state === "queued" || response.state === "running") {
    await wait(150, undefined, { signal });
    response = (await request(
      "inbox.result",
      { requestId: args.requestId },
      cachedOnly,
    )) as RemoteInboxReceipt;
  }
  signal.throwIfAborted();
  if (response.state !== "completed")
    throw new Error("Bycoda integration read failed. Check Integrations.");
  return response.result;
}

export async function managedServers(
  request: ManagedRequest | undefined,
  query: string | undefined,
  parent?: AbortSignal,
  options?: { includeMessages?: boolean },
) {
  if (!request) return [];
  // An idle desktop can take five seconds to collect the job, then needs a second
  // heartbeat to deliver the native provider checks.
  const deadline = AbortSignal.timeout(12_000);
  const signal = parent ? AbortSignal.any([parent, deadline]) : deadline;
  try {
    const result = await receipt(
      request,
      "inbox.providers.connections",
      { requestId: randomUUID() },
      false,
      signal,
    );
    return connected(result).flatMap((id) => {
      const name = prefix + id;
      const tool = managedDescription(id);
      const withMessages = options?.includeMessages === true && !work.has(id);
      const summary = withMessages
        ? "Managed by Bycoda. status: Connection status only. Read-only message tools (" +
          MANAGED_MESSAGE_TOOLS.join(", ") +
          ") require owner approval for each request."
        : "Managed by Bycoda. " + tool.name + ": " + tool.description;
      return query && !(name + " " + summary).toLowerCase().includes(query.toLowerCase())
        ? []
        : [
            {
              name,
              byfuseRead: `${name}/${tool.name}`,
              summary,
              managedBy: "Bycoda",
              toolCount: withMessages ? 1 + MANAGED_MESSAGE_TOOLS.length : 1,
              state: "cached",
              scope: "user",
              access: "on-demand",
              auth: "none",
              kind: "integration",
              origin: "bycoda",
              enabled: true,
              drift: null,
            },
          ];
    });
  } catch {
    parent?.throwIfAborted();
    return [];
  }
}

function connected(result: unknown) {
  if (!Array.isArray(result)) return [];
  return [
    ...new Set(
      result.flatMap((row) =>
        row?.connected === true && providers.has(row.provider) ? [String(row.provider)] : [],
      ),
    ),
  ];
}

export async function managedRead(
  request: ManagedRequest,
  id: string,
  tool: string,
  input: unknown,
  requestId: string,
  cachedOnly: boolean,
  forPlan: boolean,
  parent?: AbortSignal,
  seconds = 60,
  program?: { connectedProviders?: string[] },
) {
  managedDescription(id, tool);
  const args = (work.has(id) ? list : status).parse(input);
  const deadline = AbortSignal.timeout(seconds * 1000);
  const signal = parent ? AbortSignal.any([parent, deadline]) : deadline;
  const key = createHash("sha256").update(requestId).digest("hex");
  // A program calls its aliases sequentially. The desktop returns every provider
  // in one status reply. Reuse only those names, never the item or approval data.
  const scope = forPlan && work.has(id) ? program : undefined;
  let names = scope?.connectedProviders;
  if (!names) {
    names = connected(
      await receipt(
        request,
        "inbox.providers.connections",
        { requestId: "status_" + id + "_" + key },
        cachedOnly,
        signal,
      ),
    );
    if (scope) scope.connectedProviders = names;
  }
  if (!names.includes(id)) throw new Error("Integration unavailable. Check Bycoda Integrations.");
  if (!work.has(id))
    return callResult(
      { structuredContent: { items: [{ provider: id, connected: true }] } },
      [],
      undefined,
      forPlan,
    );
  const data = (await receipt(
    request,
    "inbox.providers.list",
    { ...args, provider: id, requestId: "list_" + key },
    cachedOnly,
    signal,
  )) as { items?: unknown[]; errors?: Record<string, unknown> };
  if (!Array.isArray(data?.items) || data.errors?.[id])
    throw new Error("Bycoda Inbox could not read this integration.");
  const items = data.items.map((row) => item.parse(row)).filter((row) => row.provider === id);
  // Page only the direct reply. A cached plan reads the complete scoped Inbox receipt.
  if (!forPlan) {
    const page = pageRows(items, undefined, 0, 20);
    if (page.hasMore) {
      const structuredContent = {
        items: page.output,
        total: items.length,
        hasMore: true,
        nextOffset: page.nextOffset,
        requestId,
      };
      return {
        ...callResult({ structuredContent }, [], undefined),
        truncated: true,
        text: "Partial list. Continue with mcp.execute, cachedOnly:true, offset:nextOffset and one source with the same server, tool, arguments, requestId and path items.",
      };
    }
  }
  return callResult({ structuredContent: { items } }, [], undefined, forPlan);
}
