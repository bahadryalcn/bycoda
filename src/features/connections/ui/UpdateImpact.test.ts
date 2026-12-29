// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readUpdateImpact } from "../model/updateImpact";
import { getSessions, subscribeSessionCommits } from "../../sessions/public/sessionsStore";
import { UpdateImpact } from "./UpdateImpact";

vi.mock("../model/updateImpact", () => ({ readUpdateImpact: vi.fn() }));
vi.mock("../../sessions/public/sessionsStore", () => ({
  getSessions: vi.fn(),
  subscribeSessionCommits: vi.fn(),
}));
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(readUpdateImpact).mockReset();
  vi.mocked(getSessions).mockReturnValue([]);
  vi.mocked(subscribeSessionCommits).mockReturnValue(() => {});
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "hidden");
});

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
}

it("keeps the last activity warning and marks it stale after an unsuccessful refresh", async () => {
  vi.mocked(readUpdateImpact)
    .mockResolvedValueOnce([
      { id: "one", name: "Work PC", local: true, affected: true, running: 3, desktopRunning: 2 },
    ])
    .mockRejectedValueOnce(new Error("unavailable"));
  await act(async () => root.render(createElement(UpdateImpact, { target: "app" })));
  expect(container.textContent).toContain("3 running");
  await act(async () => vi.advanceTimersByTimeAsync(10_000));
  expect(container.textContent).toContain(
    "Could not refresh computer activity. Showing the last known activity.",
  );
  expect(container.textContent).toContain("3 running");
});

it("shows activity as unknown, not stale, when the first refresh fails", async () => {
  vi.mocked(readUpdateImpact).mockRejectedValue(new Error("unavailable"));
  await act(async () => root.render(createElement(UpdateImpact, { target: "local-host" })));
  expect(container.textContent).toContain("Computer activity could not be checked.");
  expect(container.textContent).not.toContain("Could not refresh computer activity");
});

it("backs off repeated failed refreshes instead of retrying every 10 seconds", async () => {
  vi.mocked(readUpdateImpact)
    .mockResolvedValueOnce([
      { id: "one", name: "Work PC", local: true, affected: true, running: 1, desktopRunning: 0 },
    ])
    .mockRejectedValue(new Error("unavailable"));
  await act(async () => root.render(createElement(UpdateImpact, { target: "local-host" })));
  // First failure (t=10 s) waits 10 s; second (t=20 s) waits 12 s.
  await act(async () => vi.advanceTimersByTimeAsync(10_000));
  expect(readUpdateImpact).toHaveBeenCalledTimes(2);
  await act(async () => vi.advanceTimersByTimeAsync(10_000));
  expect(readUpdateImpact).toHaveBeenCalledTimes(3);
  await act(async () => vi.advanceTimersByTimeAsync(10_000));
  expect(readUpdateImpact).toHaveBeenCalledTimes(3);
  await act(async () => vi.advanceTimersByTimeAsync(2_000));
  expect(readUpdateImpact).toHaveBeenCalledTimes(4);
});

it("pauses timed reads while the window is hidden and resumes when it is shown", async () => {
  vi.mocked(readUpdateImpact).mockResolvedValue([
    { id: "local", name: "Work PC", local: true, affected: true, running: 0, desktopRunning: 0 },
  ]);
  await act(async () => root.render(createElement(UpdateImpact, { target: "local-host" })));
  expect(readUpdateImpact).toHaveBeenCalledTimes(1);
  setHidden(true);
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(readUpdateImpact).toHaveBeenCalledTimes(1);
  setHidden(false);
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(readUpdateImpact).toHaveBeenCalledTimes(2);
});

it("shows local desktop work immediately and updates it without waiting for Host reads", async () => {
  const local = { id: "desktop", busy: true } as ReturnType<typeof getSessions>[number];
  vi.mocked(getSessions).mockReturnValue([
    local,
    { ...local, id: "host", continuingElsewhere: true },
  ]);
  vi.mocked(readUpdateImpact).mockReturnValue(new Promise(() => {}));
  await act(async () => root.render(createElement(UpdateImpact, { target: "app" })));
  expect(container.textContent).toContain("1 running");
  const listener = vi.mocked(subscribeSessionCommits).mock.lastCall?.[0];
  await act(async () => {
    vi.mocked(getSessions).mockReturnValue([{ ...local, busy: false }]);
    listener?.([local], getSessions(), false);
  });
  expect(container.textContent).toBe("");
});

