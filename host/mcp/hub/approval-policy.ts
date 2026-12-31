import type { RuntimeMode } from "../../../src/features/sessions/model/session";
import {
  DELEGATION_CHAT_ONLY_KEY,
  DELEGATION_PARENT_KEY,
  decodeDelegationParent,
  type DelegationKind,
} from "../../../src/shared/model/host-contracts/delegation";

/**
 * Whether a Hub MCP tool call runs without asking the owner. One policy for every route:
 * the gateway (`mcp.tools.call`), wired `/mcp/ext/<name>` calls and calls an MCP App starts.
 * Read-tool arguments can still carry data to the server; the policy only gates effects.
 */
export type McpCallRoute = "gateway" | "wired" | "app";
export type McpToolAccess = "read" | "write";
export type McpCallDecision = "allow" | "ask";

const MODES: readonly RuntimeMode[] = ["supervised", "auto-accept-edits", "auto", "full-access"];
const modeOf = (value: string | undefined): RuntimeMode =>
  MODES.includes(value as RuntimeMode) ? (value as RuntimeMode) : "supervised";

/**
 * Providers whose own reviewer sees every Hub-gated call in the mode their process was launched
 * with. Claude Code's auto mode runs its classifier on any tool call that would otherwise need
 * permission, and no bycoda launch pre-allows a wired `mcp__<server>__*` tool or `bywire`
 * (bridgedLaunch.ts allows only the search tools). Codex `auto_review`
 * and Grok `autoMode` are not listed: nothing shows yet that their reviewers see MCP calls.
 */
const VERIFIED_REVIEWERS: Readonly<Record<string, readonly RuntimeMode[]>> = { claude: ["auto"] };

export const reviewsMcpCalls = (provider: string | undefined, launchMode: string | undefined) =>
  !!provider &&
  !!launchMode &&
  (VERIFIED_REVIEWERS[provider] ?? []).includes(launchMode as RuntimeMode);

/**
 * The mode a provider process was launched with, read from its launch arguments. Claude applies a
 * mode change only by restarting its process, so a running process keeps this mode. Undefined for
 * providers without a verified reviewer: their session mode applies.
 */
export function launchPermissionMode(
  provider: unknown,
  args: readonly string[],
): RuntimeMode | undefined {
  if (provider !== "claude") return undefined;
  const index = args.lastIndexOf("--permission-mode");
  const value = index >= 0 ? args[index + 1] : undefined;
  if (value === "auto") return "auto";
  if (value === "bypassPermissions") return "full-access";
  if (value === "acceptEdits") return "auto-accept-edits";
  return "supervised";
}

/** Hub-managed connections; every other owner-level source is a user-level provider file. */
const HUB_MANAGED = new Set(["bycoda", "bycoda-project"]);

/**
 * Read annotations come from the server, so they count only when the owner chose the connection:
 * Hub-managed (its launch replaces any file copy), or declared only in user-level provider files.
 * A repository file (`.mcp.json`, `.cursor/mcp.json`, `.codex/config.toml`, a project
 * `opencode.json`, `mcp.json`, project plugins, Claude local scope) can name any server and set
 * its environment, so a connection it declares counts as writes.
 */
export const trustsToolAnnotations = (sources: readonly string[]): boolean =>
  sources.some((source) => HUB_MANAGED.has(source)) ||
  (sources.length > 0 && sources.every((source) => !source.endsWith("-project")));

/** Whether the server itself says if a tool only reads. Only a silent tool is the owner's to classify. */
export const declaresToolAccess = (annotations: Record<string, unknown> | undefined): boolean =>
  (annotations?.readOnlyHint !== undefined && annotations.readOnlyHint !== null) ||
  annotations?.destructiveHint === true;

/** `ownerRead` is the owner's statement that this tool only reads; it never overrides the server's. */
export function mcpToolAccess(
  annotations: Record<string, unknown> | undefined,
  sources: readonly string[],
  ownerRead = false,
): McpToolAccess {
  if (!trustsToolAnnotations(sources) || annotations?.destructiveHint === true) return "write";
  return annotations?.readOnlyHint === true || (ownerRead && !declaresToolAccess(annotations))
    ? "read"
    : "write";
}

