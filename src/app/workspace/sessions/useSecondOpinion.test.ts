// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from "vitest";
import { remotePendingWorktree } from "../../../features/connections/model/connections";
import type { SessionContext } from "../../../features/connections/model/contextPreview";
import { draftTarget } from "../../../features/connections/model/draftTarget";
import { registerRemoteSessionActions } from "../../../features/connections/model/remoteSessionActions";
import { newSession, type Block, type Session } from "../../../features/sessions/model/session";
import { newTab } from "../../../features/workspace/model/layout";
import { toast } from "../../../shared/ui/ToastRegion";
import { secondOpinionSession, sessionFromContext } from "./handoffSession";
import { useSecondOpinion, type SecondOpinionDeps } from "./useSecondOpinion";

const target = { harness: "codex" as const, model: "codex:test", modelSettings: {} };
// The pane holds only the latest part of the chat, so the turn has no request of its own.
const turn: Block[] = [{ id: "reply", role: "assistant", text: "Filters added." }];
const secondOpinion = { from: "claude" as const, to: "codex" as const, files: 1 };
const context = {
  preview: {
    contextText: "Give a second opinion on the shop filters.",
    runtimeMode: "supervised",
    secondOpinion,
  },
  source: { sessionId: "host-chat", blockId: "reply", title: "Shop filters" },
  checkout: { cwd: "/shop-filters", branch: "filters" },
} as unknown as SessionContext;

let cleanup: (() => unknown)[] = [];
let show: MockInstance<typeof toast.show>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  show = vi.spyOn(toast, "show").mockReturnValue("second-opinion");
  vi.spyOn(toast, "dismiss").mockReturnValue(undefined);
});
afterEach(async () => {
  for (const run of cleanup.reverse()) await run();
  cleanup = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function setup(
  submitWhenOpen: SecondOpinionDeps["submitWhenOpen"],
  sessionContext: () => Promise<SessionContext> = async () => context,
  source = newSession("claude", "/shop"),
) {
  const prepare = vi.fn(sessionContext);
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
      sessionContext: prepare,
    }),
  );
  const tab = newTab(source.id);
  const sessionsRef = { current: [source] as Session[] };
  let api!: ReturnType<typeof useSecondOpinion>;
  function Probe() {
    api = useSecondOpinion({
      sessionsRef,
      setSessions: vi.fn(),
      tabsRef: { current: [tab] },
      setTabs: vi.fn(),
      activeTabIdRef: { current: tab.id },
      setActiveTabId: vi.fn(),
      setProjectTerminalFocused: vi.fn(),
      setComposerFocused: vi.fn(),
      appendTab: vi.fn(),
      submitWhenOpen,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  cleanup.push(() => act(async () => root.unmount()));
  return {
    prepare,
    sessionsRef,
    opened: () => sessionsRef.current.slice(1),
    // Not awaited: one test answers for the Host only after the start.
    start: () => act(async () => void api.onSecondOpinion(source.id, target, turn)),
  };
}

const lastToast = () => show.mock.calls.at(-1)![0];
const retry = () => act(async () => lastToast().action!.onClick());

it("opens the reviewer first, then sends the Host's request once", async () => {
  let openWhenSent: string[] = [];
  const submit = vi.fn<SecondOpinionDeps["submitWhenOpen"]>(async () => {
    openWhenSent = opened().map((session) => session.id);
    return true;
  });
  const { opened, prepare, start } = await setup(submit);
  await start();
  expect(prepare).toHaveBeenCalledExactlyOnceWith({ mode: "secondOpinion", target, turn });
  const [session] = opened();
  expect(session).toMatchObject({ harness: "codex", branch: "filters" });
  expect(session.title).toContain("Second opinion");
  expect(remotePendingWorktree(session.id)).toBe("/shop-filters");
  expect(openWhenSent).toEqual([session.id]);
  const saved = draftTarget(session.id);
  expect(saved).toMatchObject({ harness: "codex", model: session.model, chosen: "model" });
  expect(saved).not.toHaveProperty("account");
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    session.id,
    context.preview.contextText,
    [],
    expect.objectContaining({
      secondOpinion: { ...secondOpinion, model: session.model, source: context.source },
    }),
  );
  expect(show.mock.calls.every(([options]) => options.tone === "info")).toBe(true);
});

it("names the new chat's model when the target's id changes", () => {
  const alias = { harness: "claude" as const, model: "opus", modelSettings: {} };
  const { session, secondOpinion: sent } = secondOpinionSession(
    newSession("codex", "/shop"),
    alias,
    context,
  );
  expect(session.model).not.toBe(alias.model);
  expect(sent.model).toBe(session.model);
});

it("leaves the helpers open unless the target chose any, also for the source's own model", () => {
  const source = newSession("claude", "/shop");
  const saved = (modelSettings: Record<string, string>, from: Session = source) =>
    draftTarget(sessionFromContext(from, { ...target, modelSettings }, context).id);
  expect(saved({})).toMatchObject({ helpersOpen: true });
  // The menu never copies the source's settings, so the same model needs them too.
  expect(saved({}, { ...source, harness: "codex", model: target.model })).toMatchObject({
    helpersOpen: true,
  });
  const choices: Record<string, string>[] = [
    { crossAdvisor: "null" },
    { crossSubagents: "[]" },
    { advisor: "off" },
  ];
  for (const choice of choices) expect(saved(choice)).not.toHaveProperty("helpersOpen");
});

it("never shares a managed workspace or needs a project", async () => {
  const submit = vi.fn<SecondOpinionDeps["submitWhenOpen"]>(async () => true);
  const source = { ...newSession("claude", "~"), worktreeCwd: "/managed" };
  const { opened, start } = await setup(
    submit,
    async () => ({ ...context, checkout: undefined }),
    source,
  );
  await start();
  expect(opened()[0]).toMatchObject({ cwd: "~" });
  expect(opened()[0].worktreeCwd).toBeUndefined();
  expect(remotePendingWorktree(opened()[0].id)).toBeFalsy();
  expect(submit).toHaveBeenCalledOnce();
});

it("opens and sends nothing after Cancel, even when the request still arrives", async () => {
  let finish!: (value: SessionContext) => void;
  const submit = vi.fn<SecondOpinionDeps["submitWhenOpen"]>(async () => true);
  const { opened, start } = await setup(submit, () => new Promise((done) => (finish = done)));
  await start();
  expect(lastToast()).toMatchObject({ tone: "info", action: { label: "Cancel" } });
  lastToast().action!.onClick();
  await act(async () => finish(context));
  expect(opened()).toEqual([]);
  expect(submit).not.toHaveBeenCalled();
});

it("says why the Host refused, and Retry asks it again", async () => {
  const submit = vi.fn<SecondOpinionDeps["submitWhenOpen"]>(async () => true);
  let calls = 0;
  const { opened, start } = await setup(submit, async () => {
    if (!calls++) throw new Error("The source conversation changed.");
    return context;
  });
  await start();
  expect(opened()).toEqual([]);
  expect(lastToast()).toMatchObject({
    tone: "danger",
    detail: "The source conversation changed.",
    action: { label: "Retry" },
  });
  await retry();
  expect(opened()).toHaveLength(1);
  expect(submit).toHaveBeenCalledOnce();
});

it("keeps a message that was not sent, and Retry sends the same one once", async () => {
  const submit = vi
    .fn<SecondOpinionDeps["submitWhenOpen"]>()
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true);
  const { opened, prepare, start } = await setup(submit);
  await start();
  const kept = lastToast();
  expect(kept).toMatchObject({ tone: "danger", durationMs: null, action: { label: "Retry" } });
  await retry();
  await act(async () => kept.action!.onClick());
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit.mock.calls[1].slice(0, 3)).toEqual(submit.mock.calls[0].slice(0, 3));
  expect(submit.mock.calls[1][3]).toMatchObject({
    secondOpinion: submit.mock.calls[0][3]!.secondOpinion,
  });
  expect(opened()).toHaveLength(1);
  expect(prepare).toHaveBeenCalledOnce();
});