it("keeps loading activity uncertain and releases polling when the preview closes", async () => {
  let resolve!: (rows: Awaited<ReturnType<typeof readUpdateImpact>>) => void;
  vi.mocked(readUpdateImpact).mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  await act(async () => root.render(createElement(UpdateImpact, { target: "local-host" })));
  expect(container.textContent).toContain("Checking computer activity…");
  expect(container.textContent).not.toContain("Unverified activity may also be interrupted.");
  await act(async () => root.render(null));
  resolve([]);
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(readUpdateImpact).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps an idle app update compact even if an unaffected Host is unreachable", async () => {
  vi.mocked(readUpdateImpact).mockResolvedValue([
    { id: "local", name: "Work PC", local: true, affected: true, running: 0, desktopRunning: 0 },
    {
      id: "remote",
      name: "Offline PC",
      local: false,
      affected: false,
      running: null,
      desktopRunning: null,
    },
  ]);
  await act(async () => root.render(createElement(UpdateImpact, { target: "app" })));
  expect(container.textContent).toBe("");
});

it("shows work on another machine without counting it as interrupted by this app restart", async () => {
  vi.mocked(readUpdateImpact).mockResolvedValue([
    { id: "local", name: "Work PC", local: true, affected: true, running: 0, desktopRunning: 0 },
    {
      id: "remote",
      name: "Studio Mac",
      local: false,
      affected: false,
      running: 2,
      desktopRunning: 2,
    },
  ]);
  await act(async () => root.render(createElement(UpdateImpact, { target: "app" })));
  expect(container.textContent).toContain("Studio Mac");
  expect(container.textContent).toContain("No update on this computer");
  expect(container.textContent).not.toContain("Sessions pause");
});

it("does not attribute unknown activity on an unaffected Host to a Host-only update", async () => {
  vi.mocked(readUpdateImpact).mockResolvedValue([
    { id: "local", name: "Work PC", local: true, affected: true, running: 1, desktopRunning: 0 },
    {
      id: "offline",
      name: "Offline PC",
      local: false,
      affected: false,
      running: null,
      desktopRunning: null,
    },
  ]);
  await act(async () => root.render(createElement(UpdateImpact, { target: "local-host" })));
  expect(container.textContent).not.toContain("Offline PC");
  expect(container.textContent).toContain("Sessions that may be interrupted: 1.");
  expect(container.textContent).not.toContain("Unverified activity may also be interrupted.");
});

it("counts and names the other computers an app update also updates", async () => {
  vi.mocked(readUpdateImpact).mockResolvedValue([
    { id: "local", name: "Work PC", local: true, affected: true, running: 1, desktopRunning: 0 },
    {
      id: "remote",
      name: "Studio Mac",
      local: false,
      affected: true,
      running: 2,
      desktopRunning: 0,
    },
    {
      id: "offline",
      name: "Offline PC",
      local: false,
      affected: true,
      running: null,
      desktopRunning: null,
    },
  ]);
  await act(async () => root.render(createElement(UpdateImpact, { target: "app" })));
  expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
    "This computer1 running",
    "Offline PCUpdates when it is back",
    "Studio Mac2 running",
  ]);
  expect(container.textContent).toContain("continue on their own afterwards");
});

