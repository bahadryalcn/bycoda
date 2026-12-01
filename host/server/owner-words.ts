import type { WorkDraft } from "../../src/shared/model/host-contracts/work-draft";
import type { HostDomainContext } from "../domains/context";
import { messageSkillText } from "../sessions/message-context";
import { recordDeviceWords, recordOwnerWords } from "../sessions/saved-words";
import type { HostStore } from "../store";
import { workKind, workRecordId } from "../work/compose";
import { memberAskTaskId } from "../crews/crew-member-ask";

type Store = Pick<HostStore, "db" | "deviceAuthorityByHash">;
type Call = (raw: unknown, context: HostDomainContext, options?: { legacy?: boolean }) => unknown;

const fields = (raw: unknown, name?: string): Record<string, unknown> => {
  const value = name ? (raw as Record<string, unknown> | null)?.[name] : raw;
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
};

/**
 * Wraps the owner's save methods, so the text a paired device saves counts as the owner's. It is
 * recorded before the save, because the save can start the run. Text the record already has stays
 * as it was: saving another setting of an agent's task does not make its text the owner's.
 */
export function withOwnerWords<Save extends Call>(
  store: Store,
  save: Save,
  read: (raw: unknown) => Promise<{
    kind: "task" | "goal" | "automation" | "feedback";
    id: unknown;
    texts: readonly unknown[];
    before?: readonly unknown[];
  }>,
): Save {
  return (async (raw: unknown, context: HostDomainContext, options?: { legacy?: boolean }) => {
    const { kind, id, texts, before = [] } = await read(raw);
    const kept = before.flatMap((text) => (typeof text === "string" ? [text.trim()] : []));
    await recordDeviceWords(
      store,
      context,
      kind,
      id,
      texts.filter((text) => typeof text === "string" && !kept.includes(text.trim())),
    );
    return save(raw, context, options);
  }) as Save;
}

const recipeTexts = (recipe: unknown): unknown[] => {
  const { steps } = fields(recipe);
  return Array.isArray(steps) ? steps.map((step) => fields(step).request) : [];
};

/** What each owner method saves, and what its record already has. */
export const ownerSaves = {
  task: (find: (id: string) => Promise<{ prompt: string } | undefined>) => async (raw: unknown) => {
    const { id, prompt } = fields(raw, "task");
    const before = typeof id === "string" ? await find(id) : undefined;
    return { kind: "task" as const, id, texts: [prompt], before: before ? [before.prompt] : [] };
  },
  epic: (find: (id: string) => Promise<{ prompt: string } | undefined>) => async (raw: unknown) => {
    const { id, prompt } = fields(raw, "epic");
    const before = typeof id === "string" ? await find(id) : undefined;
    return { kind: "goal" as const, id, texts: [prompt], before: before ? [before.prompt] : [] };
  },
  feedback: async (raw: unknown) => {
    const { epicId, feedback } = fields(raw);
    return { kind: "feedback" as const, id: epicId, texts: [feedback] };
  },
  automation:
    (find: (id: string) => Promise<{ prompt: string; recipe?: unknown } | undefined>) =>
    async (raw: unknown) => {
      const { id, prompt, recipe } = fields(raw, "automation");
      const before = typeof id === "string" ? await find(id) : undefined;
      return {
        kind: "automation" as const,
        id,
        texts: [prompt, ...recipeTexts(recipe)],
        before: before ? [before.prompt, ...recipeTexts(before.recipe)] : [],
      };
    },
  work: async (raw: unknown) => {
    const draft = fields(raw, "draft");
    const known = typeof fields(draft, "when").kind === "string";
    return {
      // Without a time it has no kind, and the save refuses it.
      kind: known ? workKind(draft as unknown as WorkDraft) : "task",
      id: known && typeof draft.requestId === "string" ? workRecordId(draft.requestId) : undefined,
      texts: [draft.request],
    };
  },
  /** A crew's run gets its own task. */
  crew: async (raw: unknown) => {
    const { requestId, prompt } = fields(raw);
    return {
      kind: "task" as const,
      id: typeof requestId === "string" ? `crew-${requestId}` : undefined,
      texts: [prompt],
    };
  },
  /** So does a member that is asked. */
  member: async (raw: unknown) => {
    const { projectId, requestId, prompt } = fields(raw);
    const known = typeof projectId === "string" && typeof requestId === "string";
    return {
      kind: "task" as const,
      id: known ? memberAskTaskId(projectId, requestId) : undefined,
      texts: [prompt],
    };
  },
};

/** The engine makes a task only from the owner's own `/task` message. Its quotes are not theirs. */
export async function recordMessageTask(store: Store, draft: WorkDraft): Promise<void> {
  if (workKind(draft) === "task")
    await recordOwnerWords(store.db, "task", workRecordId(draft.requestId), [
      messageSkillText(draft.request),
    ]);
}
