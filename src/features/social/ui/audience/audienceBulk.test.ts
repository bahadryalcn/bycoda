import { describe, expect, it, vi } from "vitest";
import {
  addTag,
  addToList,
  addToSequence,
  removeFromList,
  runPerPerson,
  suppressPeople,
} from "./audienceBulk";
import { asClient, clientMock } from "./audienceTestKit";

describe("addToList and removeFromList", () => {
  it("send the whole selection in one call and return how many the Host changed", async () => {
    const client = clientMock({
      lists: {
        ...clientMock().lists,
        addMembers: vi.fn(async () => ({ added: 2, skipped: 1 })),
        removeMembers: vi.fn(async () => ({ removed: 1 })),
      },
    });
    expect(await addToList(asClient(client), "l1", ["p1", "p2", "p3"])).toEqual({
      added: 2,
      skipped: 1,
    });
    expect(client.lists.addMembers).toHaveBeenCalledWith({
      listId: "l1",
      personIds: ["p1", "p2", "p3"],
    });
    expect(await removeFromList(asClient(client), "l1", ["p1"])).toBe(1);
    expect(client.lists.removeMembers).toHaveBeenCalledWith({ listId: "l1", personIds: ["p1"] });
  });

  it("let a Host refusal reach the caller", async () => {
    const client = clientMock({
      lists: {
        ...clientMock().lists,
        addMembers: vi.fn(async () => {
          throw new Error("List is read only.");
        }),
      },
    });
    await expect(addToList(asClient(client), "l1", ["p1"])).rejects.toThrow("List is read only.");
  });
});

describe("runPerPerson ordering", () => {
  it("runs one person after another, never in parallel", async () => {
    const order: string[] = [];
    let running = 0;
    let peak = 0;
    await runPerPerson(["p1", "p2", "p3"], async (personId) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 0));
      order.push(personId);
      running -= 1;
    });
    expect(order).toEqual(["p1", "p2", "p3"]);
    expect(peak).toBe(1);
  });

  it("uses a generic reason when a failure carries no message", async () => {
    const result = await runPerPerson(["p1"], async () => {
      throw "plain text";
    });
    expect(result).toEqual({
      done: 0,
      failed: [{ personId: "p1", reason: "Something went wrong. Try again." }],
    });
  });

  it("does nothing for an empty selection", async () => {
    const run = vi.fn();
    expect(await runPerPerson([], run)).toEqual({ done: 0, failed: [] });
    expect(run).not.toHaveBeenCalled();
  });
});

describe("addTag trimming and refusals", () => {
  it("trims the tag, leaves a person who already has it unchanged and asks once per person", async () => {
    const client = clientMock();
    const result = await addTag(asClient(client), [{ id: "p1" }, { id: "p1" }], "  vip ");
    expect(result.done).toBe(1);
    expect(client.people.update).toHaveBeenCalledTimes(1);
    expect(client.people.update).toHaveBeenCalledWith({ personId: "p1", patch: { tags: ["vip"] } });
  });

  it("reports a refused update and still updates the others", async () => {
    const client = clientMock({
      people: {
        ...clientMock().people,
        update: vi.fn(async (input: { personId: string }) => {
          if (input.personId === "p1") throw new Error("Locked.");
          return {};
        }),
      },
    });
    const result = await addTag(asClient(client), [{ id: "p1" }, { id: "p2" }], "lead");
    expect(result).toEqual({ done: 1, failed: [{ personId: "p1", reason: "Locked." }] });
  });
});

describe("suppressPeople refusals", () => {
  it("collects the people whose opt-out the Host refused", async () => {
    const client = clientMock({
      suppressions: {
        add: vi.fn(async (input: { personId?: string }) => {
          if (input.personId === "p2") throw new Error("Host refused.");
          return { id: "x" };
        }),
      },
    });
    const result = await suppressPeople(asClient(client), ["p1", "p2"]);
    expect(result).toEqual({ done: 1, failed: [{ personId: "p2", reason: "Host refused." }] });
  });
});

describe("runPerPerson", () => {
  it("keeps going after a failure and reports the failed person with the Host reason", async () => {
    const run = vi.fn(async (personId: string) => {
      if (personId === "p2") throw new Error("Rate limit reached.");
    });
    const result = await runPerPerson(["p1", "p2", "p3"], run);
    expect(run).toHaveBeenCalledTimes(3);
    expect(result).toEqual({
      done: 2,
      failed: [{ personId: "p2", reason: "Rate limit reached." }],
    });
  });
});

describe("addTag", () => {
  it("adds the tag to each person without dropping the tags they already have", async () => {
    // The Host holds "fresh" for p1, added after the table loaded.
    const stored: Record<string, string[]> = { p1: ["vip", "fresh"], p2: [] };
    const base = clientMock();
    const client = clientMock({
      people: {
        ...base.people,
        get: vi.fn(async (personId: string) => ({
          person: { id: personId, tags: stored[personId] },
        })),
      },
    });
    const result = await addTag(asClient(client), [{ id: "p1" }, { id: "p2" }], "lead");
    expect(result.done).toBe(2);
    expect(client.people.update).toHaveBeenCalledWith({
      personId: "p1",
      patch: { tags: ["vip", "fresh", "lead"] },
    });
    expect(client.people.update).toHaveBeenCalledWith({
      personId: "p2",
      patch: { tags: ["lead"] },
    });
  });
});

describe("addToSequence", () => {
  it("adds the people to the sequence's own list, since a sequence runs over its list", async () => {
    const client = clientMock();
    await addToSequence(asClient(client), { listId: "list-9" }, ["p1"]);
    expect(client.lists.addMembers).toHaveBeenCalledWith({ listId: "list-9", personIds: ["p1"] });
  });
});

describe("suppressPeople", () => {
  it("records a manual opt-out on every channel for each person", async () => {
    const client = clientMock();
    const result = await suppressPeople(asClient(client), ["p1"]);
    expect(result.done).toBe(1);
    expect(client.suppressions.add).toHaveBeenCalledWith({
      personId: "p1",
      channel: "all",
      reason: "manual",
    });
  });
});
