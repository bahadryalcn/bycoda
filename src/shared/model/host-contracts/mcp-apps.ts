import { z } from "zod";
import type { HostRpcMethodDefinition } from "./methods";
import {
  IdentifierSchema,
  JsonObjectSchema,
  WIRE_MCP_OPERATION_ID_PATTERN,
  WIRE_SHA256_PATTERN,
} from "./schemas";

/**
 * Requests an MCP App view in a transcript makes through the owner's client. The Host acts only
 * for a stored app record the session shows: the server always comes from that record.
 */
export const MCP_APP_CAPABILITY = "sessions.mcpApp.v1";

export const MCP_APP_LIMITS = {
  /** UTF-8 bytes of what one view may tell the model (text plus structured JSON). */
  modelContextBytes: 16 * 1024,
  /** UTF-8 bytes of one message from the view, and of one call's JSON arguments. */
  messageBytes: 256 * 1024,
  /** Requests of one view the Host and the client run at once. */
  inFlight: 16,
} as const;

const Target = {
  sessionId: IdentifierSchema,
  /** The stored view's content address. */
  visualId: z.string().regex(WIRE_SHA256_PATTERN),
};
/** Data from the MCP server: clients hand it to the app frame and never render it. */
const Untrusted = z.strictObject({
  untrusted: z.literal(true),
  source: z.literal("mcp-server"),
  data: JsonObjectSchema,
});

const operationId = z.string().regex(WIRE_MCP_OPERATION_ID_PATTERN);

/** Missing metadata keeps legacy behavior. Invalid IDs must never become fresh writes. */
export function mcpOperationId(meta: unknown): string | null | undefined {
  if (
    !meta ||
    typeof meta !== "object" ||
    !Object.prototype.hasOwnProperty.call(meta, "bycoda.dev/requestId")
  )
    return undefined;
  const parsed = operationId.safeParse((meta as Record<string, unknown>)["bycoda.dev/requestId"]);
  return parsed.success ? parsed.data : null;
}

export const McpAppCallToolParamsSchema = z.strictObject({
  ...Target,
  requestId: operationId.optional(),
  name: z.string().min(1).max(200),
  arguments: JsonObjectSchema,
  /** Set only after the owner allowed this tool in the client's own dialog, outside the frame. */
  confirmed: z.boolean().optional(),
});
/**
 * `confirm`: the session's mode asks the owner first; nothing ran. `argumentsPreview` is the
 * call's arguments as redacted, truncated JSON for the owner's dialog; older Hosts omit it.
 */
export const McpAppCallToolResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("ok"), result: Untrusted }),
  z.strictObject({
    status: z.literal("confirm"),
    server: z.string(),
    tool: z.string(),
    argumentsPreview: z.string().max(MCP_APP_LIMITS.messageBytes).optional(),
  }),
]);
export const McpAppReadResourceParamsSchema = z.strictObject({
  ...Target,
  uri: z.string().min(1).max(2048),
});
export const McpAppReadResourceResultSchema = Untrusted;
/** Replaces what the view tells the model with the next turn; neither field clears it. */
export const McpAppModelContextParamsSchema = z.strictObject({
  ...Target,
  text: z.string().max(MCP_APP_LIMITS.modelContextBytes).optional(),
  structured: JsonObjectSchema.optional(),
});
export const McpAppModelContextResultSchema = z.strictObject({ stored: z.boolean() });

export type McpAppCallToolParams = z.output<typeof McpAppCallToolParamsSchema>;
export type McpAppCallToolResult = z.output<typeof McpAppCallToolResultSchema>;
export type McpAppReadResourceParams = z.output<typeof McpAppReadResourceParamsSchema>;
export type McpAppReadResourceResult = z.output<typeof McpAppReadResourceResultSchema>;
export type McpAppModelContextParams = z.output<typeof McpAppModelContextParamsSchema>;
export type McpAppModelContextResult = z.output<typeof McpAppModelContextResultSchema>;

/** Session commands; none is replayed, since a tool call may write. */
export function mcpAppMethods(
  command: (params: z.ZodType, result: z.ZodType) => HostRpcMethodDefinition,
) {
  return {
    "sessions.mcpApp.callTool": command(McpAppCallToolParamsSchema, McpAppCallToolResultSchema),
    "sessions.mcpApp.readResource": command(
      McpAppReadResourceParamsSchema,
      McpAppReadResourceResultSchema,
    ),
    "sessions.mcpApp.modelContext": command(
      McpAppModelContextParamsSchema,
      McpAppModelContextResultSchema,
    ),
  };
}
