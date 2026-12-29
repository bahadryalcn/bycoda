// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetHostClocksForTests } from "./hostClock";
import {
  finishedSince,
  forgetViewed,
  noteViewed,
  resetHostReadStateForTests,
} from "./hostReadState";
import type { HostSessionSummary } from "./protocol";
import type { RemoteRailSession } from "./remoteRailSessions";
import { useRemoteUnseenFinished } from "./useRemoteUnseenFinished";

const host = vi.hoisted(() => ({ ahead: 0, answers: true }));
vi.mock("./connections", () => ({
  remoteMachineFor: async (environmentId: string) => ({ id: environmentId }),
  remoteRequest: async (_machine: string, method: string) => {
    if (!host.answers || method !== "sessions.queue.get") throw new Error("offline");
    return { messages: [], hostTime: Date.now() + host.ahead };
  },
}));

const START = 1_000_000;
const none: ReadonlySet<string> = new Set();
let root: Root;
let result!: ReturnType<typeof useRemoteUnseenFinished>;

type Lists = { listed: readonly RemoteRailSession[]; fresh: readonly string[] };
function Probe({ listed, fresh }: Lists) {
  result = useRemoteUnseenFinished(listed, fresh, none);
  return null;
}

const row = (
  completedAt: number,
  session: Partial<HostSessionSummary> = {},
  project = "/shop",
): RemoteRailSession => ({
  project,
  fresh: true,
  session: {
    id: "s",
    projectId: "p",
    revision: 1,
    status: "idle",
    updatedAt: completedAt,
    title: "s",
    harness: "claude",
    unread: true,
    widgetContext: { completedAt },
    ...session,
  },
});
const read = async (lists: Lists) => {
  await act(async () => root.render(createElement(Probe, lists)));
  return [...result.unseen];
};
const show = (...listed: RemoteRailSession[]) =>
  read({ listed, fresh: listed.map((entry) => entry.project) });
const restart = async () => {
  await act(async () => root.unmount());
  resetHostReadStateForTests();
  resetHostClocksForTests();
  root = createRoot(document.createElement("div"));
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now: START, toFake: ["Date"] });
  localStorage.clear();
  resetHostReadStateForTests();
  resetHostClocksForTests();
  Object.assign(host, { ahead: 0, answers: true });
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps unread history quiet and shows a later finish, also after a restart", async () => {
  expect(await show(row(START - 10))).toEqual([]);
  expect(await show(row(START - 10))).toEqual([]);
  expect(await show(row(START + 10))).toEqual(["s"]);
  await restart();
  vi.setSystemTime(START + 100);
  // Finished while the app was closed or before this start: still not looked at.
  expect(await show(row(START + 10))).toEqual(["s"]);
});

it.each([600_000, -600_000])("tells history from news by a Host clock %i ms off", async (ahead) => {
  host.ahead = ahead;
  const remote = (at: number, id: string) => row(START + ahead + at, { id }, "remote://env/repo");
  const rows = [remote(-10_000, "history"), remote(2_000, "just-ended")];
  // The first list comes well after the start.
  vi.setSystemTime(START + 5_000);
  expect(await show(...rows)).toEqual(["just-ended"]);
  await restart();
  expect(await show(...rows)).toEqual(["just-ended"]);
});

it("marks nothing until the Host said what time it is there, and asks again", async () => {
  host.answers = false;
  const ended = () => row(START + 10, {}, "remote://env/repo");
  expect(await show(ended())).toEqual([]);
  host.answers = true;
  expect(await show(ended())).toEqual(["s"]);
});

it("shows the first finish of a project whose first list was empty", async () => {
  expect(await read({ listed: [], fresh: ["/shop"] })).toEqual([]);
  expect(await show(row(START + 10))).toEqual(["s"]);
});

it("does not follow a project from a list its Host did not send", async () => {
  await read({ listed: [], fresh: [] });
  // Followed from an empty list, this older turn would count as new.
  expect(await show(row(START - 10))).toEqual([]);
});

it("shows a turn that ended between the app's start and the first list", async () => {
  const rows = [row(START - 10, { id: "history" }), row(START + 10, { id: "just-ended" })];
  vi.setSystemTime(START + 5_000);
  expect(await show(...rows)).toEqual(["just-ended"]);
  await restart();
  expect(await show(...rows)).toEqual(["just-ended"]);
});

it("clears Done when another computer reads it or this one tells the Host", async () => {
  await show(row(START - 10));
  expect(await show(row(START + 10))).toEqual(["s"]);
  expect(await show(row(START + 10, { unread: false }))).toEqual([]);
  expect(result.marks.read.has("s")).toBe(true);

  expect(await show(row(START + 20, { revision: 2 }))).toEqual(["s"]);
  await act(async () => noteViewed("s", 2));
  expect([...result.unseen]).toEqual([]);
  // The Host refused the view, so its mark still stands.
  await act(async () => forgetViewed("s", 2));
  expect([...result.unseen]).toEqual(["s"]);
});

it("remembers what it saw end on a remote Host without the mark", async () => {
  const old = (status: "running" | "idle") =>
    row(START - 10, { status, unread: undefined }, "remote://env/repo");
  expect(await show(old("running"))).toEqual([]);
  expect(await show(old("idle"))).toEqual(["s"]);
  await act(async () => result.dismiss("s"));
  expect([...result.unseen]).toEqual([]);
});

it("normalizes legacy extended Windows drive keys in stored finished-since state", () => {
  localStorage.setItem(
    "bycoda.sessions.finishedSince.v1",
    JSON.stringify({
      "//?/g:/only-legacy": 100,
      "//?/g:/both": 100,
      "g:/both": 200,
      "g:/both-reversed": 200,
      "//?/g:/both-reversed": 100,
      "remote://PC//?/g:/remote": 300,
    }),
  );
  resetHostReadStateForTests();
  expect(finishedSince("G:/only-legacy")).toBe(100);
  expect(finishedSince("G:/both")).toBe(200);
  expect(finishedSince("G:/both-reversed")).toBe(200);
  expect(finishedSince("remote://PC/g:/remote")).toBe(300);
});
