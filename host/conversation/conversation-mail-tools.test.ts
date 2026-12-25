import { describe, expect, it } from "vitest";
import { BYCODA_ACTION_LABELS } from "../../src/shared/model/bycodaConversationLabels";
import { NATIVE_SERVICES_RPC_SCHEMAS } from "../../src/shared/model/host-contracts/native-services";
import { externalMcpCatalog, managedMcpCatalog, mcpCatalog } from "../mcp/http/grant-scope";
import { sessionRpcTimeoutMs } from "../mcp/http/tool-calls";
import type { McpGrant } from "../mcp/mcp-tokens";
import { assistantThreadToolAllowed } from "../server/tools-assistant-thread";
import { voiceToolAllowedInScope } from "../voice/voice-tool-scope";
import { voiceToolCatalog } from "../voice/voice-tools";
import {
  ConversationDesktopRelay,
  SESSION_FULL_ACCESS_ACTIONS,
} from "./conversation-desktop-relay";
import { MAIL_CONVERSATION_TOOLS, isMailConversationTool } from "./conversation-mail-tools";
import {
  conversationAuthorizationScope,
  conversationToolCatalog,
  sessionConversationToolCatalog,
  validateConversationTool,
  validateSessionConversationTool,
} from "./conversation-tools";
import { isPassiveManagedTool, searchHubTools, searchManagedTools } from "./tool-management";

const externalGrant: McpGrant = {
  id: "ext-mail-test",
  name: "External full grant",
  projectId: "project-1",
  createdAt: 1,
  expiresAt: 2,
  scopes: {
    conversation: ["read", "write"],
    social: ["read", "write"],
    "runtime-logs": ["read"],
    hub: ["read"],
  },
};

