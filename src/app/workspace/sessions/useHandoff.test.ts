// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from "vitest";
import { remotePendingWorktree } from "../../../features/connections/model/connections";
import type { SessionContext } from "../../../features/connections/model/contextPreview";
import { draftTarget } from "../../../features/connections/model/draftTarget";
import { registerRemoteSessionActions } from "../../../features/connections/model/remoteSessionActions";
import { newSession, type Block, type Session } from "../../../features/sessions/model/session";
import { toast } from "../../../shared/ui/ToastRegion";
import { useHandoff } from "./useHandoff";

const target = { harness: "codex" as const, model: "codex:test", modelSettings: {} };
const turn: Block[] = [{ id: "reply", role: "assistant", text: "Search works." }];
const context = {
  preview: {
    sourceProvider: "claude",
    contextText: "Search works; the shop filters are left.",
    request: "Finish the shop filters",
    files: ["src/search.ts"],
    runtimeMode: "supervised",
  },
  source: { sessionId: "host-chat", blockId: "reply", title: "Shop search" },
  checkout: { cwd: "/shop-filters", branch: "filters" },
} as unknown as SessionContext;

let cleanup: (() => unknown)[] = [];
let show: MockInstance<typeof toast.show>;
let dismiss: MockInstance<typeof toast.dismiss>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  show = vi.spyOn(toast, "show").mockReturnValue("handoff");
  dismiss = vi.spyOn(toast, "dismiss").mockReturnValue(undefined);
});
afterEach(async () => {
  for (const run of cleanup) await run();
  cleanup = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function setup(sessionContext: () => Promise<SessionContext>) {
  const source = newSession("claude", "/shop");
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
      sessionContext,
    }),
  );
  const sessionsRef = { current: [source] };
  const openSessionBeside = vi.fn<(id: string, session: Session, ...rest: unknown[]) => void>();
  let api!: ReturnType<typeof useHandoff>;
  function Probe() {
    api = useHandoff({ sessionsRef, openSessionBeside });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  cleanup.push(() => act(async () => root.unmount()));
  return {
    sessionsRef,
    openSessionBeside,
    // Not awaited: some tests answer for the Host only after the start.
    start: () => act(async () => void api.onHandoff(source.id, target, turn)),
    source,
  };
}

const lastToast = () => show.mock.calls.at(-1)![0];

it("opens the target with the Host's summary in the source's checkout", async () => {
  const { openSessionBeside, start, source } = await setup(async () => context);
  await start();
  expect(openSessionBeside).toHaveBeenCalledOnce();
  const [sourceId, opened, cwd, focus] = openSessionBeside.mock.calls[0];
  expect([sourceId, cwd, focus]).toEqual([source.id, "/shop", true]);
  expect(opened).toMatchObject({
    harness: "codex",
    branch: "filters",
    handoffCard: {
      from: "claude",
      to: "codex",
      brief: context.preview.contextText,
      request: "Finish the shop filters",
      files: 1,
      source: context.source,
    },
  });
  expect(opened.title).toContain("Shop search");
  expect(remotePendingWorktree(opened.id)).toBe("/shop-filters");
  // Nobody chose an account or helpers, so the place it runs in gives it both.
  expect(draftTarget(opened.id)).toEqual({
    harness: "codex",
    model: opened.model,
    settings: opened.modelSettings,
    mode: "supervised",
    chosen: "model",
    helpersOpen: true,
  });
  expect(dismiss).toHaveBeenCalledOnce();
});

it("opens nothing after Cancel, even when the summary still arrives", async () => {
  let finish!: (value: SessionContext) => void;
  const { openSessionBeside, start } = await setup(
    () => new Promise((resolve) => (finish = resolve)),
  );
  await start();
  expect(lastToast()).toMatchObject({ tone: "info", action: { label: "Cancel" } });
  lastToast().action!.onClick();
  await act(async () => finish(context));
  expect(openSessionBeside).not.toHaveBeenCalled();
});

it("shows why it failed, and Retry asks the Host again", async () => {
  const sessionContext = vi
    .fn<() => Promise<SessionContext>>()
    .mockRejectedValueOnce(new Error("The source conversation changed."))
    .mockResolvedValueOnce(context);
  const { openSessionBeside, start } = await setup(sessionContext);
  await start();
  expect(openSessionBeside).not.toHaveBeenCalled();
  expect(lastToast()).toMatchObject({
    tone: "danger",
    detail: "The source conversation changed.",
    action: { label: "Retry" },
  });
  await act(async () => lastToast().action!.onClick());
  expect(sessionContext).toHaveBeenCalledTimes(2);
  expect(openSessionBeside).toHaveBeenCalledOnce();
});

it("opens nothing when the source closed while its summary was prepared", async () => {
  let finish!: (value: SessionContext) => void;
  const { openSessionBeside, sessionsRef, start } = await setup(
    () => new Promise((resolve) => (finish = resolve)),
  );
  await start();
  sessionsRef.current = [];
  await act(async () => finish(context));
  expect(openSessionBeside).not.toHaveBeenCalled();
});