export function mcpCallApproval(input: {
  mode: string | undefined;
  route: McpCallRoute;
  access: McpToolAccess;
  provider?: string;
  /** Mode of the provider process making the call, from the Host's launch record. */
  launchMode?: string;
}): McpCallDecision {
  const mode = modeOf(input.mode);
  if (mode === "full-access" || input.access === "read") return "allow";
  // An app call never passed the provider's reviewer.
  if (mode === "auto" && input.route !== "app" && reviewsMcpCalls(input.provider, input.launchMode))
    return "allow";
  return "ask";
}

/** The caller may only read here, and the Hub does not know this tool as a read. Nothing ran. */
export class McpWriteRefused extends Error {
  readonly preEffect = true;
  constructor() {
    super("This conversation can call read-only MCP tools only.");
    this.name = "McpWriteRefused";
  }
}

/** A delegated child is never more permissive than its parent. */
export function narrowerMode(child: string | undefined, parent: string | undefined): RuntimeMode {
  const a = modeOf(child);
  const b = modeOf(parent);
  return MODES.indexOf(a) <= MODES.indexOf(b) ? a : b;
}

export type McpDelegation = { kind: DelegationKind; parentSessionId: string; readOnly: boolean };
/** A child's run in the delegation store, the authority on its parent and role. */
export type McpDelegationLink = {
  kind: DelegationKind;
  parentSessionId: string;
  chatOnly: boolean;
};

/**
 * A session's delegation for MCP scoping and approvals. The delegation store's `link` decides
 * when there is one; the session's parent marker covers a child the store does not list.
 * Advisors and chat-only (`files: false`) children are reviewers: read tools only. Host callers
 * use `ConversationDelegation.mcpDelegation`, which reads the store.
 */
export function mcpDelegation(
  settings: Readonly<Record<string, string>> | undefined,
  link?: McpDelegationLink,
): McpDelegation | undefined {
  if (link)
    return {
      kind: link.kind,
      parentSessionId: link.parentSessionId,
      readOnly:
        link.kind === "advisor" || link.chatOnly || settings?.[DELEGATION_CHAT_ONLY_KEY] === "on",
    };
  if (!settings?.[DELEGATION_PARENT_KEY]) return undefined;
  const parent = decodeDelegationParent(settings[DELEGATION_PARENT_KEY]);
  // A marker that does not decode is still a child; it gets the narrowest role.
  if (!parent) return { kind: "advisor", parentSessionId: "", readOnly: true };
  return {
    kind: parent.kind,
    parentSessionId: parent.parentSessionId,
    readOnly: parent.kind === "advisor" || settings[DELEGATION_CHAT_ONLY_KEY] === "on",
  };
}

/** Connection management, sign-in and private mail stay with the owner's own conversations. */
export const CHILD_DENIED_MCP_ACTIONS: ReadonlySet<string> = new Set([
  "mcp.workflow",
  "mcp.messages",
  "mcp.templates",
  "mcp.signIn",
  "mcp.apply",
  "mcp.setEnabled",
  "mcp.connection.authorize",
  "sessionMail.search",
  "sessionMail.read",
]);

const MAX_PINNED_SESSIONS = 256;
const MAX_PINNED_TOOLS = 2_000;

export class ToolAccessPins {
  private readonly sessions = new Map<string, Map<string, McpToolAccess>>();

  pin(sessionId: string, server: string, tool: string, access: McpToolAccess): McpToolAccess {
    let tools = this.sessions.get(sessionId);
    if (tools) {
      // Most recently used sessions stay; the oldest is dropped first.
      this.sessions.delete(sessionId);
      this.sessions.set(sessionId, tools);
    } else {
      if (this.sessions.size >= MAX_PINNED_SESSIONS)
        this.sessions.delete(this.sessions.keys().next().value!);
      tools = new Map();
      this.sessions.set(sessionId, tools);
    }
    const key = `${server}\0${tool}`;
    const pinned = tools.get(key);
    if (pinned) {
      if (pinned === "write") return "write";
      if (access === "write") tools.set(key, "write");
      return access;
    }
    if (tools.size >= MAX_PINNED_TOOLS) return "write";
    tools.set(key, access);
    return access;
  }
}
