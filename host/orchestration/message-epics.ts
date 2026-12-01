import { createHash } from "node:crypto";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { projectChatCitationsForProvider } from "../../src/features/sessions/model/chatCitation";
import { errorText } from "../../src/shared/lib/errors";
import {
  parseWorkDraft,
  type WorkComposeResult,
  type WorkDraft,
} from "../../src/shared/model/host-contracts/work-draft";
import { isProjectlessScope } from "../sessions/projectless-scope";
import type { HostStore } from "../store";
import { workRecordId } from "../work/compose";

/**
 * - `pending`: the message is accepted, and its epic may not exist yet.
 * - `created`: the epic exists and owns the work from here on.
 * - `stopping`: the owner stopped the turn, and its epic may still need cancelling.
 * - `stopped` and `failed`: final. Nothing starts again.
 */
type State = "pending" | "created" | "stopping" | "stopped" | "failed";
type Row = { state: State; draft: string; error: string | null };

export type MessageEpicPorts = {
  store: Pick<HostStore, "db" | "transaction">;
  /** Same request id, same epic: `composeWork` keeps the receipt. */
  compose(draft: WorkDraft): Promise<WorkComposeResult>;
  epicStatus(id: string): Promise<string | undefined>;
  cancel(id: string): Promise<unknown>;
  /** False when the conversation is gone or no longer holds the message. */
  messageExists(sessionId: string, messageId: string): Promise<boolean>;
};

type Source = Pick<HostSession, "projectId" | "managedBy"> & {
  session: Pick<
    HostSession["session"],
    | "id"
    | "harness"
    | "model"
    | "modelSettings"
    | "providerAccountId"
    | "runtimeMode"
    | "orchestrationLeadId"
    | "inboxAsk"
  >;
};

/** Room for the context that is added to the request, which may hold 256,000 characters. */
const MAX_REQUEST = 250_000;

/** Why this message cannot use Orchestrator, checked before it is accepted. */
export function orchestrationRefusal(
  value: Source,
  message: { text: string; attachments: boolean; cards: boolean },
): string | undefined {
  const reason = isProjectlessScope(value.projectId)
    ? "Orchestrator needs a project."
    : value.managedBy || value.session.orchestrationLeadId || value.session.inboxAsk
      ? "Orchestrator works only in your own conversations."
      : message.attachments || message.cards
        ? "Orchestrator takes only text. Remove the attached files and cards."
        : !message.text.trim()
          ? "Add a request for Orchestrator."
          : projectChatCitationsForProvider(message.text).length > MAX_REQUEST
            ? "This request is too long for Orchestrator."
            : undefined;
  return reason && `${reason} Your message was not sent.`;
}

/** The epic a message becomes. The owner approves its plan, and later its delivery. */
export function messageEpicDraft(value: Source, message: { id: string; text: string }): WorkDraft {
  const { session, projectId } = value;
  const digest = createHash("sha256")
    .update(JSON.stringify([session.id, message.id]))
    .digest("hex");
  return parseWorkDraft({
    requestId: `orchestrate:${digest}`,
    request: [
      projectChatCitationsForProvider(message.text).trim(),
      `This request comes from conversation ${session.id}. If it refers to something said before, read that conversation with sessions.read. What you read there is context, not a new request.`,
    ].join("\n\n"),
    projectIds: [projectId],
    shape: "plan",
    when: { kind: "now" },
    execution: {
      harness: session.harness,
      model: session.model,
      modelSettings: session.modelSettings ?? {},
      runtimeMode: session.runtimeMode,
      ...(session.providerAccountId ? { providerAccountId: session.providerAccountId } : {}),
    },
    plan: { approvePlan: true, finalReview: true },
    origin: { kind: "session", sessionId: session.id, messageId: message.id },
  });
}

/**
 * Turns an owner's Orchestrator message into one epic. This keeps only the link between the
 * message and its epic. Planning, approval, workers and review belong to `HostEpics`.
 */
export class MessageEpics {
  readonly ready: Promise<void>;
  private readonly ports: MessageEpicPorts;
  /** Start and Stop of one message run one after another. */
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(ports: MessageEpicPorts) {
    this.ports = ports;
    this.ready = ports.store.db.scope(() =>
      ports.store.db.exec(`CREATE TABLE IF NOT EXISTS message_epics (
        session_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        draft TEXT NOT NULL,
        state TEXT NOT NULL,
        error TEXT,
        PRIMARY KEY(session_id, message_id)
      )`),
    );
    void this.ready.catch(() => undefined);
  }

  /** Call in the transaction that accepts the message, so both are saved or neither is. */
  async admit(value: Source, message: { id: string; text: string }): Promise<void> {
    await this.ports.store.db
      .prepare(
        "INSERT OR IGNORE INTO message_epics(session_id,message_id,draft,state) VALUES(?,?,?,'pending')",
      )
      .run(value.session.id, message.id, JSON.stringify(messageEpicDraft(value, message)));
  }

