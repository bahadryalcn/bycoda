// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Session } from "../../sessions/model/session";
import { useApprovalDecisionContext } from "../../sessions/ui/ApprovalDecisionContext";
import { DelegatedSessionRequests } from "./DelegatedSessionRequests";
import { getSessions, resetSessionsStore } from "../../sessions/model/sessionsStore";
import type { HostSession } from "../model/protocol";

const state = vi.hoisted(() => ({
  remote: {} as Record<string, unknown>,
  shell: undefined as unknown,
  publish: undefined as ((id: string, snapshot?: HostSession) => void) | undefined,
  approve: vi.fn(),
  answer: vi.fn(),
  machines: [{ id: "machine", environmentId: "env" }],
  composer: undefined as Record<string, unknown> | undefined,
}));
vi.mock("../../sessions/ui/SubagentMessageForm", () => ({
  SubagentChatComposer: (props: Record<string, unknown>) => {
    state.composer = props;
    return createElement("div", { "data-child-composer": "" });
  },
}));
vi.mock("../model/connections", () => ({
  useRemoteMachines: () => ({ machines: state.machines, loaded: true }),
  remoteSessionFor: () => "child",
}));
vi.mock("../model/remoteProjects", () => ({ remoteProjectFor: () => ({ environmentId: "env" }) }));
vi.mock("../model/sessionExecutionBinding", () => ({
  hostSessionBinding: () => undefined,
  hostExecutionProject: () => undefined,
}));
vi.mock("./RemoteSession", () => ({
  RemoteSession: (props: {
    shell: unknown;
    onSnapshot?: typeof state.publish;
    render: (value: unknown) => unknown;
  }) => {
    state.shell = props.shell;
    state.publish = props.onSnapshot;
    return props.render(state.remote);
  },
}));
vi.mock("../../sessions/ui/AgentTranscriptActivity", () => ({
  ActivityRow: (props: { block: { id: string } }) => {
    const context = useApprovalDecisionContext();
    return createElement(
      "button",
      {
        onClick: () =>
          context?.dispatch(context.session.id, 11, "allow", { requestId: 11 } as never),
      },
      props.block.id,
    );
  },
}));
vi.mock("../../sessions/ui/ComposerQuestionForm", () => ({
  ComposerQuestionForm: (props: { onReply: (id: number, value: never) => void }) =>
    createElement("button", { onClick: () => props.onReply(7, {} as never) }, "Question"),
}));

it("uses the child's Host owner and removes answered requests", () => {
  const child = { id: "child", cwd: "/project", blocks: [] } as unknown as Session;
  const session = {
    ...child,
    blocks: [{ id: "approval", approval: { requestId: 11 } }],
    pendingQuestion: { requestId: 7, questions: [] },
  };
  state.remote = { session, onApproval: state.approve, onQuestionReply: state.answer };
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(createElement(DelegatedSessionRequests, { child, visible: true })));
  expect(state.shell).toBe(child);
  act(() => container.querySelectorAll("button")[0].click());
  expect(state.approve).toHaveBeenCalledWith("child", 11, "allow", { requestId: 11 });
  act(() => container.querySelectorAll("button")[1].click());
  expect(state.answer).toHaveBeenCalledWith("child", 7, {});
  state.remote = {
    ...state.remote,
    session: { ...session, blocks: [], pendingQuestion: undefined },
  };
  act(() => root.render(createElement(DelegatedSessionRequests, { child, visible: true })));
  expect(container.querySelectorAll("button")).toHaveLength(0);
  act(() => root.unmount());
});

it("loads older replies through the existing child history owner", () => {
  const child = { id: "child", cwd: "/project", blocks: [] } as unknown as Session;
  const load = vi.fn(async () => 2);
  state.remote = {
    session: child,
    onApproval: state.approve,
    onQuestionReply: state.answer,
    remoteHistoryHasMore: true,
    onLoadRemoteHistory: load,
  };
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = () =>
    root.render(createElement(DelegatedSessionRequests, { child, visible: true }));
  try {
    act(render);
    const button = () => container.querySelector("button")!;
    expect(button().textContent).toContain("Load earlier messages");
    act(() => button().click());
    expect(load).toHaveBeenCalledOnce();

    state.remote.remoteHistoryLoading = true;
    act(render);
    expect(button().getAttribute("aria-disabled")).toBe("true");
  } finally {
    act(() => root.unmount());
  }
});

it("places earlier-history controls at the sheet's start instead of beside the composer", () => {
  const child = { id: "child", cwd: "/project", blocks: [] } as unknown as Session;
  state.remote = {
    session: child,
    onApproval: state.approve,
    onQuestionReply: state.answer,
    onSubmit: vi.fn(),
    remoteHistoryHasMore: true,
    remoteHistoryError: "offline",
    onLoadRemoteHistory: vi.fn(async () => 0),
  };
  const container = document.createElement("div");
  const historyTarget = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        createElement(DelegatedSessionRequests, {
          child,
          visible: true,
          composer: { name: "Child" },
          historyTarget,
        }),
      ),
    );
    expect(historyTarget.textContent).toContain("Load earlier messages");
    expect(historyTarget.textContent).toContain("Could not load older messages.");
    expect(container.textContent).not.toContain("Load earlier messages");
    expect(container.querySelector("[data-child-composer]")).not.toBeNull();
  } finally {
    act(() => root.unmount());
  }
});

