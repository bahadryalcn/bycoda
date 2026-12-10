// @vitest-environment happy-dom
import { act, createElement, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SessionSummary } from "../../../features/sessions/data/sessionStore";
import { useHistoryRefresh } from "./useHistoryRefresh";

const listSessionsByProject = vi.fn<(cwd: string) => Promise<SessionSummary[]>>();
const stopFeed = vi.fn();
const watchSessionListFeed = vi.fn(() => stopFeed);
const localHost = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    indexed: false,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit() {
      for (const listener of Array.from(listeners)) listener();
    },
    reset() {
      this.indexed = false;
      listeners.clear();
    },
  };
});

vi.mock("../../../features/sessions/data/sessionStore", () => ({
  listSessionsByProject: (cwd: string) => listSessionsByProject(cwd),
}));

vi.mock("../../../features/sessions/data/sessionListFeed", () => ({
  watchSessionListFeed: () => watchSessionListFeed(),
}));

vi.mock("../../../features/connections/public/localHost", () => ({
  localHostIndexed: () => localHost.indexed,
  subscribeLocalHost: (listener: () => void) => localHost.subscribe(listener),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  listSessionsByProject.mockReset();
  watchSessionListFeed.mockClear();
  stopFeed.mockClear();
  localHost.reset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function summary(id: string, cwd: string): SessionSummary {
  return {
    id,
    cwd,
    harness: "codex",
    model: "gpt-5.4",
    runtimeMode: "supervised",
    title: id,
    createdAt: 1,
    updatedAt: 1,
  };
}

function mount(initialCwd: string) {
  let state = {
    history: [] as SessionSummary[],
    loaded: new Set<string>() as ReadonlySet<string>,
    errorCwd: null as string | null,
  };
  let setCwd!: (cwd: string) => void;
  function Harness() {
    const [sidebarCwd, setSidebarCwd] = useState(initialCwd);
    setCwd = setSidebarCwd;
    const sidebarCwdRef = useRef(sidebarCwd);
    sidebarCwdRef.current = sidebarCwd;
    const [history, setHistory] = useState<SessionSummary[]>([]);
    const [loadedProjects, setLoadedProjects] = useState<ReadonlySet<string>>(() => new Set());
    const loadedProjectsRef = useRef(loadedProjects);
    loadedProjectsRef.current = loadedProjects;
    const [historyErrorCwd, setHistoryErrorCwd] = useState<string | null>(null);
    useHistoryRefresh({
      sidebarCwd,
      sidebarCwdRef,
      loadedProjectsRef,
      setHistory,
      setLoadedProjects,
      setHistoryErrorCwd,
    });
    state = { history, loaded: loadedProjects, errorCwd: historyErrorCwd };
    return null;
  }
  act(() => root.render(createElement(Harness)));
  return {
    get state() {
      return state;
    },
    setCwd(cwd: string) {
      act(() => setCwd(cwd));
    },
  };
}

it("recovers the no-project session list once the local Host finishes indexing", async () => {
  listSessionsByProject.mockRejectedValueOnce(new Error("This computer's Host is unavailable."));
  const harness = mount("~");
  await act(async () => {
    await Promise.resolve();
  });
  expect(harness.state.errorCwd).toBe("~");
  expect(harness.state.history).toEqual([]);

  listSessionsByProject.mockResolvedValueOnce([summary("chat-1", "~")]);
  localHost.indexed = true;
  await act(async () => {
    localHost.emit();
    await Promise.resolve();
  });

  expect(harness.state.errorCwd).toBeNull();
  expect(harness.state.history.map((row) => row.id)).toEqual(["chat-1"]);
  expect(harness.state.loaded.has("~")).toBe(true);
});

it("does not query the local Host session list for remote projects", async () => {
  const harness = mount("remote://office/repo");
  await act(async () => {});
  expect(listSessionsByProject).not.toHaveBeenCalled();
  expect(harness.state.errorCwd).toBeNull();

  localHost.indexed = true;
  await act(async () => {
    localHost.emit();
  });
  expect(listSessionsByProject).not.toHaveBeenCalled();
  expect(watchSessionListFeed).not.toHaveBeenCalled();
});

it("watches the local session list feed while a local project is open and stops on remote", async () => {
  listSessionsByProject.mockResolvedValue([]);
  const harness = mount("C:\\Users\\kraba\\AppData\\Local\\bycoda");
  await act(async () => {
    await Promise.resolve();
  });
  expect(watchSessionListFeed).toHaveBeenCalledTimes(1);
  expect(stopFeed).not.toHaveBeenCalled();

  harness.setCwd("remote://office/repo");
  await act(async () => {});
  expect(stopFeed).toHaveBeenCalledTimes(1);
});