describe("conversation mail tools", () => {
  it("registers only read-only sessionMail.search and sessionMail.read for coding sessions", () => {
    expect(Object.keys(MAIL_CONVERSATION_TOOLS)).toEqual([
      "sessionMail.search",
      "sessionMail.read",
    ]);
    expect(isMailConversationTool("sessionMail.search")).toBe(true);
    expect(isMailConversationTool("sessionMail.read")).toBe(true);
    for (const forbidden of [
      "mail.send",
      "mail.reply",
      "mail.delete",
      "mail.draft",
      "mailMentions.read",
    ])
      expect(isMailConversationTool(forbidden)).toBe(false);

    const sessionCatalog = sessionConversationToolCatalog();
    const nonSessionCatalog = conversationToolCatalog(false);
    const externalCatalog = externalMcpCatalog("conversation", externalGrant);
    const voiceCatalog = voiceToolCatalog();

    for (const action of ["sessionMail.search", "sessionMail.read"] as const) {
      const entry = sessionCatalog.find((tool) => tool.action === action);
      expect(entry, action).toBeDefined();
      expect(conversationAuthorizationScope(action)).toBe("read");
      expect(entry?.annotations).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      });
      expect(BYCODA_ACTION_LABELS[action]).toBeTruthy();

      // Hidden from Room, voice, and external MCP catalogs.
      expect(nonSessionCatalog.some((tool) => tool.action === action)).toBe(false);
      expect(mcpCatalog("conversation", false).some((tool) => tool.action === action)).toBe(false);
      expect(externalCatalog.some((tool) => tool.action === action)).toBe(false);
      expect(voiceCatalog.some((tool) => tool.action === action)).toBe(false);
      expect(assistantThreadToolAllowed(action)).toBe(false);
      expect(
        voiceToolAllowedInScope(
          { family: "conversation", action },
          { projectId: "project-1", sessionId: "session-1" },
        ),
      ).toBe(false);
      expect(
        voiceToolAllowedInScope({ family: "conversation", action }, { threadId: "room-1" }),
      ).toBe(false);
    }
  });

  it("keeps mail tools out of passive auto-read approval while remaining searchable in Hub", () => {
    const codingCatalog = managedMcpCatalog(undefined, true);
    for (const action of ["sessionMail.search", "sessionMail.read"] as const) {
      const managed = codingCatalog.find((tool) => tool.id === `conversation:${action}`);
      expect(managed, action).toBeDefined();
      expect(managed?.supported).toBe(true);
      expect(managed?.authorization.legacyScope).toBe("read");
      expect(managed?.authorization.requirement).toBe("native-owner-approval");
      expect(managed?.effects).toEqual(["read", "execution"]);
      expect(isPassiveManagedTool(managed!)).toBe(false);
    }

    // Searchable by family and email/mail keywords.
    const byFamily = searchHubTools(codingCatalog, { family: "sessionMail" });
    expect(byFamily.tools.map((tool) => tool.action)).toEqual([
      "sessionMail.search",
      "sessionMail.read",
    ]);
    const byKeyword = searchManagedTools(codingCatalog, { query: "search email", limit: 5 });
    expect(byKeyword.tools.map((tool) => tool.id)).toContain("conversation:sessionMail.search");
    const byRead = searchManagedTools(codingCatalog, { query: "read email thread", limit: 5 });
    expect(byRead.tools.map((tool) => tool.id)).toContain("conversation:sessionMail.read");

    // External managed catalog excludes mail tools.
    const externalManaged = managedMcpCatalog(externalGrant, false);
    expect(externalManaged.some((tool) => tool.family === "mail")).toBe(false);
  });

  it("validates exact session inputs and rejects non-session validation or invalid refs", () => {
    // Non-session validator refuses mail tools outright.
    expect(() => validateConversationTool("sessionMail.search", {})).toThrow(
      "Unsupported conversation tool.",
    );
    expect(() => validateConversationTool("sessionMail.read", { ref: "abc123" })).toThrow(
      "Unsupported conversation tool.",
    );

    // sessionMail.search accepts omitted or bounded query and rejects extra/protected fields.
    expect(() => validateSessionConversationTool("sessionMail.search", {})).not.toThrow();
    expect(() =>
      validateSessionConversationTool("sessionMail.search", { query: "" }),
    ).not.toThrow();
    expect(() =>
      validateSessionConversationTool("sessionMail.search", { query: "invoice from ada" }),
    ).not.toThrow();
    expect(() =>
      validateSessionConversationTool("sessionMail.search", { query: "a".repeat(512) }),
    ).not.toThrow();
    for (const bad of [
      { query: "a".repeat(513) },
      { query: 42 },
      { query: "a\0b" },
      { query: "ok", extra: true },
      { projectId: "other" },
    ])
      expect(
        () => validateSessionConversationTool("sessionMail.search", bad),
        JSON.stringify(bad),
      ).toThrow();

    // sessionMail.read accepts @mail:<ref> token or raw base64url ref (1..2048).
    const canonicalRef = "01234567-abcd-4321-abcd-012345678901_42_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    for (const good of [
      { ref: canonicalRef },
      { ref: `@mail:${canonicalRef}` },
      { ref: "A_b-09" },
      { ref: "@mail:A_b-09" },
      { ref: "a".repeat(2048) },
      { ref: `@mail:${"a".repeat(2048)}` },
    ])
      expect(
        () => validateSessionConversationTool("sessionMail.read", good),
        good.ref,
      ).not.toThrow();

    for (const bad of [
      {},
      { ref: "" },
      { ref: "@mail:" },
      { ref: "@email:abc123" },
      { ref: "a".repeat(2049) },
      { ref: `@mail:${"a".repeat(2049)}` },
      { ref: "bad ref" },
      { ref: "@mail:bad ref" },
      { ref: "../secret" },
      { ref: "abc\ndef" },
      { ref: "abc\0def" },
      { ref: "abc", extra: true },
      { ref: "abc", sessionId: "other" },
    ])
      expect(
        () => validateSessionConversationTool("sessionMail.read", bad),
        JSON.stringify(bad),
      ).toThrow();

    // Writes and internal relay actions are unsupported.
    for (const action of ["mail.delete", "mailMentions.read"])
      expect(() => validateSessionConversationTool(action, {})).toThrow(
        "Unsupported conversation tool.",
      );
    // The assistant's own mail tools keep their approvals and never run from a coding session.
    for (const action of ["mail.search", "mail.read", "mail.send", "mail.reply"])
      expect(() => validateSessionConversationTool(action, {})).toThrow(
        "This operation requires its original Room source.",
      );
  });

  it("supports native permission queries and owner-wait timeouts for mail actions only in sessions", async () => {
    const authParams =
      NATIVE_SERVICES_RPC_SCHEMAS["native.services.conversation.desktop.authorize"].params;
    for (const action of ["sessionMail.search", "sessionMail.read"] as const) {
      expect(SESSION_FULL_ACCESS_ACTIONS.has(action)).toBe(true);
      expect(authParams.safeParse({ id: "req", action }).success, action).toBe(true);
      expect(
        authParams.safeParse({ id: "req", action: `${action}.permission` }).success,
        `${action}.permission`,
      ).toBe(true);
      expect(sessionRpcTimeoutMs(action)).toBeGreaterThan(240_000);
      expect(sessionRpcTimeoutMs(action)).toBeLessThan(250_000);
    }

    const relay = new ConversationDesktopRelay("host");
    await relay.take("native");
    expect(() =>
      relay.call("sessionMail.search", {}, "/project", {
        kind: "assistant-thread",
        threadId: "room-1",
        projectId: "project-1",
        provider: "assistant",
      }),
    ).toThrow("requires a coding session");
    expect(() =>
      relay.callAssistantThread(
        "sessionMail.read",
        { ref: "abc" },
        { threadId: "room-1", environmentId: "host" },
        () => true,
      ),
    ).toThrow("Unsupported global assistant desktop operation.");
    relay.close();
  });
});