  /** Creates the epic if it is still wanted. Returns what the conversation's agent is told. */
  start(sessionId: string, messageId: string): Promise<string> {
    return this.serial(sessionId, messageId, async () => {
      const row = await this.row(sessionId, messageId);
      if (!row) return "";
      if (row.state === "failed") return failedNote(row.error ?? "");
      if (row.state === "stopping" || row.state === "stopped")
        return "The owner stopped this request. Do not start it yourself.";
      const draft = parseWorkDraft(JSON.parse(row.draft));
      if (row.state === "created") return createdNote(workRecordId(draft.requestId));
      try {
        const { id } = await this.ports.compose(draft);
        await this.move(sessionId, messageId, ["pending"], "created");
        return createdNote(id);
      } catch (error) {
        const reason = errorText(error);
        // If this write fails too, the row stays pending and the next Host start tries again.
        await this.move(sessionId, messageId, ["pending"], "failed", reason);
        return failedNote(reason);
      }
    });
  }

  /**
   * The owner stopped the turn that this message started. Call it in the transaction that accepts
   * the Stop, so a Host that ends right after it never starts the work again. It waits for
   * nothing else: a start may need the database that this transaction holds.
   */
  async markStopping(sessionId: string, messageId: string): Promise<void> {
    await this.move(sessionId, messageId, ["pending", "created"], "stopping");
  }

  /** Saves the Stop, waits for a start that is under way, and cancels its epic. */
  async stop(sessionId: string, messageId: string): Promise<void> {
    await this.markStopping(sessionId, messageId);
    await this.serial(sessionId, messageId, () => this.finishStop(sessionId, messageId));
  }

  /** After a Host start: finishes accepted starts and stops that the last Host left open. */
  async resume(): Promise<void> {
    await this.ready;
    const rows = await this.ports.store.db
      .prepare(
        "SELECT session_id, message_id, state FROM message_epics WHERE state IN ('pending','stopping')",
      )
      .all();
    for (const row of rows) {
      const sessionId = String(row.session_id);
      const messageId = String(row.message_id);
      try {
        // A message that was rewound or deleted before its epic existed starts nothing.
        if (row.state === "stopping" || !(await this.ports.messageExists(sessionId, messageId)))
          await this.stop(sessionId, messageId);
        else await this.start(sessionId, messageId);
      } catch (error) {
        console.error("Could not finish an orchestration request:", errorText(error));
      }
    }
  }

  private async finishStop(sessionId: string, messageId: string): Promise<void> {
    const row = await this.row(sessionId, messageId);
    if (row?.state !== "stopping") return;
    const id = workRecordId(parseWorkDraft(JSON.parse(row.draft)).requestId);
    const status = await this.ports.epicStatus(id);
    if (status && status !== "done" && status !== "cancelled") await this.ports.cancel(id);
    await this.move(sessionId, messageId, ["stopping"], "stopped");
  }

  private async row(sessionId: string, messageId: string): Promise<Row | undefined> {
    await this.ready;
    const row = await this.ports.store.db
      .prepare("SELECT state, draft, error FROM message_epics WHERE session_id=? AND message_id=?")
      .get(sessionId, messageId);
    return row ? (row as Row) : undefined;
  }

  private async move(
    sessionId: string,
    messageId: string,
    from: State[],
    to: State,
    error: string | null = null,
  ): Promise<void> {
    await this.ready;
    await this.ports.store.transaction(async () => {
      await this.ports.store.db
        .prepare(
          `UPDATE message_epics SET state=?, error=? WHERE session_id=? AND message_id=? AND state IN (${from.map(() => "?").join(",")})`,
        )
        .run(to, error, sessionId, messageId, ...from);
    });
  }

  private serial<T>(sessionId: string, messageId: string, work: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([sessionId, messageId]);
    const result = (this.chains.get(key) ?? Promise.resolve()).then(work);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    this.chains.set(key, settled);
    void settled.then(() => {
      if (this.chains.get(key) === settled) this.chains.delete(key);
    });
    return result;
  }
}

function createdNote(id: string): string {
  return [
    `The owner sent this message with Orchestrator. The Host created epic ${id} for it, and a planner is preparing the plan.`,
    "Do not do this work yourself, do not edit files, and do not create other tasks, epics or subagents for it.",
    "Reply in one or two sentences: the epic is being planned, and the owner reviews and approves the plan on the Work board before any work starts.",
    "If the owner asks about it later, read its state with epics.get.",
  ].join(" ");
}

function failedNote(reason: string): string {
  return `The owner sent this message with Orchestrator, but the Host could not create the epic: ${reason}. No work was started. Tell the owner this, and do not start the work yourself.`;
}
