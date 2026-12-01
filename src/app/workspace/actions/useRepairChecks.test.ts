// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { buildCiRepairRequest } from "../../../features/inbox/model/ciRepair";
import { getCiRepairs } from "../../../features/inbox/model/ciRepairTracking";
import type { InboxItem } from "../../../features/inbox/model/githubTasks";
import { newSession, type Session } from "../../../features/sessions/model/session";

const host = vi.hoisted(() => ({ direct: vi.fn(), send: vi.fn(), watch: vi.fn() }));
vi.mock("../control/messageWithoutPane", () => ({
  goesWithoutPane: host.direct,
  sendWithoutPane: host.send,
}));
vi.mock("../control/requestedTurn", () => ({ watchRequestedTurn: host.watch }));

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

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host.direct.mockReset().mockResolvedValue(true);
  host.send.mockReset().mockResolvedValue("request");
  host.watch.mockReset();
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
});

it("keeps no repair when the chat does not take the message", async () => {
  const { start, deps } = await setup(async () => false);
  await expect(start()).rejects.toThrow("Could not start this fix");
  const { id } = deps.sessionsRef.current[0]!;
  expect(getCiRepairs().some((entry) => entry.sessionId === id)).toBe(false);
});

it("sends to a sleeping or closed chat first, then opens it and follows the turn", async () => {
  const chat = newSession("codex", "/shop");
  const submit = vi.fn<RepairChecksDeps["submitWhenOpen"]>(async () => true);
  const { start, order } = await setup(submit, chat);
  host.send.mockImplementation(async () => {
    order.push("host");
    return "request";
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
  host.watch.mock.calls[0][2]("completed");
  expect(tracked()).toMatchObject({ phase: "completed" });
});

it("says why a chat without a pane did not take the repair, and tracks nothing", async () => {
  const chat = newSession("codex", "/shop");
  const { start, order } = await setup(async () => true, chat);
  host.send.mockRejectedValue(new Error("Session is busy or has an unsent draft."));
  await expect(start()).rejects.toThrow("unsent draft");
  expect(order).toEqual([]);
  expect(getCiRepairs().some((entry) => entry.sessionId === chat.id)).toBe(false);
});

it("keeps sending to the pane of an open chat", async () => {
  host.direct.mockResolvedValue(false);
  const submit = vi.fn<RepairChecksDeps["submitWhenOpen"]>(async () => true);
  const { start, order } = await setup(submit, newSession("codex", "/shop"));
  await start();
  expect(order).toEqual(["open", "send"]);
  expect(host.send).not.toHaveBeenCalled();
});
