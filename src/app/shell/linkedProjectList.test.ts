import { describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import {
  firstSessionPerId,
  groupByOwner,
  holdBackUnknownSettled,
  navigationItemsOf,
  ownNavigationIds,
  ownedHere,
  sessionRowKey,
  ungroupedAcrossOwners,
  unionIds,
  unionSessions,
} from "./linkedProjectList";
import { planShelfBatches, runShelfBatches, shelfDeleteRequest } from "./settledShelfActions";
import type { SessionListRow } from "./sessionListWindow";

const PC = "G:\\Projects\\shop";
const MAC = "remote://mac-env/Users/me/shop";
const session = (id: string, cwd: string): SessionSummary =>
  ({ id, cwd, title: id, createdAt: 1, updatedAt: 1 }) as SessionSummary;

describe("one list across computers", () => {
  it("keeps the same id on two computers as two rows with two keys", () => {
    const rows = unionSessions(
      [session("same", PC)],
      [session("same", MAC), session("other", MAC)],
    );
    expect(rows.map((row) => [row.id, row.cwd])).toEqual([
      ["same", PC],
      ["same", MAC],
      ["other", MAC],
    ]);
    expect(new Set(rows.map(sessionRowKey)).size).toBe(3);
  });

  it("returns the own rows themselves when no copy adds any", () => {
    const own = [session("a", PC)];
    expect(unionSessions(own, [])).toBe(own);
  });

  it("tells own rows from another copy's by the owner, not the id", () => {
    expect(ownedHere(session("same", PC), [MAC])).toBe(true);
    expect(ownedHere(session("same", MAC), [MAC])).toBe(false);
    const items = navigationItemsOf([
      { kind: "session", session: session("same", PC) },
      { kind: "session", session: session("same", MAC) },
      { kind: "folder" },
    ] as unknown as SessionListRow[]);
    expect(items).toEqual([
      { id: "same", cwd: PC },
      { id: "same", cwd: MAC },
    ]);
    expect(ownNavigationIds(items, [MAC])).toEqual(["same"]);
  });

  it("gives a folder the first session of an id and leaves its namesake loose", () => {
    const rows = [session("same", PC), session("same", MAC), session("solo", MAC)];
    expect(firstSessionPerId(rows).map((row) => row.cwd)).toEqual([PC, MAC]);
    expect(
      ungroupedAcrossOwners(rows, new Set(["same"])).map((row) => `${row.id}@${row.cwd}`),
    ).toEqual([`same@${MAC}`, `solo@${MAC}`]);
    const unique = [session("a", PC), session("b", MAC)];
    expect(firstSessionPerId(unique)).toBe(unique);
  });

  it("groups sessions by owner in the order they first appear", () => {
    const groups = groupByOwner([session("1", MAC), session("2", PC), session("3", MAC)]);
    expect(groups.map((group) => [group.cwd, group.sessions.map((row) => row.id)])).toEqual([
      [MAC, ["1", "3"]],
      [PC, ["2"]],
    ]);
  });

  it("unions live-status id sets without copying when nothing is added", () => {
    const first = new Set(["a"]);
    expect(unionIds(first, new Set())).toBe(first);
    expect([...unionIds(first, new Set(["b"]), new Set(["c"]))]).toEqual(["a", "b", "c"]);
  });
});

describe("a computer whose settled marks are unknown", () => {
  const rows = [session("work", MAC), session("quiet", MAC), session("mine", PC)];
  const stateOf = (row: SessionSummary) => (row.cwd === MAC ? "unknown" : "active");

  it("holds back its idle rows and keeps the ones the owner needs to see", () => {
    const kept = holdBackUnknownSettled(rows, stateOf, (row) => row.id === "work");
    expect(kept.map((row) => row.id)).toEqual(["work", "mine"]);
  });

  it("returns the rows themselves when nothing is held back", () => {
    expect(
      holdBackUnknownSettled(
        rows,
        () => "active",
        () => false,
      ),
    ).toBe(rows);
  });
});

describe("Archive all and Delete all on the shared shelf", () => {
  const shelf = [session("a", PC), session("b", PC), session("c", MAC), session("d", MAC)];

  it("plans one batch per owner and skips running and unreachable rows without counting them", () => {
    const plan = planShelfBatches(shelf, {
      reachable: (row) => row.id !== "d",
      running: (row) => row.id === "b",
    });
    expect(plan.batches.map((batch) => [batch.cwd, batch.sessions.map((row) => row.id)])).toEqual([
      [PC, ["a"]],
      [MAC, ["c"]],
    ]);
    expect(plan.skippedRunning).toBe(1);
    expect(plan.unreachable).toBe(1);
  });

  it("drops an owner with nothing left to act on", () => {
    const plan = planShelfBatches(shelf, { reachable: () => false, running: () => false });
    expect(plan.batches).toEqual([]);
    expect(plan.unreachable).toBe(4);
  });

  it("names the count per computer once more than one computer is involved", () => {
    const labelOf = (path: string) => (path === PC ? "This computer" : "Mac");
    const both = shelfDeleteRequest(
      planShelfBatches(shelf, { reachable: () => true, running: () => false }),
      labelOf,
    );
    expect(both.title).toBe("Delete 4 conversations?");
    expect(both.message).toContain("This computer: 2");
    expect(both.message).toContain("Mac: 2");
    const one = shelfDeleteRequest(
      planShelfBatches([session("a", PC)], { reachable: () => true, running: () => false }),
      labelOf,
    );
    expect(one.message).not.toContain("This computer:");
  });

  it("runs every owner's batch and reports the failing one without undoing the other", async () => {
    const plan = planShelfBatches(shelf, { reachable: () => true, running: () => false });
    const run = vi.fn(async (batch: { cwd: string }) => {
      if (batch.cwd === MAC) throw new Error("Host refused");
    });
    const outcomes = await runShelfBatches(plan.batches, run);
    expect(run).toHaveBeenCalledTimes(2);
    expect(outcomes.map((outcome) => [outcome.cwd, outcome.failure === undefined])).toEqual([
      [PC, true],
      [MAC, false],
    ]);
  });
});