it("warns on app discovery rejection without claiming idle, even with busy desktop sessions", async () => {
  vi.mocked(readUpdateImpact).mockRejectedValueOnce(new Error("discovery failed"));
  await act(async () => root.render(createElement(UpdateImpact, { target: "app" })));
  expect(container.textContent).toContain("Computer activity could not be checked.");
  expect(container.textContent).toContain("Unverified activity may also be interrupted.");
  expect(container.textContent).toContain("Unknown");
  expect(container.textContent).not.toContain("Idle");

  // With busy desktop sessions and default auto-continue, keep the count AND the warning.
  const local = { id: "desktop", busy: true } as ReturnType<typeof getSessions>[number];
  vi.mocked(getSessions).mockReturnValue([local]);
  const listener = vi.mocked(subscribeSessionCommits).mock.lastCall?.[0];
  await act(async () => listener?.([], [local], false));
  expect(container.textContent).toContain("1 running");
  expect(container.textContent).toContain("Computer activity could not be checked.");
  expect(container.textContent).toContain("Unverified activity may also be interrupted.");

  // Recovery to verified idle returns to the compact empty state.
  vi.mocked(getSessions).mockReturnValue([]);
  vi.mocked(readUpdateImpact).mockResolvedValueOnce([
    { id: "local", name: "Work PC", local: true, affected: true, running: 0, desktopRunning: 0 },
  ]);
  await act(async () => {
    listener?.([local], [], false);
    await vi.advanceTimersByTimeAsync(10_000);
  });
  expect(container.textContent).toBe("");
});

it("warns on unknown local-only app activity with and without busy desktop sessions, then clears on recovery", async () => {
  vi.mocked(readUpdateImpact)
    .mockResolvedValueOnce([
      {
        id: "this-computer",
        name: "",
        local: true,
        affected: true,
        running: null,
        desktopRunning: null,
      },
    ])
    .mockResolvedValueOnce([
      { id: "this-computer", name: "", local: true, affected: true, running: 0, desktopRunning: 0 },
    ]);
  await act(async () => root.render(createElement(UpdateImpact, { target: "app" })));
  expect(container.textContent).toContain("Computer activity could not be checked.");
  expect(container.textContent).toContain("Unknown");
  expect(container.textContent).not.toContain("Idle");

  const local = { id: "desktop", busy: true } as ReturnType<typeof getSessions>[number];
  vi.mocked(getSessions).mockReturnValue([local]);
  const listener = vi.mocked(subscribeSessionCommits).mock.lastCall?.[0];
  await act(async () => listener?.([], [local], false));
  expect(container.textContent).toContain("1 running");
  expect(container.textContent).toContain("Computer activity could not be checked.");

  vi.mocked(getSessions).mockReturnValue([]);
  await act(async () => {
    listener?.([local], [], false);
    await vi.advanceTimersByTimeAsync(10_000);
  });
  expect(container.textContent).toBe("");
});

it("keeps app impact unknown when a remote machine answers before the delayed local check after a discovery error", async () => {
  let resolveRefresh!: (rows: Awaited<ReturnType<typeof readUpdateImpact>>) => void;
  let emitMachine:
    | ((row: Awaited<ReturnType<typeof readUpdateImpact>>[number]) => void)
    | undefined;
  vi.mocked(readUpdateImpact)
    .mockRejectedValueOnce(new Error("discovery failed"))
    .mockImplementationOnce(async (_target, onMachine) => {
      emitMachine = onMachine;
      return new Promise((resolve) => {
        resolveRefresh = resolve;
      });
    });

  await act(async () => root.render(createElement(UpdateImpact, { target: "app" })));
  expect(container.textContent).toContain("Computer activity could not be checked.");
  expect(container.textContent).toContain("Unknown");
  expect(container.textContent).not.toContain("Idle");

  // Trigger the scheduled refresh; the remote machine answers before the local check completes.
  await act(async () => vi.advanceTimersByTimeAsync(10_000));
  const remoteRow = {
    id: "remote",
    name: "Studio Mac",
    local: false,
    affected: false,
    running: 1,
    desktopRunning: 1,
  };
  await act(async () => emitMachine?.(remoteRow));
  expect(container.textContent).toContain("Studio Mac");
  expect(container.textContent).toContain("Computer activity could not be checked.");
  expect(container.textContent).toContain("Unknown");
  expect(container.textContent).not.toContain("Idle");

  // Once the delayed local reply arrives, the unknown warning clears and verified Idle is shown.
  const localRow = {
    id: "local",
    name: "Work PC",
    local: true,
    affected: true,
    running: 0,
    desktopRunning: 0,
  };
  await act(async () => {
    emitMachine?.(localRow);
    resolveRefresh([localRow, remoteRow]);
  });
  expect(container.textContent).not.toContain("Computer activity could not be checked.");
  expect(container.textContent).not.toContain("Unknown");
  expect(container.textContent).toContain("Idle");
});
