// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { buildCiRepairRequest } from "../../../features/inbox/model/ciRepair";
import { getCiRepairs } from "../../../features/inbox/model/ciRepairTracking";
import type { InboxItem } from "../../../features/inbox/model/githubTasks";
import { newSession, type Session } from "../../../features/sessions/model/session";

const host = vi.hoisted(() => ({
  direct: vi.fn(),
  find: vi.fn(),
  send: vi.fn(),
  watch: vi.fn(),
  show: vi.fn(),
  rows: new Map<string, unknown>(),
}));
vi.mock("../../../features/connections/public/localHost", async (original) => ({
  ...(await original<typeof import("../../../features/connections/public/localHost")>()),
  localHostSessionRow: (id: string) => host.rows.get(id),
  refreshLocalHostSessions: async () => {},
  whenLocalHostIndexed: async () => {},
}));
vi.mock("../control/messageWithoutPane", () => ({
  goesWithoutPane: host.direct,
  sendWithoutPane: host.send,
}));
vi.mock("../control/startedChat", () => ({ findStartedChat: host.find }));
vi.mock("../../../features/connections/model/turnEnds", () => ({ watchTurnEnd: host.watch }));
vi.mock("../../../shared/ui/ToastRegion", async (original) => ({
  ...(await original<typeof import("../../../shared/ui/ToastRegion")>()),
  toast: { show: host.show, dismiss: vi.fn() },
}));

import { appRequestCommandId } from "../../../shared/lib/id/appRequestId";
import { AppRequestUnknownError } from "../control/appRequest";
import { getSession } from "../../../features/sessions/data/sessionStore";
import { useRepairChecks, type RepairChecksDeps } from "./useRepairChecks";

const request = buildCiRepairRequest({
  repo: "acme/shop",
  number: 42,
  headOid: "old-sha",
  evidence: [
    {
      name: "tests",
      workflow: "CI",
      state: "fail",
      url: "https://github.com/acme/shop/actions/runs/1/job/2",
      startedAt: null,
      completedAt: null,
    },
  ],
});
const item = { projectPath: "/shop", number: 42, title: "Add filters" } as InboxItem;
const shown = () => host.show.mock.lastCall![0];
const isTracked = (id: string) => getCiRepairs().some((entry) => entry.sessionId === id);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host.direct.mockReset().mockResolvedValue(true);
  host.find.mockReset().mockImplementation(async (session: Session) => ({
    machineId: "local",
    environmentId: "home",
    sessionId: session.id,
  }));
  host.send.mockReset().mockResolvedValue({ requestId: "request", earlier: false });
  host.watch.mockReset();
  host.show.mockReset();
});

