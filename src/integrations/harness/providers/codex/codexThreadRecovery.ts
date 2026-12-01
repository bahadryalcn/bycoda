import { t } from "../../../../shared/i18n/core";
import { errorText } from "../../../../shared/lib/errors";
import { ProviderSessionChangedError } from "../../core/providerSession";
import type { JsonRpcWriterView } from "../turnWriter";

export class CodexArchivedThreadError extends Error {
  constructor(
    readonly threadId: string,
    override readonly cause: unknown,
  ) {
    super(`Codex session ${threadId} is archived: ${errorText(cause)}`);
    this.name = "CodexArchivedThreadError";
  }
}

/** Called only during an explicitly requested continuation, before turn/start. */
export async function resumeCodexThread<T extends { thread?: { id?: string } }>(
  rpc: Pick<JsonRpcWriterView, "request">,
  threadId: string,
  params: Record<string, unknown>,
  timeoutMs: number,
): Promise<T> {
  const resume = () => rpc.request<T>("thread/resume", params, timeoutMs);
  let result: T;
  try {
    result = await resume();
  } catch (error) {
    const message = errorText(error);
    // Codex words this as "session <id> is archived." or "thread <id> is archived"; only the exact id qualifies.
    if (!message.includes(threadId) || !/\bis archived\b/i.test(message)) throw error;
    const archived = new CodexArchivedThreadError(threadId, error);
    // Never retry an uncertain restore: a timeout may have changed provider state.
    const restored = await rpc
      .request<{ thread?: { id?: string } }>("thread/unarchive", { threadId }, timeoutMs)
      .catch((cause: unknown) => {
        throw new CodexArchivedThreadError(threadId, cause);
      });
    if (restored.thread?.id !== threadId) throw archived;
    result = await resume();
  }
  if (result.thread?.id !== threadId) {
    throw new ProviderSessionChangedError(
      t("Codex opened a different session, so the message was not sent."),
      `Codex returned a different or missing thread identity for ${threadId}`,
    );
  }
  return result;
}
