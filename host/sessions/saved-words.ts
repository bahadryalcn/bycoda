import type { HostEpic } from "../../src/features/tasks/model/hostEpics";
import type { HostTask } from "../../src/features/tasks/model/hostTasks";
import { readTaskInstructions } from "../../src/features/tasks/model/taskInstructions";
import type { HostDomainContext } from "../domains/context";
import type { HostStore } from "../store";

/** What the owner's text was saved for. `feedback` is their feedback on an epic's plan. */
export type SavedWordsKind = "task" | "goal" | "automation" | "feedback";
type Db = Pick<HostStore["db"], "prepare" | "scope">;

/** An edit and the run it must not change can overlap, so some earlier texts are kept too. */
const KEPT = 8;
const key = (kind: SavedWordsKind, id: string) => `owner-words:${kind}:${id}`;

async function ownerWords(db: Db, kind: SavedWordsKind, id: string): Promise<string[]> {
  const row = await db.prepare("SELECT value FROM metadata WHERE key=?").get(key(kind, id));
  return row ? (JSON.parse(String(row.value)) as string[]) : [];
}

/**
 * Records text that the owner saved. Only a path that knows its caller is the owner may call it:
 * a task, epic or automation looks the same when an agent made or changed it.
 */
// shortcut: rows stay after their record is deleted; prune them when this table gets large.
export async function recordOwnerWords(
  db: Db,
  kind: SavedWordsKind,
  id: string,
  texts: readonly unknown[],
): Promise<void> {
  const words = texts.flatMap((text) =>
    typeof text === "string" && text.trim() ? [text.trim()] : [],
  );
  if (!id || !words.length) return;
  await db.scope(async () => {
    const kept = (await ownerWords(db, kind, id)).filter((text) => !words.includes(text));
    const limit = Math.max(KEPT, words.length);
    await db
      .prepare(
        "INSERT INTO metadata(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(key(kind, id), JSON.stringify([...kept, ...words].slice(-limit)));
  });
}

/** Records what a paired device saves. Any other caller of an owner's method may be an agent. */
export async function recordDeviceWords(
  store: Pick<HostStore, "db" | "deviceAuthorityByHash">,
  context: HostDomainContext,
  kind: SavedWordsKind,
  id: unknown,
  texts: readonly unknown[],
): Promise<void> {
  if (
    typeof id === "string" &&
    context.principalId &&
    (await context.authorized()) &&
    (await store.deviceAuthorityByHash(context.principalId))
  )
    await recordOwnerWords(store.db, kind, id, texts);
}

/** The Host adds context only after the saved text, and only with a blank line before it. */
const saved = (prompt: string, words: readonly string[]): string | undefined =>
  words
    .filter((text) => prompt.trim() === text || prompt.trimStart().startsWith(`${text}\n\n`))
    .sort((left, right) => right.length - left.length)[0];

/** Only the owner's own form sets these origins. Agents' tools set another one or none. */
const ownForm = ({ origin }: Pick<HostTask, "origin">): boolean =>
  origin?.kind === "board" || origin?.kind === "mobile";

/** The parts of a task's prompt that the owner saved and its run may act on. */
export async function taskWords(
  db: Db,
  task: Pick<HostTask, "id" | "prompt" | "automationId" | "origin" | "request">,
): Promise<string[]> {
  const words = saved(task.prompt, [
    ...(await ownerWords(db, "task", task.id)),
    ...(task.automationId ? await ownerWords(db, "automation", task.automationId) : []),
    // `request` stays the form's text when an agent changes the prompt, so it then does not match.
    ...(ownForm(task) && task.request?.trim() ? [task.request.trim()] : []),
  ]);
  if (words === undefined) return [];
  const brief = readTaskInstructions(words);
  return brief
    ? [
        brief.objective,
        ...brief.deliverables,
        ...brief.acceptance,
        ...brief.constraints,
        ...brief.verification,
      ]
    : [words];
}

/** The parts of a new planner's prompt that the owner saved. */
export async function epicWords(
  db: Db,
  epic: Pick<HostEpic, "id" | "prompt" | "feedback" | "automationId" | "origin">,
): Promise<string[]> {
  const words = saved(epic.prompt, [
    ...(await ownerWords(db, "goal", epic.id)),
    ...(epic.automationId ? await ownerWords(db, "automation", epic.automationId) : []),
    // Nothing changes an epic's prompt after it is made.
    ...(ownForm(epic) && epic.prompt.trim() ? [epic.prompt.trim()] : []),
  ]);
  const feedback = epic.feedback?.trim();
  return [
    ...(words === undefined ? [] : [words]),
    ...(feedback && (await ownerWords(db, "feedback", epic.id)).includes(feedback)
      ? [feedback]
      : []),
  ];
}

/** What of `words` really is in `prompt`. A task's contract has it as JSON. */
export function wordsInPrompt(prompt: string, words: readonly string[] = []): string {
  return words
    .filter(
      (text) =>
        text.trim() &&
        (prompt.includes(text) || prompt.includes(JSON.stringify(text).slice(1, -1))),
    )
    .join("\n\n");
}
