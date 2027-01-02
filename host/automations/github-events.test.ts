import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { HostTaskBudgets } from "../tasks/task-budgets";
import { HostStore } from "../store";
import type { HostAutomation } from "../../src/features/automations/model/hostAutomations";
import type { AutomationTransitionEvent } from "./event-outbox";
import { GithubAutomationEvents } from "./github-events";

const MINUTE = 60_000;
const START = Date.parse("2026-12-01T10:00:00Z");
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "automation-github-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(() => store.close());
  await store.ready;
  const project = await store.addProject(directory, "shop");
  const clock = { now: START };
  const events: AutomationTransitionEvent[] = [];
  const formerIds: (readonly string[])[] = [];
  const gh = vi.fn(async (_cwd: string, _args: string[]) => "[]");
  const create = () =>
    new GithubAutomationEvents(
      store,
      gh,
      async (event, former) => {
        events.push(event);
        formerIds.push(former);
      },
      () => clock.now,
    );
  const automation = (event: string, enabled = true) =>
    ({
      id: event,
      projectId: project.id,
      enabled,
      trigger: { kind: "event", event },
    }) as HostAutomation;
  const item = (number: number, minutes: number, isDraft?: boolean) => ({
    number,
    title: `Change ${number}`,
    url: `https://github.com/acme/shop/pull/${number}`,
    createdAt: new Date(START + minutes * MINUTE).toISOString(),
    ...(isDraft === undefined ? {} : { isDraft }),
  });
  return { store, project, clock, events, formerIds, gh, create, automation, item };
}

it("names the ids an event had under a project that was merged since", async () => {
  const f = await fixture();
  await f.store.db
    .prepare("INSERT INTO projects VALUES (?, ?, ?)")
    .run("duplicate", `${f.project.cwd}/`, "shop");
  const watched = (projectId: string) => [{ ...f.automation("github.issue_opened"), projectId }];
  const both = [...watched(f.project.id), ...watched("duplicate")];
  await f.create().poll(both);
  f.gh.mockResolvedValue(JSON.stringify([f.item(7, 1)]));
  f.clock.now += 2 * MINUTE;
  await f.create().poll(both);
  const before = new Map(f.events.map((event) => [event.projectId, event.id]));
  expect(before.size).toBe(2);

  await f.store.startupStates();
  const survivor = f.store.currentProjectId("duplicate");
  expect(f.store.currentProjectId(f.project.id)).toBe(survivor);
  before.delete(survivor);
  f.events.length = f.formerIds.length = 0;
  // Inside the overlap the same issue is read once more.
  f.clock.now += 2 * MINUTE;
  await f.create().poll(watched(survivor));
  expect(f.events).toHaveLength(1);
  expect(f.formerIds).toEqual([[...before.values()]]);
});

it("reports only pull requests opened after it started watching, also after a restart", async () => {
  const f = await fixture();
  const wanted = [f.automation("github.pull_request_opened"), f.automation("github.draft_opened")];
  await f.create().poll(wanted);
  expect(f.gh).not.toHaveBeenCalled();
  f.gh.mockResolvedValue(
    JSON.stringify([f.item(1, -1, false), f.item(2, 1, false), f.item(3, 1, true)]),
  );
  f.clock.now += 2 * MINUTE;
  await f.create().poll(wanted);
  expect(f.gh).toHaveBeenCalledTimes(1);
  expect(f.gh.mock.calls[0][1].slice(0, 2)).toEqual(["pr", "list"]);
  expect(f.events).toMatchObject([
    {
      kind: "github.pull_request_opened",
      projectId: f.project.id,
      at: START + MINUTE,
      data: { number: 2, title: "Change 2", url: "https://github.com/acme/shop/pull/2" },
    },
    { kind: "github.draft_opened", data: { number: 3 } },
  ]);
});

it("reads issues for an issue trigger and nothing for a paused or other one", async () => {
  const f = await fixture();
  const events = f.create();
  const issues = [f.automation("github.issue_opened")];
  await events.poll(issues);
  f.clock.now += 2 * MINUTE;
  f.gh.mockResolvedValue(JSON.stringify([f.item(7, 1)]));
  await events.poll(issues);
  expect(f.gh.mock.calls[0][1].slice(0, 2)).toEqual(["issue", "list"]);
  expect(f.events).toMatchObject([{ kind: "github.issue_opened", data: { number: 7 } }]);
  f.gh.mockClear();
  f.clock.now += 2 * MINUTE;
  await events.poll([f.automation("github.issue_opened", false), f.automation("task.finished")]);
  // Watching again starts from now, not from before the pause.
  f.gh.mockResolvedValue(JSON.stringify([f.item(8, 3)]));
  f.clock.now += 2 * MINUTE;
  await events.poll(issues);
  f.clock.now += 2 * MINUTE;
  await events.poll(issues);
  expect(f.gh).toHaveBeenCalledTimes(1);
  expect(f.events).toHaveLength(1);
});

