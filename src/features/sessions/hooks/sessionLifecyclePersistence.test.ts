// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { settledStateOf } from "../model/settledOwner";

const remoteRequest = vi.hoisted(() => vi.fn());
vi.mock("../../connections/public/connections", () => ({ remoteRequest }));
vi.mock("./useLocalLifecycleMachine", () => ({
  useLocalLifecycleMachine: () => "this-computer",
}));

const owner = [{ userId: null, role: "owner" as const }];
const autoSettle = { afterDays: 7, archiveAfterDays: 30 };
const settled = (sessionId: string) => ({
  sessionId,
  state: "settled" as const,
  settledAt: 5,
  participants: owner,
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  localStorage.clear();
  remoteRequest.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** A new run of the app: every module starts empty, only localStorage survives. */
async function startAgain() {
  await act(async () => root.unmount());
  vi.resetModules();
  root = createRoot(container);
  return import("./useSessionLifecycle");
}

it("restores an offline computer's settled marks at start instead of listing them as active", async () => {
  remoteRequest.mockResolvedValue({ records: [settled("old-1"), settled("old-2")], autoSettle });
  const first = await import("./useSessionLifecycle");
  function FirstRun() {
    first.useRemoteSessionLifecycleLists(JSON.stringify(["office"]));
    return null;
  }
  await act(async () => root.render(createElement(FirstRun)));
  await act(async () => vi.advanceTimersByTimeAsync(0));

  // Next start: the office computer is off and never answers.
  remoteRequest.mockImplementation(() => new Promise(() => {}));
  const second = await startAgain();
  let lists!: ReturnType<typeof second.useRemoteSessionLifecycleLists>["lists"];
  function SecondRun() {
    lists = second.useRemoteSessionLifecycleLists(JSON.stringify(["office"])).lists;
    return null;
  }
  await act(async () => root.render(createElement(SecondRun)));
  const owner = { views: lists.get("office"), expected: true };
  expect(settledStateOf(owner, "old-1", 0)).toBe("settled");
  expect(settledStateOf(owner, "old-2", 0)).toBe("settled");
});

it("leaves a computer never read on this desktop unknown, so its history is held back", async () => {
  remoteRequest.mockImplementation(() => new Promise(() => {}));
  const run = await import("./useSessionLifecycle");
  let lists!: ReturnType<typeof run.useRemoteSessionLifecycleLists>["lists"];
  function ColdRun() {
    lists = run.useRemoteSessionLifecycleLists(JSON.stringify(["office"])).lists;
    return null;
  }
  await act(async () => root.render(createElement(ColdRun)));
  expect(lists.get("office")).toBeUndefined();
  expect(settledStateOf({ views: lists.get("office"), expected: true }, "old-1", 0)).toBe(
    "unknown",
  );
});

it("lets the Host's first answer replace the restored marks", async () => {
  remoteRequest.mockResolvedValue({ records: [settled("old-1")], autoSettle });
  const first = await import("./useSessionLifecycle");
  function FirstRun() {
    first.useRemoteSessionLifecycleLists(JSON.stringify(["office"]));
    return null;
  }
  await act(async () => root.render(createElement(FirstRun)));
  await act(async () => vi.advanceTimersByTimeAsync(0));

  // The session was unsettled meanwhile on the other computer; the answer is still on its way.
  let answer!: () => void;
  remoteRequest.mockImplementation(
    () =>
      new Promise((resolve) => {
        answer = () => resolve({ records: [], autoSettle });
      }),
  );
  const second = await startAgain();
  let lists!: ReturnType<typeof second.useRemoteSessionLifecycleLists>["lists"];
  function SecondRun() {
    lists = second.useRemoteSessionLifecycleLists(JSON.stringify(["office"])).lists;
    return null;
  }
  await act(async () => root.render(createElement(SecondRun)));
  expect(settledStateOf({ views: lists.get("office"), expected: true }, "old-1", 0)).toBe(
    "settled",
  );
  await act(async () => {
    answer();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(settledStateOf({ views: lists.get("office"), expected: true }, "old-1", 0)).toBe("active");
});

it("restores this computer's own marks before its Host answers", async () => {
  const client = await import("../model/sessionLifecycleClient");
  client.setSessionLifecycleList({ records: [settled("mine-1")], autoSettle });
  client.rememberSessionLifecycle("this-computer");

  vi.resetModules();
  const again = await import("../model/sessionLifecycleClient");
  expect(again.useSessionLifecycleSnapshot).toBeTypeOf("function");
  again.seedSessionLifecycle("this-computer");
  let seen!: ReturnType<typeof again.useSessionLifecycleSnapshot>;
  function Reader() {
    seen = again.useSessionLifecycleSnapshot();
    return null;
  }
  await act(async () => root.render(createElement(Reader)));
  expect(seen.views.get("mine-1")?.state).toBe("settled");
  expect(seen.autoSettle).toEqual(autoSettle);
});
