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
import {
  dropTranscriptJump,
  peekTranscriptJump,
} from "../../../features/sessions/model/transcriptJump";
import { toast } from "../../../shared/ui/ToastRegion";
import { useBranchSession, type BranchSessionDeps } from "./useBranchSession";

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
  const openSession = vi.fn<BranchSessionDeps["openSession"]>(async (id, options) => {
    options?.onShown?.(id);
    return true;
  });
  const openRemoteSession = vi.fn<BranchSessionDeps["openRemoteSession"]>(async () => true);
  let api!: ReturnType<typeof useBranchSession>;
  function Probe() {
    api = useBranchSession({ sessionsRef, openSessionBeside, openSession, openRemoteSession });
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
    openRemoteSession,
    requests,
    start: () => act(async () => api.onBranchFromReply(source.id, turn)),
  };
}
const lastToast = () => show.mock.calls.at(-1)![0];

/** The block that the chat will go to. Ends the jump, so no other test sees it. */
const takeJump = (sessionId: string) => {
  const jump = peekTranscriptJump(sessionId);
  if (jump) dropTranscriptJump(jump.token);
  return jump?.loadedOnly && jump.blockId;
};

it("opens the window's own tab for a source that the link names by its Host id, at the reply", async () => {
  const { api, source, openSession, openRemoteSession } = await setup();
  rememberRemoteSession(source.id, "host-chat");
  rememberRemoteSession("closed-tab", "host-closed");

  for (const id of ["host-chat", "host-closed", "host-only"])
    await api.onOpenBranchSource(id, `reply-of-${id}`);
  expect(openSession.mock.calls.map(([id]) => id)).toEqual([source.id, "closed-tab", "host-only"]);
  expect(openRemoteSession).not.toHaveBeenCalled();
  expect(takeJump(source.id)).toBe("reply-of-host-chat");
  expect(takeJump("closed-tab")).toBe("reply-of-host-closed");
  expect(takeJump("host-only")).toBe("reply-of-host-only");
  expect(show).not.toHaveBeenCalled();
});

it("opens a closed source that another computer listed, in its new tab", async () => {
  const { api, sessionsRef, openSession, openRemoteSession } = await setup();
  const project = "remote://environment/shop";
  localStorage.setItem(
    `bycoda.remote-history.v2:${project}`,
    JSON.stringify([{ id: "host-closed" }]),
  );
  sessionsRef.current = [...sessionsRef.current, newSession("claude", project)];
  rememberRemoteSession("closed-tab", "host-closed");
  openRemoteSession.mockImplementation(async (_project, _id, options) => {
    rememberRemoteSession("new-tab", "host-closed");
    options?.onShown?.("new-tab");
    return true;
  });

  await api.onOpenBranchSource("host-closed", "reply");
  expect(openRemoteSession).toHaveBeenCalledExactlyOnceWith(project, "host-closed", {
    onShown: expect.any(Function),
  });
  expect(openSession).not.toHaveBeenCalled();
  expect(takeJump("new-tab")).toBe("reply");
});

it("leaves no scroll request when another window shows the source, so opening it later stays still", async () => {
  const { api, sessionsRef, openSession } = await setup();
  const source = newSession("claude", "/shop");
  openSession.mockImplementationOnce(async () => {
    // The open reads the chat before it finds that another window has it.
    sessionsRef.current = [...sessionsRef.current, source];
    return true;
  });
  await api.onOpenBranchSource(source.id, "reply");
  expect(takeJump(source.id)).toBeUndefined();
  // Opened here later, without the link.
  await openSession(source.id);
  expect(takeJump(source.id)).toBeUndefined();

  await api.onOpenBranchSource(source.id, "reply");
  expect(takeJump(source.id)).toBe("reply");
});

it("says that a source is not available, and nothing when a newer click replaced this one", async () => {
  const { api, openSession } = await setup();
  openSession.mockResolvedValueOnce(false);
  await api.onOpenBranchSource("replaced", "reply");
  expect(show).not.toHaveBeenCalled();

  openSession.mockImplementationOnce(async (_id, options) => {
    options?.onUnavailable?.();
    return false;
  });
  await api.onOpenBranchSource("deleted", "reply");
  expect(show).toHaveBeenCalledOnce();
  expect(lastToast()).toMatchObject({
    tone: "warning",
    message: expect.stringContaining("The source chat isn't available here."),
  });

  openSession.mockRejectedValueOnce(new Error("The Host stopped."));
  await api.onOpenBranchSource("failed", "reply");
  expect(lastToast()).toMatchObject({ tone: "danger", detail: "The Host stopped." });
  for (const id of ["replaced", "deleted", "failed"]) expect(takeJump(id)).toBeUndefined();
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