it.each([101, 201])(
  "keeps the cursor on a failed page and ingests %i simultaneous issues after restart",
  async (count) => {
    const f = await fixture();
    const wanted = [f.automation("github.issue_opened")];
    const issues = Array.from({ length: count }, (_, index) => f.item(index + 1, 1));
    let offline = true;
    f.gh.mockImplementation(async (_cwd, args) => {
      const limit = Number(args[args.indexOf("--limit") + 1]);
      if (limit > 100 && offline) throw new Error("Next page failed");
      return JSON.stringify(issues.slice(0, limit));
    });
    await f.create().poll(wanted);
    f.clock.now += 2 * MINUTE;
    await f.create().poll(wanted);
    expect(f.events).toHaveLength(0);
    offline = false;
    f.clock.now += 20 * MINUTE;
    await f.create().poll(wanted);
    expect(new Set(f.events.map((event) => event.id)).size).toBe(count);
  },
);

it.each([true, false])(
  "keeps the opening classification after draft=%s changes across restart",
  async (draft) => {
    const f = await fixture();
    const wanted = [
      f.automation("github.pull_request_opened"),
      f.automation("github.draft_opened"),
    ];
    await f.create().poll(wanted);
    for (const flag of [draft, !draft]) {
      f.gh.mockResolvedValue(JSON.stringify([f.item(3, 1, flag)]));
      f.clock.now += 2 * MINUTE;
      await f.create().poll(wanted);
    }
    expect(f.events).toHaveLength(2);
    expect(f.events[1]).toEqual(f.events[0]);
    expect(f.events[0].kind).toBe(draft ? "github.draft_opened" : "github.pull_request_opened");
  },
);

it("keeps its place and waits longer after a failed read", async () => {
  const f = await fixture();
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  cleanups.push(async () => error.mockRestore());
  const events = f.create();
  const wanted = [f.automation("github.pull_request_opened")];
  await events.poll(wanted);
  f.gh.mockRejectedValueOnce(new Error("offline"));
  f.clock.now += 2 * MINUTE;
  await events.poll(wanted);
  f.gh.mockResolvedValue(JSON.stringify([f.item(4, 1, false)]));
  f.clock.now += MINUTE;
  await events.poll(wanted);
  expect(f.gh).toHaveBeenCalledTimes(1);
  f.clock.now += 60 * MINUTE;
  await events.poll(wanted);
  expect(f.events).toMatchObject([{ data: { number: 4 } }]);
});
it("skips what an automation opened: its task's branch, or its account while it worked", async () => {
  const f = await fixture();
  const budgets = new HostTaskBudgets(f.store);
  await budgets.ready;
  await f.store.db.exec("CREATE TABLE tasks(id TEXT PRIMARY KEY,value TEXT NOT NULL)");
  await f.store.db
    .prepare("INSERT INTO tasks VALUES ('own',?)")
    .run(JSON.stringify({ source: "automation", branch: "bycoda/own" }));
  const events = f.create();
  const wanted = [f.automation("github.pull_request_opened"), f.automation("github.issue_opened")];
  await events.poll(wanted);
  const rows = [
    { ...f.item(1, 1, false), author: { login: "guest" }, headRefName: "bycoda/own" },
    // A fork may use the same branch name.
    {
      ...f.item(2, 1, false),
      author: { login: "guest" },
      headRefName: "bycoda/own",
      isCrossRepository: true,
    },
    { ...f.item(3, 10, false), author: { login: "Owner" }, headRefName: "renamed" },
    { ...f.item(4, 10, false), author: { login: "guest" }, headRefName: "other" },
    { ...f.item(5, 40, false), author: { login: "owner" }, headRefName: "mine" },
  ];
  f.gh.mockImplementation(async (_cwd, args) =>
    args[0] === "api" ? "owner\n" : args[0] === "pr" ? JSON.stringify(rows) : JSON.stringify(rows),
  );
  await budgets.register({
    taskId: "own",
    role: "worker",
    sessionId: "own-chat",
    runId: "run",
    startedAt: START + 5 * MINUTE,
  });
  await f.store.db
    .prepare("UPDATE task_run_budget_ledger SET value=json_set(value,'$.settledAt',?)")
    .run(START + 15 * MINUTE);
  f.clock.now += 45 * MINUTE;
  await events.poll(wanted);
  const numbers = (kind: string) =>
    f.events.filter((event) => event.kind === kind).map((event) => event.data?.number);
  expect(numbers("github.pull_request_opened")).toEqual([2, 4, 5]);
  expect(numbers("github.issue_opened")).toEqual([2, 4, 5]);
});

it("avoids repeated SQLite reads when no GitHub event automations are configured", async () => {
  const f = await fixture();
  const events = f.create();
  await events.poll([]);
  const prepare = vi.spyOn(f.store.db, "prepare");
  for (let i = 0; i < 10; i++) await events.poll([]);
  expect(prepare).not.toHaveBeenCalled();
});
