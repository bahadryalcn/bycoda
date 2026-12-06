// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useRemoteSessionLifecycleLists } from "./useSessionLifecycle";

const remoteRequest = vi.hoisted(() => vi.fn());
vi.mock("../../connections/public/connections", () => ({ remoteRequest }));

const owner = [{ userId: null, role: "owner" as const }];
const autoSettle = { afterDays: 7, archiveAfterDays: 30 };
const callsFor = (machineId: string) =>
  remoteRequest.mock.calls.filter(([machine]) => machine === machineId).length;

let container: HTMLDivElement;
let root: Root;

function Probe() {
  useRemoteSessionLifecycleLists(JSON.stringify(["busy", "idle"]));
  return null;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  remoteRequest.mockReset();
  remoteRequest.mockImplementation(async (machineId: string) => ({
    records: [
      {
        sessionId: `${machineId}-session`,
        state: machineId === "busy" ? "settling" : "active",
        participants: owner,
      },
    ],
    autoSettle,
  }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("polls only the Host with a settling session at 3 s and keeps the other subscription", async () => {
  await act(async () => root.render(createElement(Probe)));
  await act(async () => vi.advanceTimersByTimeAsync(0));
  // After the first answer "busy" switched to its fast subscription (one extra initial read).
  const idleAfterMount = callsFor("idle");
  expect(idleAfterMount).toBe(1);

  const busyBefore = callsFor("busy");
  await act(async () => vi.advanceTimersByTimeAsync(9_000));
  expect(callsFor("busy") - busyBefore).toBeGreaterThanOrEqual(3);
  expect(callsFor("idle")).toBe(idleAfterMount);

  await act(async () => vi.advanceTimersByTimeAsync(51_000));
  expect(callsFor("idle")).toBe(idleAfterMount + 1);
});

it("keeps the published lists and records when a poll reports nothing new", async () => {
  const seen: Array<ReturnType<typeof useRemoteSessionLifecycleLists>> = [];
  function Watcher() {
    seen.push(useRemoteSessionLifecycleLists(JSON.stringify(["idle"])));
    return null;
  }
  await act(async () => root.render(createElement(Watcher)));
  await act(async () => vi.advanceTimersByTimeAsync(0));
  const first = seen.at(-1)!.lists;
  const record = first.get("idle")?.get("idle-session");
  expect(record).toBeDefined();
  const reads = callsFor("idle");
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(callsFor("idle")).toBe(reads + 1);
  expect(seen.at(-1)!.lists).toBe(first);
  expect(seen.at(-1)!.lists.get("idle")?.get("idle-session")).toBe(record);
});

it("moves a remote row before the reply and rolls it back only on its owning Host", async () => {
  let current!: ReturnType<typeof useRemoteSessionLifecycleLists>;
  function SharedSessionId() {
    current = useRemoteSessionLifecycleLists(JSON.stringify(["left", "right"]));
    return null;
  }
  remoteRequest.mockResolvedValue({
    records: [{ sessionId: "same", state: "active", participants: owner }],
    autoSettle,
  });
  await act(async () => root.render(createElement(SharedSessionId)));
  await act(async () => vi.advanceTimersByTimeAsync(0));
  let reject!: (error: Error) => void;
  remoteRequest.mockImplementationOnce(
    () =>
      new Promise((_, no) => {
        reject = no;
      }),
  );
  let save!: Promise<void>;
  act(() => {
    save = current.change("left", "same", false);
  });
  expect(current.lists.get("left")?.get("same")?.state).toBe("settled");
  expect(current.lists.get("right")?.get("same")?.state).toBe("active");
  await act(async () => {
    reject(new Error("Host refused"));
    await expect(save).rejects.toThrow("Host refused");
  });
  expect(current.lists.get("left")?.get("same")?.state).toBe("active");
});
