import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StoreDatabase } from "../store-db";
import { taskWords } from "../sessions/saved-words";
import { workRecordId } from "../work/compose";
import { memberAskTaskId } from "../crews/crew-member-ask";
import { crewTaskPrompt } from "../crews/crew-task-prompt";
import { ownerSaves, recordMessageTask, withOwnerWords } from "./owner-words";

let db: StoreDatabase;
beforeEach(async () => {
  db = new StoreDatabase(":memory:");
  await db.exec("CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL)");
});
afterEach(async () => {
  await db.close();
});

const store = () => ({
  db,
  deviceAuthorityByHash: async (id: string) => (id === "phone" ? ({} as never) : undefined),
});
const from = (principalId: string) => ({ authorized: async () => true, principalId });
const words = (id: string, prompt: string) => taskWords(db, { id, prompt });

it("records the owner's text before the save that may start its run", async () => {
  const save = vi.fn(async (_raw: unknown, _context: unknown) => words("t", "Use /lint"));
  const wrapped = withOwnerWords(
    store(),
    save,
    ownerSaves.task(async () => undefined),
  );
  const raw = { task: { id: "t", prompt: "Use /lint" } };
  expect(await wrapped(raw, from("agent"))).toEqual([]);
  expect(await wrapped(raw, from("phone"))).toEqual(["Use /lint"]);
});

it("does not make an agent's text the owner's when another setting is saved", async () => {
  const wrapped = withOwnerWords(
    store(),
    async (_raw: unknown, _context: unknown) => undefined,
    ownerSaves.task(async () => ({ prompt: "Use /deploy" })),
  );
  await wrapped({ task: { id: "t", prompt: "Use /deploy" } }, from("phone"));
  expect(await words("t", "Use /deploy")).toEqual([]);
  await wrapped({ task: { id: "t", prompt: "Use /lint" } }, from("phone"));
  expect(await words("t", "Use /lint")).toEqual(["Use /lint"]);
});

it("records an automation's new steps, a composed task and a crew's request", async () => {
  const save = async (_raw: unknown, _context: unknown) => undefined;
  await withOwnerWords(
    store(),
    save,
    ownerSaves.automation(async () => ({ prompt: "Old", recipe: { steps: [] } })),
  )(
    { automation: { id: "a", prompt: "Old", recipe: { steps: [{ request: "Use /lint" }] } } },
    from("phone"),
  );
  const step = { id: "x", prompt: "Use /lint", automationId: "a" };
  expect(await taskWords(db, step)).toEqual(["Use /lint"]);
  expect(await taskWords(db, { ...step, prompt: "Old" })).toEqual([]);
  const draft = { requestId: "r", request: "Use /lint", shape: "task", when: { kind: "now" } };
  await withOwnerWords(store(), save, ownerSaves.work)({ draft }, from("phone"));
  expect(await words(workRecordId("r"), "Use /lint")).toEqual(["Use /lint"]);
  await withOwnerWords(
    store(),
    save,
    ownerSaves.crew,
  )({ requestId: "run", prompt: "Use /lint" }, from("phone"));
  expect(await words("crew-run", "Use /lint")).toEqual(["Use /lint"]);
});

it("refuses input without an object like the save itself does", async () => {
  const save = vi.fn(async (_raw: unknown, _context: unknown) => {
    throw new Error("Invalid");
  });
  for (const raw of [null, {}, { task: "x" }, { draft: null }])
    for (const read of [ownerSaves.task(async () => undefined), ownerSaves.work])
      await expect(withOwnerWords(store(), save, read)(raw, from("phone"))).rejects.toThrow(
        "Invalid",
      );
});

it("takes the owner's part of a /task message", async () => {
  const draft = { requestId: "m", request: "Use /lint", shape: "task", when: { kind: "later" } };
  await recordMessageTask(store(), draft as never);
  expect(await words(workRecordId("m"), "Use /lint")).toEqual(["Use /lint"]);
});

it("records what a paired device asks a member, and nothing from another principal", async () => {
  const ask = withOwnerWords(
    store(),
    async (_raw: unknown, _context: unknown) => undefined,
    ownerSaves.member,
  );
  const raw = { projectId: "shop", requestId: "r", prompt: "Use /lint" };
  const id = memberAskTaskId("shop", "r");
  const prompt = crewTaskPrompt({
    request: "Use /lint",
    instructions: "Use /deploy",
    tools: "",
    scope: "",
  });
  await ask(raw, from("agent"));
  expect(await words(id, prompt)).toEqual([]);
  await ask(raw, from("phone"));
  expect(await words(id, prompt)).toEqual(["Use /lint"]);
});
