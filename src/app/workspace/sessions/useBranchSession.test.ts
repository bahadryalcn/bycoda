// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from "vitest";
import type {
  BranchAttempt,
  BranchedChat,
} from "../../../features/connections/model/branchRequest";
import {
  rememberRemoteSession,
  remoteSessionFor,
} from "../../../features/connections/model/connections";
import * as localHost from "../../../features/connections/model/localHostState";
import { registerRemoteSessionActions } from "../../../features/connections/model/remoteSessionActions";
import { newSession, type Block, type Session } from "../../../features/sessions/model/session";
import { toast } from "../../../shared/ui/ToastRegion";
import { useBranchSession } from "./useBranchSession";

const turn: Block[] = [{ id: "reply", role: "assistant", text: "Search works." }];
const chat: BranchedChat = {
  machineId: "machine",
  environmentId: "environment",
  projectId: "shop",
  sessionId: "host-branch",
};

let cleanup: (() => unknown)[] = [];
let show: MockInstance<typeof toast.show>;
let dismiss: MockInstance<typeof toast.dismiss>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  show = vi.spyOn(toast, "show").mockReturnValue("branch");
  dismiss = vi.spyOn(toast, "dismiss").mockReturnValue(undefined);
});
afterEach(async () => {
  for (const run of cleanup) await run();
  cleanup = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function setup(
  branch: () => BranchAttempt = () => ({ run: async () => chat, uncertain: () => false }),
) {
  const source = { ...newSession("claude", "/shop"), title: "Claude · Shop search" };
  const requests = vi.fn(branch);
  cleanup.push(
    registerRemoteSessionActions(source.id, {
      buildPlan: vi.fn(),
      submit: vi.fn(),
      saveDraft: vi.fn(),
      stop: vi.fn(),
      rewind: vi.fn(async () => true),
      compact: vi.fn(() => true),
      approve: vi.fn(),
      answer: vi.fn(),
      branch: requests,
    }),
  );
  const sessionsRef: { current: Session[] } = { current: [source] };
  const openSessionBeside = vi.fn<(id: string, session: Session, ...rest: unknown[]) => void>();
  const openSession = vi.fn();
  let api!: ReturnType<typeof useBranchSession>;
  function Probe() {
    api = useBranchSession({ sessionsRef, openSessionBeside, openSession });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  cleanup.push(() => act(async () => root.unmount()));
  return {
    api,
    source,
    sessionsRef,
    openSessionBeside,
    openSession,
    requests,
    start: () => act(async () => api.onBranchFromReply(source.id, turn)),
  };
}
const lastToast = () => show.mock.calls.at(-1)![0];

it("opens the window's own tab for a source that the link names by its Host id", async () => {
  const { api, source, openSession } = await setup();
  rememberRemoteSession(source.id, "host-chat");
  rememberRemoteSession("closed-tab", "host-closed");

  api.onOpenBranchSource("host-chat");
  api.onOpenBranchSource("host-closed");
  api.onOpenBranchSource("host-only");
  expect(openSession.mock.calls).toEqual([[source.id], ["closed-tab"], ["host-only"]]);
});

it("opens a branch on this computer beside its source, under the Host's id", async () => {
  vi.spyOn(localHost, "localHostIdentity").mockReturnValue({
    machineId: "machine",
    environmentId: "environment",
  });
  const { start, source, openSessionBeside } = await setup();
  await start();
  expect(openSessionBeside).toHaveBeenCalledOnce();
  const [sourceId, opened, cwd, focus] = openSessionBeside.mock.calls[0];
  expect([sourceId, cwd, focus]).toEqual([source.id, "/shop", true]);
  expect(opened).toMatchObject({
    id: "host-branch",
    title: "Claude · ↳ Shop search",
    blocks: [],
    hostBinding: { sessionId: "host-branch", projectId: "shop", created: true },
  });
  expect(remoteSessionFor(opened.id)).toBeUndefined();
  expect(dismiss).toHaveBeenCalledOnce();
});

it("binds a new tab to a branch on a connected Host", async () => {
  const { start, openSessionBeside } = await setup();
  await start();
  const opened = openSessionBeside.mock.calls[0][1];
  expect(opened.id).not.toBe("host-branch");
  expect(opened.hostBinding).toBeUndefined();
  expect(remoteSessionFor(opened.id)).toBe("host-branch");
});

it("shows progress and sends nothing for a second click meanwhile", async () => {
  let finish!: (value: BranchedChat) => void;
  const { start, requests, openSessionBeside, api, source } = await setup(() => ({
    run: () => new Promise((resolve) => (finish = resolve)),
    uncertain: () => false,
  }));
  let first!: Promise<void>;
  await act(async () => {
    first = api.onBranchFromReply(source.id, turn);
  });
  expect(lastToast()).toMatchObject({ tone: "info", message: "Creating a new chat…" });
  await start();
  expect(requests).toHaveBeenCalledOnce();
  await act(async () => {
    finish(chat);
    await first;
  });
  expect(openSessionBeside).toHaveBeenCalledOnce();
});

it("shows a refusal, and Retry makes a new request", async () => {
  let calls = 0;
  const { start, requests, openSessionBeside } = await setup(() => ({
    run: async () => {
      if (++calls === 1) throw new Error("This reply changed.");
      return chat;
    },
    uncertain: () => false,
  }));
  await start();
  expect(openSessionBeside).not.toHaveBeenCalled();
  expect(lastToast()).toMatchObject({
    tone: "danger",
    message: "The new chat could not be created.",
    detail: "This reply changed.",
    action: { label: "Retry" },
  });
  await act(async () => lastToast().action!.onClick());
  expect(requests).toHaveBeenCalledTimes(2);
  expect(openSessionBeside).toHaveBeenCalledOnce();
});

it("continues a request that may have run, also after a new click on the reply", async () => {
  let calls = 0;
  const run = vi.fn(async () => {
    if (++calls < 3) throw new Error("The outcome is unknown.");
    return chat;
  });
  const { start, requests, openSessionBeside } = await setup(() => ({
    run,
    uncertain: () => true,
  }));
  await start();
  await act(async () => lastToast().action!.onClick());
  await start();
  expect(run).toHaveBeenCalledTimes(3);
  expect(requests).toHaveBeenCalledOnce();
  expect(openSessionBeside).toHaveBeenCalledOnce();
});

it("shows a branch that is already open instead of opening it twice", async () => {
  const { start, sessionsRef, openSession, openSessionBeside } = await setup();
  const open = newSession("claude", "/shop");
  rememberRemoteSession(open.id, "host-branch");
  sessionsRef.current = [...sessionsRef.current, open];
  await start();
  expect(openSession).toHaveBeenCalledWith(open.id);
  expect(openSessionBeside).not.toHaveBeenCalled();
});
