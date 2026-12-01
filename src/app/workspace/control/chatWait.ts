import {
  loadRemoteHistoryPage,
  loadRemoteSession,
} from "../../../features/connections/model/connections";
import type { HostSession } from "../../../features/connections/model/protocol";
import type { Block, Session } from "../../../features/sessions/model/session";
import {
  readStartedChatState,
  startedChatClient,
  withProjectFolder,
  type StartedChat,
} from "./startedChat";

const isTurn = (block: Block) => block.role === "user" && !block.internal && !block.draft;

/**
 * Reads a chat without a pane for a caller that waits. Every read asks only for the chat's state.
 * Its newest messages are read in pages, back to the turn that the caller waits for, and only when
 * a run starts or ends, when an idle chat changes, or for the last answer. Without `turnId`, that
 * is the newest turn.
 */
export function createChatWait(chat: StartedChat, turnId?: string) {
  let state: HostSession | undefined;
  let blocks: Block[] = [];
  let readRun: string | undefined;
  let readRevision: number | undefined;
  /** The Host took the turn, but it is no longer in the conversation. */
  let gone = false;

  const runOf = (host: HostSession) => `${host.status}:${host.runId ?? ""}`;

  /** False when the chat changed between two pages; the next read starts again. */
  const readBlocks = async (): Promise<boolean> => {
    const executionClient = startedChatClient(chat);
    // Without a record, no page has the turn, so older pages are not searched for it.
    const wanted =
      turnId && !gone && (await executionClient.commandStatus(turnId)) ? turnId : undefined;
    let page = await loadRemoteSession(chat.machineId, chat.sessionId, undefined, {
      pages: true,
      deferPreviews: true,
      executionClient,
    });
    const found = () =>
      page.session.blocks.some((block) => isTurn(block) && (!wanted || block.id === wanted));
    while (!found() && page.history?.before !== undefined) {
      let older: HostSession | undefined;
      try {
        older = await loadRemoteHistoryPage(
          chat.machineId,
          chat.sessionId,
          page,
          () => true,
          executionClient,
        );
      } catch (error) {
        if (!String(error).includes("Transcript changed")) throw error;
      }
      if (!older) return false;
      page = older;
    }
    if (wanted && !found()) gone = true;
    state = withProjectFolder(chat, page);
    blocks = page.session.blocks;
    readRun = runOf(page);
    readRevision = page.revision;
    return true;
  };

  /** The chat as the Host has it now. `last` also reads what a running turn wrote so far. */
  return async (last: boolean): Promise<Session> => {
    state = (await readStartedChatState(chat, state?.revision)) ?? state;
    if (!state) throw new Error("The computer that runs this chat does not have it.");
    const changed = state.revision !== readRevision;
    if (
      (runOf(state) !== readRun || (changed && (last || state.status !== "running"))) &&
      !(await readBlocks())
    )
      // The messages are older than the state, so they must not end the wait.
      return { ...state.session, blocks, busy: true };
    return { ...state.session, blocks, busy: state.status === "running" };
  };
}
