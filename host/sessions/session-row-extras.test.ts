import { expect, it } from "vitest";
import type { HostSessionSummary } from "../../src/features/connections/model/protocol";
import { SessionRowExtrasResultSchema } from "../../src/shared/model/host-contracts/session-row-extras";
import { childInputs, sessionRowExtras, waitingDelegatedRows } from "./session-row-extras";

const row = (id: string, parentSessionId?: string, change: Partial<HostSessionSummary> = {}) =>
  ({
    id,
    updatedAt: 1,
    status: "running",
    ...(parentSessionId ? { delegationParent: { parentSessionId } } : {}),
    ...change,
  }) as HostSessionSummary;

it("tells every ancestor which delegated session has waited longest", () => {
  const rows = [
    row("root"),
    row("late", "root", { needsInput: true, inputKind: "question", updatedAt: 9 }),
    row("middle", "root"),
    row("deep", "middle", { needsInput: true, inputKind: "approval", updatedAt: 3 }),
    row("busy", "root"),
  ];
  expect(Object.fromEntries(childInputs(rows))).toEqual({
    root: { sessionId: "deep", kind: "approval", count: 2 },
    middle: { sessionId: "deep", kind: "approval", count: 1 },
  });
});

it("ignores a waiting top-level session, archived children and a parent loop", () => {
  const rows = [
    row("alone", undefined, { needsInput: true }),
    row("gone", "alone", { needsInput: true, archived: true }),
    row("a", "b", { needsInput: true, inputKind: "approval" }),
    row("b", "a"),
  ];
  expect(waitingDelegatedRows(rows).map((item) => item.id)).toEqual(["a"]);
  expect([...childInputs(rows).keys()]).toEqual(["b"]);
});

it("joins crew, settle and child facts in a stable order the contract accepts", () => {
  const input = {
    projects: [[row("z"), row("c", "z", { needsInput: true, inputKind: "approval" as const })]],
    crew: new Map([["a", { runId: "run", role: "member" as const }]]),
    settledAt: new Map([
      ["z", 5],
      ["a", 7],
    ]),
  };
  const extras = sessionRowExtras(input);
  expect(Object.keys(extras)).toEqual(["a", "z"]);
  expect(extras).toEqual({
    a: { crewManaged: { runId: "run", role: "member" }, settledAt: 7 },
    z: { childInput: { sessionId: "c", kind: "approval", count: 1 }, settledAt: 5 },
  });
  expect(SessionRowExtrasResultSchema.parse({ etag: "e", extras }).extras).toEqual(extras);
});
