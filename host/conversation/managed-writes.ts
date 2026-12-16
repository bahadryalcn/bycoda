import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { managedPrefix as prefix } from "../../src/shared/model/managedIntegrations";
import {
  REMOTE_INBOX_PROVIDERS,
  type RemoteInboxReceipt,
} from "../../src/features/inbox/model/remoteInbox";

/**
 * Approved writes on Bycoda-managed work items. Each write is the existing Inbox operation
 * (`inbox.comment`), so the Host's requestId receipts, listed-target check and the desktop's
 * exact owner approval all apply. Plans (`mcp.execute`) never reach this module.
 */
export type ManagedWorkspace = (
  action: "inbox.comment" | "inbox.result",
  input: Record<string, unknown>,
) => Promise<unknown>;

const work = new Set<string>(REMOTE_INBOX_PROVIDERS);
const target = z.object({
  provider: z.string(),
  kind: z.enum(["issue", "pr", "linear", "jira"]),
  number: z.number().int().positive(),
  repo: z.string().max(1000),
  id: z.string().max(200).optional(),
  identifier: z.string().max(200).optional(),
});
const comment = z.strictObject({
  item: target,
  body: z.string().trim().min(1).max(30_000),
  inReplyTo: z.string().min(1).max(200).optional(),
});

/** The write tool a managed work integration offers; undefined for any other name. */
export function managedWriteDescription(id: string, tool: string) {
  if (!work.has(id) || tool !== "comment") return;
  return {
    server: prefix + id,
    name: "comment",
    access: "write" as const,
    description:
      "Post a comment on an item from list (pass the item as listed). The owner approves the exact text. Use mcp.tools.call or an mcp.workflow write step.",
    signature: "comment(input)",
    inputSchema: z.toJSONSchema(comment),
  };
}

const POLL_MS = 250;

/**
 * Submits one managed write and waits for its receipt. `gate` brackets the owner prompt (a
 * workflow pauses its budget there). A write still pending at the deadline, or one the desktop
 * cannot confirm, reports `outcomeUnknown` instead of failing, so callers never resend it.
 */
export async function managedWrite(
  workspace: ManagedWorkspace,
  id: string,
  tool: string,
  input: unknown,
  requestId: string,
  parent?: AbortSignal,
  gate: <T>(run: () => Promise<T>) => Promise<T> = (run) => run(),
  seconds = 120,
) {
  if (!managedWriteDescription(id, tool)) throw new Error("Unknown Bycoda integration tool.");
  const { item, body, inReplyTo } = comment.parse(input);
  if (item.provider !== id) throw new Error("This item belongs to another integration.");
  // Deterministic per call ID: a retry finds the same receipt and never asks the owner twice.
  const key = "write_" + createHash("sha256").update(requestId).digest("hex");
  parent?.throwIfAborted();
  let receipt = (await gate(() =>
    workspace("inbox.comment", {
      requestId: key,
      item,
      body,
      ...(inReplyTo ? { inReplyTo } : {}),
    }),
  )) as RemoteInboxReceipt;
  const deadline = AbortSignal.timeout(seconds * 1000);
  const signal = parent ? AbortSignal.any([parent, deadline]) : deadline;
  try {
    while (receipt.state === "queued" || receipt.state === "running") {
      await wait(POLL_MS, undefined, { signal });
      receipt = (await workspace("inbox.result", { requestId: key })) as RemoteInboxReceipt;
    }
  } catch (error) {
    parent?.throwIfAborted();
    if (!deadline.aborted) throw error;
  }
  const structuredContent = { requestId: key, state: receipt.state };
  if (receipt.state === "completed") return { structuredContent, isError: false };
  if (receipt.state === "failed")
    return {
      structuredContent: { ...structuredContent, error: receipt.error ?? "Write failed." },
      isError: true,
    };
  return { structuredContent, isError: false, outcomeUnknown: true };
}
