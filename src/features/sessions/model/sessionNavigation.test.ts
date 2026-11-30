import { describe, expect, it } from "vitest";
import { adjacentSession, sessionOwnerKey } from "./sessionNavigation";
import { settledStateOf } from "./settledOwner";

const PC = "G:\\Projects\\shop";
const MAC = "remote://mac-env/Users/me/shop";
const items = [
  { id: "a", cwd: PC },
  { id: "same", cwd: PC },
  { id: "same", cwd: MAC },
  { id: "z", cwd: MAC },
];

describe("stepping through a list of two computers", () => {
  it("steps down and up across the owner boundary", () => {
    expect(adjacentSession(items, { id: "same", cwd: PC }, 1)).toEqual({ id: "same", cwd: MAC });
    expect(adjacentSession(items, { id: "same", cwd: MAC }, -1)).toEqual({ id: "same", cwd: PC });
    expect(adjacentSession(items, { id: "a", cwd: PC }, 1)).toEqual({ id: "same", cwd: PC });
    expect(adjacentSession(items, { id: "same", cwd: MAC }, 1)).toEqual({ id: "z", cwd: MAC });
  });

  it("wraps at both ends", () => {
    expect(adjacentSession(items, { id: "z", cwd: MAC }, 1)).toEqual({ id: "a", cwd: PC });
    expect(adjacentSession(items, { id: "a", cwd: PC }, -1)).toEqual({ id: "z", cwd: MAC });
  });

  it("steps from a session that is not in the list to its first or last row", () => {
    expect(adjacentSession(items, { id: "gone", cwd: PC }, 1)).toEqual(items[0]);
    expect(adjacentSession(items, { id: "gone", cwd: PC }, -1)).toEqual(items[3]);
  });

  it("names a session by owner and id", () => {
    expect(sessionOwnerKey({ id: "same", cwd: PC })).not.toBe(
      sessionOwnerKey({ id: "same", cwd: MAC }),
    );
  });
});

describe("a session's settled state from its owner", () => {
  const view = (sessionId: string, state: "settled" | "active") =>
    ({ sessionId, state, settledAt: 1, participants: [] }) as never;
  // Activity before the mark: a session worked on after it was settled is active again.
  const lastActivityAt = 0;

  it("is unknown while the owner's Host is expected and has not answered", () => {
    expect(settledStateOf({ views: undefined, expected: true }, "x", lastActivityAt)).toBe(
      "unknown",
    );
  });

  it("reads the owner's marks once they are known", () => {
    const views = new Map([["done", view("done", "settled")]]);
    expect(settledStateOf({ views, expected: true }, "done", lastActivityAt)).toBe("settled");
    expect(settledStateOf({ views, expected: true }, "other", lastActivityAt)).toBe("active");
  });

  it("is active when no Host is expected to settle sessions", () => {
    expect(settledStateOf({ views: undefined, expected: false }, "x", lastActivityAt)).toBe(
      "active",
    );
  });
});
