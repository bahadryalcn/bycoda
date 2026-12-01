import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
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
  const gh = vi.fn(async (_cwd: string, _args: string[]) => "[]");
  const create = () =>
    new GithubAutomationEvents(
      store,
      gh,
      async (event) => {
        events.push(event);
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
  return { project, clock, events, gh, create, automation, item };
}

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
