import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Session } from "../../sessions/model/session";
import { setSessions } from "../../sessions/model/sessionsStore";
import { clearInboxCache, inboxListIsFresh, listInboxItems } from "./githubTasks";
import { inboxBackgroundRead } from "./inboxBackgroundRead";
import { clearPendingInboxSelfActivity, recordInboxSelfActivity } from "./inboxSelfActivity";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));
vi.mock("../../settings/public/experimentalFeatures", () => ({
  isInboxProviderEnabled: () => true,
}));

const query = { assignedToMe: false, state: "open", search: "" } as const;
const projects = Array.from({ length: 9 }, (_, index) => ({ path: `/tmp/p${index}` }));
const POLL_MS = 900_000;
let reads: string[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-27T10:00:00Z"));
  clearInboxCache();
  clearPendingInboxSelfActivity();
  setSessions(() => []);
  reads = [];
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    const { cwd, kind } = (args ?? {}) as { cwd: string; kind: string };
    if (command === "git_github_repositories") return [`acme/${cwd.slice(-2)}`];
    if (command === "git_github_work_items") {
      reads.push(cwd.slice(-2));
      return kind === "issue"
        ? [
            {
              kind,
              number: 1,
              title: cwd,
              url: `https://github.com/acme/${cwd.slice(-2)}/issues/1`,
              state: "open",
              updatedAt: "2026-12-27T08:00:00Z",
              labels: [],
              assignees: [],
              draft: false,
              repo: "",
            },
          ]
        : [];
    }
    if (command.endsWith("_status")) return { connected: false };
    throw new Error(`Unexpected command: ${command}`);
  });
});
afterEach(() => {
  vi.useRealTimers();
  setSessions(() => []);
});

const poll = async (force = false) => {
  reads = [];
  const listed = await listInboxItems(projects, query, {
    force,
    maxAgeMs: POLL_MS,
    background: inboxBackgroundRead("/tmp/p0", []),
  });
  return { repos: [...new Set(reads)].sort(), items: listed.items.length };
};

it("reads the open project every time and the others in turns, without losing rows", async () => {
  expect((await poll()).repos).toHaveLength(9);
  const seen = new Set<string>();
  for (let round = 0; round < 4; round++) {
    vi.advanceTimersByTime(POLL_MS);
    const { repos, items } = await poll();
    expect(repos).toHaveLength(3);
    expect(repos).toContain("p0");
    expect(items).toBe(9);
    for (const repo of repos) seen.add(repo);
  }
  expect(seen.size).toBe(9);
});

it("reads only the changed and the open project after a change made in the app", async () => {
  await poll();
  recordInboxSelfActivity({ provider: "github", kind: "issue", repo: "acme/p5", number: 1 });
  expect((await poll(true)).repos).toEqual(["p0", "p5"]);
});

it("reads everything when the Inbox opens on rows the background left out", async () => {
  await poll();
  vi.advanceTimersByTime(POLL_MS);
  await poll();
  expect(inboxListIsFresh(projects, query)).toBe(false);
  reads = [];
  await listInboxItems(projects, query);
  expect(new Set(reads).size).toBeGreaterThanOrEqual(6);
  expect(inboxListIsFresh(projects, query)).toBe(true);
});

it("does not call rows fresh after a retry that read only the failed ones", async () => {
  await poll();
  vi.advanceTimersByTime(POLL_MS);
  await poll();
  await listInboxItems(projects, query, { retryFailedOnly: true });
  expect(inboxListIsFresh(projects, query)).toBe(false);
});

it("starts no process while an agent starts, and goes on after its first output", async () => {
  const sent = { id: "u", role: "user", text: "", startedAt: Date.now() };
  setSessions(() => [{ id: "s", blocks: [sent] }] as unknown as Session[]);
  const pending = poll();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(reads).toEqual([]);
  setSessions(
    () =>
      [
        { id: "s", blocks: [sent, { id: "a", role: "assistant", text: "Hi" }] },
      ] as unknown as Session[],
  );
  await vi.advanceTimersByTimeAsync(2_000);
  expect((await pending).repos).toHaveLength(9);
});
