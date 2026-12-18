import { expect, it } from "vitest";
import type { SessionSummary } from "../data/sessionStore";
import { buildSessionList, sessionListNavigationIds } from "./sessionFolders";
import { orderLooseRows } from "./sessionOrder";
import { sessionStatusOrder } from "./sessionStatusOrder";

const row = (id: string, issue?: SessionSummary["issue"]): SessionSummary => ({
  id,
  issue,
  cwd: "/project",
  harness: "codex",
  model: "",
  runtimeMode: "supervised",
  title: id,
  createdAt: 1,
  updatedAt: 1,
  additions: 0,
  deletions: 0,
});

it("prioritizes input, failure and working, preserving finished/history ties", () => {
  const compare = sessionStatusOrder(new Set(["input"]), new Set(["working", "input", "failed"]));
  const rows = [
    row("old-b"),
    row("done"),
    row("working"),
    row("failed", "failed"),
    row("input"),
    row("old-a"),
  ];
  expect(rows.sort(compare).map((session) => session.id)).toEqual([
    "input",
    "failed",
    "working",
    "old-b",
    "done",
    "old-a",
  ]);
  expect(compare(row("retry", "retrying"), row("working"))).toBe(0);
  expect(compare({ ...row("interrupted"), interrupted: true }, row("failed", "failed"))).toBe(0);
  expect(compare({ ...row("working"), interrupted: true }, row("working"))).toBe(0);
});

it("lifts unseen finished above working, and drafts below working", () => {
  const now = 10 * 24 * 60 * 60 * 1000;
  const compare = sessionStatusOrder(new Set(), new Set(["working"]), {
    doneIds: new Set(["done"]),
    draftIds: new Set(["typed"]),
    now,
  });
  const rows = [
    { ...row("idle"), updatedAt: now },
    { ...row("saved-draft"), draft: true, updatedAt: now },
    { ...row("typed"), updatedAt: now },
    { ...row("working"), updatedAt: now },
    { ...row("done"), updatedAt: now },
    { ...row("interrupted"), interrupted: true, updatedAt: now },
  ];
  expect(rows.sort(compare).map((session) => session.id)).toEqual([
    "interrupted",
    "done",
    "working",
    "saved-draft",
    "typed",
    "idle",
  ]);
});

it("keeps saved pin order but leaves loose rows in recency order", () => {
  const compare = sessionStatusOrder(new Set(), new Set());
  const rows = [
    { ...row("pin-new"), pinned: true },
    { ...row("pin-old"), pinned: true },
    row("newest"),
    row("older"),
  ];
  expect(orderLooseRows(rows, ["pin-old", "pin-new"], compare).map((r) => r.id)).toEqual([
    "pin-old",
    "pin-new",
    "newest",
    "older",
  ]);
});

it("keeps stale interruptions, failures and drafts in recency order", () => {
  const now = 10 * 24 * 60 * 60 * 1000;
  const stale = now - 4 * 24 * 60 * 60 * 1000;
  const compare = sessionStatusOrder(new Set(), new Set(), { draftIds: new Set(), now });
  const idle = { ...row("idle"), updatedAt: now };
  const staleDraft = { ...row("old"), draft: true, lastActivityAt: stale, updatedAt: now };
  expect(compare({ ...row("old"), interrupted: true, updatedAt: stale }, idle)).toBe(0);
  expect(compare({ ...row("old", "failed"), updatedAt: stale }, idle)).toBe(0);
  expect(compare(staleDraft, idle)).toBe(0);
  expect(compare({ ...row("new"), interrupted: true, updatedAt: now }, idle)).toBeLessThan(0);
});