it("uses the linked child's Host composer authority and keeps the queued input on that child", () => {
  const child = { id: "child", cwd: "/project", blocks: [] } as unknown as Session;
  const ownerSubmit = vi.fn(() => true);
  const steerQueued = vi.fn(() => true);
  const features = { attachments: true, plan: false, draft: false, steer: true };
  const container = document.createElement("div");
  const root = createRoot(container);
  state.remote = {
    session: child,
    onSubmit: ownerSubmit,
    onSteerQueuedMessage: steerQueued,
    remoteFeatures: features,
  };
  state.composer = undefined;
  const render = (visible: boolean) =>
    root.render(
      createElement(DelegatedSessionRequests, {
        child,
        visible,
        composer: { name: "Reviewer", parentSessionId: "parent" },
      }),
    );
  try {
    act(() => render(false));
    expect(state.composer).toBeUndefined();
    act(() => render(true));
    expect(container.querySelector("[data-child-composer]")).not.toBeNull();
    expect(state.composer).toMatchObject({
      session: child,
      parentSessionId: "parent",
      remoteFeatures: features,
    });
    const props = state.composer as unknown as import("react").ComponentProps<
      typeof import("../../sessions/ui/SubagentMessageForm").SubagentChatComposer
    >;
    const options = { followUpBehavior: "queue" } as const;
    props.onSubmit("Later", [], options);
    expect(ownerSubmit).toHaveBeenCalledWith("child", "Later", [], options);
    props.onSteerQueuedMessage?.("queued-message");
    expect(steerQueued).toHaveBeenCalledWith("child", "queued-message");
  } finally {
    act(() => root.unmount());
  }
});

it.each([true, false])(
  "publishes streamed tool steps and the final reply (renderRequests=%s)",
  (renderRequests) => {
    const prompt = { id: "prompt", role: "user", text: "Work" };
    const child = { id: "child", cwd: "/project", blocks: [prompt], modelSettings: {} } as Session;
    state.machines = [{ id: "machine", environmentId: "env" }];
    state.remote = {};
    resetSessionsStore([child]);
    const root = createRoot(document.createElement("div"));
    try {
      act(() =>
        root.render(
          createElement(DelegatedSessionRequests, { child, visible: true, renderRequests }),
        ),
      );
      expect(state.publish).toBeTypeOf("function");
      const tool = { id: "tool", role: "tool", text: "", tool: { name: "Read", input: "file" } };
      const snapshot = {
        revision: 2,
        status: "running",
        session: { ...child, cwd: "/worktree", blocks: [prompt, tool] },
      } as unknown as HostSession;
      act(() => state.publish!("child", snapshot));
      expect(getSessions()[0].blocks).toEqual([prompt, tool]);
      expect(getSessions()[0].cwd).toBe("/project");
      expect(getSessions()[0].continuingElsewhere).toBe(true);
      const reply = { id: "reply", role: "assistant", text: "Done" };
      act(() =>
        state.publish!("child", {
          ...snapshot,
          revision: 3,
          status: "idle",
          session: { ...snapshot.session, blocks: [prompt, tool, reply] },
        } as HostSession),
      );
      expect(getSessions()[0].blocks).toEqual([prompt, tool, reply]);
      expect(getSessions()[0].continuingElsewhere).toBeUndefined();
      act(() => state.publish!("child", undefined));
      expect(getSessions()[0].blocks).toEqual([prompt, tool, reply]);
      act(() =>
        state.publish!("child", {
          ...snapshot,
          session: { ...snapshot.session, id: "another-child", blocks: [] },
        }),
      );
      expect(getSessions()[0].blocks).toEqual([prompt, tool, reply]);
      resetSessionsStore([]);
      act(() => state.publish!("child", snapshot));
      expect(getSessions()).toEqual([]);
    } finally {
      act(() => root.unmount());
      resetSessionsStore([]);
    }
  },
);

it("does not mount a Host owner when machine identity is ambiguous", () => {
  const child = { id: "child", cwd: "/project", blocks: [] } as unknown as Session;
  const container = document.createElement("div");
  const root = createRoot(container);
  state.shell = undefined;
  state.machines = [
    { id: "first", environmentId: "env" },
    { id: "second", environmentId: "env" },
  ];
  act(() => root.render(createElement(DelegatedSessionRequests, { child, visible: true })));
  expect(state.shell).toBeUndefined();
  expect(container.textContent).toContain("unavailable");
  state.machines = [{ id: "first", environmentId: "env" }];
  act(() => root.render(createElement(DelegatedSessionRequests, { child, visible: true })));
  expect(state.shell).toBe(child);
  act(() => root.unmount());
});

it("keeps a background owner's notices out of the parent pane", () => {
  const child = { id: "child", cwd: "/project", blocks: [] } as unknown as Session;
  state.machines = [{ id: "machine", environmentId: "env" }];
  state.remote = {};
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      createElement(DelegatedSessionRequests, { child, visible: true, renderRequests: false }),
    ),
  );
  expect(state.shell).toBe(child);
  expect(container.firstElementChild?.hasAttribute("hidden")).toBe(true);
  act(() => root.unmount());
});
