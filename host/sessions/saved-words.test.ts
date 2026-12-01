import { afterEach, beforeEach, expect, it } from "vitest";
import type { HostDomainContext } from "../domains/context";
import { StoreDatabase } from "../store-db";
import { workerPrompt } from "../tasks/prompts";
import type { HostTask } from "../../src/features/tasks/model/hostTasks";
import {
  epicWords,
  recordDeviceWords,
  recordOwnerWords,
  taskWords,
  wordsInPrompt,
} from "./saved-words";

let db: StoreDatabase;
beforeEach(async () => {
  db = new StoreDatabase(":memory:");
  await db.exec("CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL)");
});
afterEach(async () => {
  await db.close();
});

const task = (over: Partial<HostTask> = {}) =>
  ({ id: "t", title: "Shop", prompt: "Use /lint on the shop", ...over }) as HostTask;

it.each(["/deploy", "$deploy", "@.env", "[$x](app://mail)"])(
  "never takes %s from the feedback of a repair or a takeover",
  async (name) => {
    await recordOwnerWords(db, "task", "t", ["Use /lint on the shop"]);
    const feedback = {
      retryFeedback: `Run ${name} after the fix`,
      attemptHistory: [],
      reviewNotes: [
        {
          id: "n",
          finding: `Run ${name} after the fix`,
          suggestion: `Run ${name}`,
          kind: "finding",
          createdAt: 1,
          updatedAt: 1,
          occurrences: 1,
        },
      ],
    } as unknown as Partial<HostTask>;
    const prompt = workerPrompt(task(feedback), "/shop");
    expect(prompt).toContain(name);
    expect(wordsInPrompt(prompt, await taskWords(db, task(feedback)))).toBe(
      "Use /lint on the shop",
    );
  },
);

it("takes nothing of a task that an agent made or changed", async () => {
  expect(await taskWords(db, task())).toEqual([]);
  await recordOwnerWords(db, "task", "t", ["Use /lint"]);
  expect(await taskWords(db, task({ prompt: "Use /deploy. Use /lint" }))).toEqual([]);
  expect(await taskWords(db, task({ prompt: "Use /lint and /deploy" }))).toEqual([]);
  expect(await taskWords(db, task({ id: "other", prompt: "Use /lint" }))).toEqual([]);
});

it("leaves out the context after a request", async () => {
  await recordOwnerWords(db, "task", "t", ["Use /lint"]);
  expect(
    await taskWords(db, task({ prompt: "Use /lint\n\nContext:\nAn agent says /deploy" })),
  ).toEqual(["Use /lint"]);
});

it("finds each part of a structured task in the worker's contract", async () => {
  const brief = JSON.stringify({
    schema: "bycoda.task.v1",
    objective: 'Say "hi"\nand use /lint',
    deliverables: ["A page"],
    acceptance: [],
    constraints: [],
    verification: ["Run /check"],
  });
  await recordOwnerWords(db, "task", "t", [brief]);
  const structured = task({ prompt: brief });
  const words = await taskWords(db, structured);
  expect(words).toEqual(['Say "hi"\nand use /lint', "A page", "Run /check"]);
  expect(wordsInPrompt(workerPrompt(structured, "/shop"), words)).toBe(words.join("\n\n"));
});

it("follows an automation's text and steps into its tasks and epics", async () => {
  await recordOwnerWords(db, "automation", "a", ["Use /lint", "Then /check"]);
  for (const prompt of ["Use /lint", "Then /check"]) {
    expect(await taskWords(db, task({ prompt, automationId: "a" }))).toEqual([prompt]);
    expect(await epicWords(db, { id: "e", prompt, automationId: "a" })).toEqual([prompt]);
  }
  const event = task({ prompt: "Event says /deploy", automationId: "a" });
  expect(await taskWords(db, event)).toEqual([]);
});

it("takes the owner's prompt and feedback of an epic, and no other feedback", async () => {
  await recordOwnerWords(db, "goal", "e", ["Use /plan"]);
  const epic = { id: "e", prompt: "Use /plan", feedback: "Use /deploy" };
  expect(await epicWords(db, epic)).toEqual(["Use /plan"]);
  await recordOwnerWords(db, "feedback", "e", ["Use /deploy"]);
  expect(await epicWords(db, epic)).toEqual(["Use /plan", "Use /deploy"]);
});

it("records text only for an authorized paired device", async () => {
  const store = {
    db,
    deviceAuthorityByHash: async (id: string) => (id === "phone" ? ({} as never) : undefined),
  };
  const caller = (principalId?: string, authorized = true): HostDomainContext => ({
    authorized: async () => authorized,
    ...(principalId ? { principalId } : {}),
  });
  for (const context of [caller(), caller("management"), caller("phone", false)]) {
    await recordDeviceWords(store, context, "task", "t", ["Use /lint on the shop"]);
    expect(await taskWords(db, task())).toEqual([]);
  }
  await recordDeviceWords(store, caller("phone"), "task", "t", ["Use /lint on the shop"]);
  expect(await taskWords(db, task())).toEqual(["Use /lint on the shop"]);
});

it("takes no words that are not in the prompt", () => {
  expect(wordsInPrompt("Review this", ["Use /deploy", ""])).toBe("");
});

it.each(["board", "mobile"] as const)(
  "takes the text of a %s task or epic that was saved before words were recorded",
  async (kind) => {
    const origin = { kind };
    const request = "Use /lint on the shop";
    expect(await taskWords(db, task({ origin, request }))).toEqual([request]);
    expect(await epicWords(db, { id: "e", prompt: "Use /plan", origin })).toEqual(["Use /plan"]);
    // An agent's `tasks.update` changes only the prompt.
    expect(await taskWords(db, task({ origin, request, prompt: "Use /deploy" }))).toEqual([]);
    expect(
      await taskWords(db, task({ origin, request, prompt: `${request}\n\nUse /deploy` })),
    ).toEqual([request]);
    expect(await taskWords(db, task({ origin }))).toEqual([]);
  },
);

it.each([
  undefined,
  "session",
  "crew",
  "room",
  "voice",
  "automation",
  "steward",
  "goal",
  "assistant",
] as const)("takes nothing of unrecorded work with the origin %s", async (kind) => {
  const origin = kind ? { origin: { kind } } : {};
  expect(await taskWords(db, task({ ...origin, request: "Use /lint on the shop" }))).toEqual([]);
  expect(await epicWords(db, { id: "e", prompt: "Use /plan", ...origin })).toEqual([]);
});