it("takes the message back when the pane could not send it later", async () => {
  const submit = vi.fn<SecondOpinionDeps["submitWhenOpen"]>(async () => true);
  const { start } = await setup(submit);
  await start();
  expect(submit.mock.calls[0][3]!.onSendRejected!()).toBe(true);
  expect(lastToast()).toMatchObject({ tone: "danger", action: { label: "Retry" } });
  await retry();
  expect(submit).toHaveBeenCalledTimes(2);
});

it("starts over when the refused conversation was closed", async () => {
  const submit = vi
    .fn<SecondOpinionDeps["submitWhenOpen"]>()
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true);
  const { opened, prepare, sessionsRef, start } = await setup(submit);
  await start();
  const [closed] = opened();
  sessionsRef.current = sessionsRef.current.filter((session) => session.id !== closed.id);
  await retry();
  expect(prepare).toHaveBeenCalledTimes(2);
  expect(submit.mock.calls[1][0]).toBe(opened()[0].id);
  expect(opened()[0].id).not.toBe(closed.id);
});

it("offers no Retry when the message may have been sent", async () => {
  const submit = vi.fn<SecondOpinionDeps["submitWhenOpen"]>(async () => {
    throw new Error("Connection lost");
  });
  const { start } = await setup(submit);
  await start();
  expect(lastToast()).toMatchObject({ tone: "danger", detail: "Connection lost" });
  expect(lastToast().action).toBeUndefined();
  expect(submit).toHaveBeenCalledOnce();
});
