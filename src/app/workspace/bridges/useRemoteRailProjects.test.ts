// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { newSession, type Session } from "../../../features/sessions/model/session";
import type { RemoteRailSession } from "../../../features/connections/model/remoteRailSessions";
import {
  beginRemoteCreate,
  endRemoteCreate,
  resetRemoteCreateIntentsForTests,
} from "../../../features/connections/model/remoteCreateIntent";
import { rememberRemoteSession } from "../../../features/connections/model/connections";
import { useRemoteRailProjects, type RemoteRailProjects } from "./useRemoteRailProjects";

const project = "remote://env/home/me/repo";
const listed: RemoteRailSession[] = ["known", "mine"].map((id) => ({
  project,
  fresh: true,
  session: {
    id,
    projectId: "project",
    revision: 1,
    status: "running",
    updatedAt: 10,
    title: id,
    harness: "claude",
  },
}));

const railProjects = vi.hoisted(() => ({
  calls: 0,
  last: [] as readonly string[],
  local: [] as readonly string[],
  projectless: false,
}));
vi.mock("../../../features/connections/model/connections", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../features/connections/model/connections")>()),
  useRemoteRailSessions: (projects: readonly string[], includeProjectless = false) => {
    // useRemoteRailProjects calls useRemoteRailSessions twice per render: remote first, local second.
    if (railProjects.calls++ % 2 === 1) {
      railProjects.local = projects;
      return { sessions: [], freshProjects: [] };
    }
    railProjects.last = projects;
    railProjects.projectless = includeProjectless;
    return { sessions: listed, freshProjects: [] };
  },
}));

afterEach(() => {
  railProjects.calls = 0;
  resetRemoteCreateIntentsForTests();
  localStorage.clear();
});

async function mount(
  sessions: Session[],
  visibleRecents = [{ path: project }],
  includeRail?: boolean,
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let current!: RemoteRailProjects;
  function Harness() {
    current = useRemoteRailProjects({
      visibleRecents,
      sessionRecovery: null,
      lockSnapshot: { lockedGroupIds: new Set(), lockedProjectKeys: new Set() },
      sessions,
      includeRail,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Harness)));
  return {
    result: () => current,
    unmount: () => act(async () => root.unmount()),
  };
}

it("counts a bound remote shell as open even with an empty transcript, as bindings change", async () => {
  const shell = newSession("claude", project);
  const view = await mount([shell]);
  expect(view.result().unopenedRemote.map(({ session }) => session.id)).toEqual(["known", "mine"]);
  await act(async () => rememberRemoteSession(shell.id, "known"));
  expect([...view.result().loadedRemoteHostIds]).toEqual(["known"]);
  expect(view.result().unopenedRemote.map(({ session }) => session.id)).toEqual(["mine"]);
  await view.unmount();
});

it("lists the projects of open remote tabs off the rail once each", async () => {
  const other = "remote://env/home/me/other";
  const view = await mount(
    [newSession("claude", project), newSession("claude", other), newSession("claude", "C:/local")],
    [{ path: project }],
  );
  // A hidden tab of a project off the rail still gets its machine's list.
  expect(railProjects.last).toEqual([project, other]);
  // So does a local one, and chats without a project are listed whatever is open.
  expect(railProjects.local).toEqual(["C:/local", "~"]);
  expect(railProjects.projectless).toBe(true);
  await view.unmount();
});

it("keeps the session a shell is creating off the rail until the create ends", async () => {
  const shell = newSession("claude", project);
  const view = await mount([shell]);
  let intent!: ReturnType<typeof beginRemoteCreate>;
  await act(async () => {
    intent = beginRemoteCreate(shell.id, project, "env", ["known"]);
  });
  expect(view.result().unopenedRemote.map(({ session }) => session.id)).toEqual(["known"]);
  await act(async () => {
    rememberRemoteSession(shell.id, "mine");
    endRemoteCreate(shell.id, intent);
  });
  expect(view.result().unopenedRemote.map(({ session }) => session.id)).toEqual(["known"]);
  await view.unmount();
});

it("skips rail projects and projectless lists when includeRail is false (detached window)", async () => {
  const view = await mount(
    [newSession("claude", "C:/open-only")],
    [{ path: project }, { path: "C:/rail-only-1" }, { path: "C:/rail-only-2" }],
    false,
  );
  expect(railProjects.last).toEqual([]);
  expect(railProjects.local).toEqual(["C:/open-only"]);
  expect(railProjects.projectless).toBe(false);
  await view.unmount();
});

it("follows chats without a project in a detached window that has one open", async () => {
  const view = await mount([newSession("claude", "~")], [{ path: "C:/rail-only" }], false);
  expect(railProjects.local).toEqual(["~"]);
  await view.unmount();
});