it("applies status changes inside ordered folders, pins, reminders and loose rows", () => {
  const rows = [row("old"), row("working"), row("input")];
  let compare = sessionStatusOrder(new Set(["input"]), new Set(["working"]));
  const folder = {
    id: "group",
    name: "Group",
    sessionIds: ["old", "working", "input"],
    ordered: true,
    collapsed: false,
  };
  expect(
    sessionListNavigationIds(
      buildSessionList(rows, [folder], [], false, undefined, compare),
      false,
    ),
  ).toEqual(["input", "working", "old"]);
  expect(
    sessionListNavigationIds(
      buildSessionList(
        rows,
        [],
        rows,
        false,
        { sessionIds: ["old", "working", "input"], collapsed: false },
        compare,
      ),
      false,
    ),
  ).toEqual(["input", "working", "old"]);
  const pins = rows.map((session) => ({ ...session, pinned: true }));
  expect(
    sessionListNavigationIds(buildSessionList(pins, [], pins, false, undefined, compare), false),
  ).toEqual(["input", "working", "old"]);
  compare = sessionStatusOrder(new Set(["old"]), new Set(["working"]));
  expect(
    sessionListNavigationIds(buildSessionList(rows, [], rows, false, undefined, compare), false),
  ).toEqual(["old", "working", "input"]);
  expect(folder.sessionIds).toEqual(["old", "working", "input"]);
});

it("ranks waiting rows right after working and before drafts", () => {
  const compare = sessionStatusOrder(new Set(), new Set(["working", "both"]), {
    waitingIds: new Set(["waiting", "both"]),
    draftIds: new Set(["draft"]),
  });
  const rows = [row("plain"), row("draft"), row("waiting"), row("both"), row("working")];
  expect(rows.sort(compare).map((session) => session.id)).toEqual([
    "both",
    "working",
    "waiting",
    "draft",
    "plain",
  ]);
});

it("does not lift remote-only or cross-device unsentDraft above recent idle rows", () => {
  const now = 10 * 24 * 60 * 60 * 1000;
  const compare = sessionStatusOrder(new Set(), new Set(), {
    draftIds: new Set(["local-typed"]),
    now,
  });
  const localIdle = { ...row("local-idle"), updatedAt: now };
  const localCrossDevice = { ...row("local-other-device"), unsentDraft: true, updatedAt: now - 10 };
  const remoteOnlyDraft = {
    ...row("remote-only-draft"),
    cwd: "remote://mac/repo",
    unsentDraft: true,
    updatedAt: now - 20,
  };
  const localTyped = { ...row("local-typed"), cwd: "remote://mac/repo", updatedAt: now - 30 };
  const savedDraft = {
    ...row("saved-draft"),
    cwd: "remote://mac/repo",
    draft: true,
    updatedAt: now - 40,
  };
  expect(compare(localCrossDevice, localIdle)).toBe(0);
  expect(compare(remoteOnlyDraft, localIdle)).toBe(0);
  expect(compare(localTyped, localIdle)).toBeLessThan(0);
  expect(compare(savedDraft, localIdle)).toBeLessThan(0);
});

it("keeps stopped rows in recency order with ordinary idle even if doneIds or interrupted is set", () => {
  const now = 10 * 24 * 60 * 60 * 1000;
  const compare = sessionStatusOrder(new Set(["input"]), new Set(["working"]), {
    doneIds: new Set(["stopped-unseen", "done"]),
    now,
  });
  const rows = [
    { ...row("newest-idle"), updatedAt: now },
    { ...row("stopped-unseen", "stopped"), updatedAt: now - 10 },
    { ...row("stopped-interrupted", "stopped"), interrupted: true, updatedAt: now - 20 },
    { ...row("older-idle"), updatedAt: now - 30 },
    { ...row("working"), updatedAt: now - 40 },
    { ...row("done"), updatedAt: now - 50 },
    { ...row("input"), updatedAt: now - 60 },
  ];
  expect(rows.sort(compare).map((session) => session.id)).toEqual([
    "input",
    "done",
    "working",
    "newest-idle",
    "stopped-unseen",
    "stopped-interrupted",
    "older-idle",
  ]);
});

it("does not lift stale failures when now=0 from an inactive minute clock", () => {
  const recentNow = Date.now();
  const stale = recentNow - 10 * 24 * 60 * 60 * 1000;
  const compare = sessionStatusOrder(new Set(), new Set(), { now: 0 });
  const freshIdle = { ...row("fresh-idle"), updatedAt: recentNow - 60_000 };
  const staleFailed = { ...row("stale-failed", "failed"), updatedAt: stale };
  expect(compare(staleFailed, freshIdle)).toBe(0);
});