async function setup(submit: RepairChecksDeps["submitWhenOpen"], chat: Session | null = null) {
  const order: string[] = [];
  const deps: RepairChecksDeps = {
    ensureOpenSession: vi.fn(async () => chat),
    submitWhenOpen: async (...args) => {
      order.push("send");
      return submit(...args);
    },
    onSelectHistorySession: vi.fn(async () => void order.push("open")),
    sessionDefaults: undefined,
    sessionsRef: { current: [] as Session[] },
    setSessions: vi.fn(),
    setInboxViewOpen: vi.fn(),
    setNotesViewOpen: vi.fn(),
    setSearchViewOpen: vi.fn(),
    setSidebarTab: vi.fn(),
  };
  let repair!: ReturnType<typeof useRepairChecks>["onRepairChecks"];
  function Probe() {
    repair = useRepairChecks(deps).onRepairChecks;
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  return { order, deps, start: () => repair(item, request, chat?.id) };
}

it("opens the chat, sends the evidence with the short message and tracks the turn", async () => {
  const submit = vi.fn<RepairChecksDeps["submitWhenOpen"]>(async () => true);
  const { start, order, deps } = await setup(submit);
  await start();
  expect(order).toEqual(["open", "send"]);
  const [sessionId, text, files, options] = submit.mock.calls[0]!;
  expect(sessionId).toBe(deps.sessionsRef.current[0]!.id);
  expect([text, files]).toEqual([request.text, []]);
  expect(options).toMatchObject({ ciContext: request.prompt, noteCard: undefined });
  const tracked = () => getCiRepairs().find((entry) => entry.sessionId === sessionId);
  expect(tracked()).toMatchObject({ phase: "running" });
  options!.onTurnEnded!("failed");
  expect(tracked()).toMatchObject({ phase: "failed" });
  expect(host.show).not.toHaveBeenCalled();
});

it("shows why the pane refused, and Retry uses the same empty chat", async () => {
  const submit = vi.fn<RepairChecksDeps["submitWhenOpen"]>(async () => true);
  submit.mockImplementationOnce(async (_id, _text, _files, options) => {
    options!.onRefused!("A rewind is in progress.");
    return false;
  });
  const { start, deps } = await setup(submit);
  await start();
  const chat = deps.sessionsRef.current[0]!;
  expect(isTracked(chat.id)).toBe(false);
  expect(shown()).toMatchObject({
    tone: "danger",
    message: expect.stringContaining("A rewind is in progress."),
    action: { label: "Retry" },
  });
  // A refused send leaves its notice in the chat.
  deps.sessionsRef.current = [
    {
      ...chat,
      blocks: [{ id: "notice", role: "system", text: "A rewind is in progress.", notice: "info" }],
    },
  ];
  shown().action.onClick();
  await vi.waitFor(() => expect(isTracked(chat.id)).toBe(true));
  expect(submit.mock.calls.map(([id]) => id)).toEqual([chat.id, chat.id]);
  expect(deps.sessionsRef.current).toHaveLength(1);
});

it("opens a new chat when the first one is no longer empty", async () => {
  const submit = vi.fn<RepairChecksDeps["submitWhenOpen"]>(async () => false);
  const { start, deps } = await setup(submit);
  await start();
  deps.sessionsRef.current = [
    { ...deps.sessionsRef.current[0]!, blocks: [{ id: "own", role: "user", text: "Hello" }] },
  ];
  await start();
  expect(deps.sessionsRef.current).toHaveLength(2);
});

it("only offers to open the chat when the pane may have taken the message", async () => {
  const submit = vi.fn<RepairChecksDeps["submitWhenOpen"]>(async () => {
    throw new Error("Connection lost");
  });
  const { start, order } = await setup(submit);
  await start();
  expect(shown()).toMatchObject({ tone: "warning", action: { label: "Open conversation" } });
  shown().action.onClick();
  await vi.waitFor(() => expect(order).toEqual(["open", "send", "open"]));
  expect(submit).toHaveBeenCalledOnce();
});

it("starts one repair for two overlapping requests", async () => {
  const submit = vi.fn<RepairChecksDeps["submitWhenOpen"]>(async () => true);
  const { start, deps } = await setup(submit);
  await Promise.all([start(), start()]);
  expect(submit).toHaveBeenCalledOnce();
  expect(deps.sessionsRef.current).toHaveLength(1);
});

it("sends to a sleeping or closed chat first, then opens it and follows the turn", async () => {
  const chat = newSession("codex", "/shop");
  const submit = vi.fn<RepairChecksDeps["submitWhenOpen"]>(async () => true);
  const { start, order } = await setup(submit, chat);
  host.send.mockImplementation(async () => {
    order.push("host");
    return { requestId: "request", earlier: false };
  });
  await start();
  expect(order).toEqual(["host", "open"]);
  expect(submit).not.toHaveBeenCalled();
  expect(host.send.mock.calls[0][0]).toMatchObject({
    session: chat,
    text: request.text,
    ciContext: request.prompt,
    occasion: JSON.stringify(request.target),
  });
  const tracked = () => getCiRepairs().find((entry) => entry.sessionId === chat.id);
  expect(tracked()).toMatchObject({ phase: "running" });
  const watched = host.watch.mock.calls[0][0];
  expect(watched).toMatchObject({
    machineId: "local",
    environmentId: "home",
    commandId: await appRequestCommandId(chat.id, "request"),
  });
  watched.onEnded("completed");
  expect(tracked()).toMatchObject({ phase: "completed" });
});

it("repairs in a closed worktree chat, and refuses another project's chat", async () => {
  // Like the Host's list: the row has the project folder, its summary the chat's own folder.
  const add = (id: string, cwd: string, summary: { cwd: string; worktreeCwd?: string }) =>
    host.rows.set(id, {
      projectId: cwd,
      cwd,
      summary: { id, title: id, harness: "codex", model: "codex:test", ...summary },
    });
  add("named", "/shop", { cwd: "/shop-wt/a", worktreeCwd: "/shop-wt/a" });
  add("plain", "/shop", { cwd: "/shop-wt/b" });
  add("other", "/bakery", { cwd: "/bakery-wt/a", worktreeCwd: "/bakery-wt/a" });
  add("inside", "/bakery", { cwd: "/shop" });
  for (const [id, worktreeCwd] of [
    ["named", "/shop-wt/a"],
    ["plain", "/shop-wt/b"],
  ]) {
    const { start } = await setup(async () => true, await getSession(id));
    await start();
    expect(host.send.mock.lastCall![0].session).toMatchObject({ id, cwd: "/shop", worktreeCwd });
    expect(isTracked(id)).toBe(true);
  }
  for (const id of ["other", "inside"]) {
    const { start } = await setup(async () => true, await getSession(id));
    await expect(start()).rejects.toThrow("Choose a chat from this project.");
  }
  expect(host.send).toHaveBeenCalledTimes(2);
});

it("says why a chat without a pane did not take the repair, and Retry sends it there", async () => {
  const chat = newSession("codex", "/shop");
  const { start, order } = await setup(async () => true, chat);
  host.send.mockRejectedValueOnce(new Error("Session is busy or has an unsent draft."));
  await start();
  expect(order).toEqual([]);
  expect(isTracked(chat.id)).toBe(false);
  expect(shown()).toMatchObject({
    message: expect.stringContaining("unsent draft"),
    action: { label: "Retry" },
  });
  shown().action.onClick();
  await vi.waitFor(() => expect(isTracked(chat.id)).toBe(true));
  expect(order).toEqual(["open"]);
});

it("never offers Retry or uses the pane after an unknown outcome", async () => {
  const chat = newSession("codex", "/shop");
  const submit = vi.fn<RepairChecksDeps["submitWhenOpen"]>(async () => true);
  const { start } = await setup(submit, chat);
  host.send.mockRejectedValueOnce(new AppRequestUnknownError());
  await start();
  expect(shown()).toMatchObject({ tone: "warning", action: { label: "Open conversation" } });
  // A later refusal does not settle the first attempt.
  host.send.mockRejectedValueOnce(new Error("Session is busy."));
  await start();
  expect(shown()).toMatchObject({ tone: "warning", action: { label: "Open conversation" } });
  host.find.mockResolvedValueOnce(undefined);
  await start();
  expect(shown()).toMatchObject({ tone: "warning", action: { label: "Open conversation" } });
  expect(submit).not.toHaveBeenCalled();
  expect(isTracked(chat.id)).toBe(false);
});

it("says when only the earlier repair was sent, and follows that one", async () => {
  const chat = newSession("codex", "/shop");
  const { start } = await setup(async () => true, chat);
  host.send.mockRejectedValueOnce(new AppRequestUnknownError());
  await start();
  host.send.mockResolvedValueOnce({ requestId: "request", earlier: true });
  await start();
  expect(shown()).toMatchObject({
    tone: "info",
    title: "The earlier CI repair was already sent, so no new one was started.",
  });
  expect(host.watch).toHaveBeenCalledOnce();
  expect(isTracked(chat.id)).toBe(true);
});

it("keeps sending to the pane of an open chat", async () => {
  host.direct.mockResolvedValue(false);
  const submit = vi.fn<RepairChecksDeps["submitWhenOpen"]>(async () => true);
  const { start, order } = await setup(submit, newSession("codex", "/shop"));
  await start();
  expect(order).toEqual(["open", "send"]);
  expect(host.send).not.toHaveBeenCalled();
});
