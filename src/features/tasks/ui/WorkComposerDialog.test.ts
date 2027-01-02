// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RemoteMachine } from "../../connections/public/protocol";
import { newTaskDraft } from "../model/taskClient";
import {
  newComposerDraft,
  withComposerChoice,
  type WorkComposerDraft,
} from "../model/workComposerDraft";
import { WorkComposerDialog } from "./WorkComposerDialog";

const mocks = vi.hoisted(() => ({
  composeWork: vi.fn(),
  settleComposeAttempt: vi.fn(),
}));

vi.mock("../model/workComposeClient", () => ({
  composeWork: mocks.composeWork,
  settleComposeAttempt: mocks.settleComposeAttempt,
}));
vi.mock("../../automations/public/RepeatTriggerField", () => ({
  useHostCapabilities: () => ({ data: ["work.compose.v1"] }),
}));
vi.mock("../../connections/public/HostModelSource", () => ({
  HostModelSource: ({ children }: { children: unknown }) => children,
}));
vi.mock("./WorkComposer", () => ({
  WorkComposer: ({
    draft,
    onChange,
    onSubmit,
  }: {
    draft: WorkComposerDraft;
    onChange: (next: WorkComposerDraft) => void;
    onSubmit: (next: WorkComposerDraft) => void;
  }) =>
    createElement(
      "div",
      null,
      createElement(
        "button",
        { type: "button", onClick: () => onChange({ ...draft, prompt: `${draft.prompt}!` }) },
        "edit",
      ),
      createElement("button", { type: "button", onClick: () => onSubmit(draft) }, "submit"),
    ),
}));

const machine: RemoteMachine = {
  id: "host",
  name: "Host",
  endpoint: "http://localhost",
  environmentId: "env",
  localHost: true,
};

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

beforeEach(() => {
  vi.clearAllMocks();
  notifyManager.setScheduler((callback) => callback());
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  client.clear();
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
  vi.unstubAllGlobals();
});

const button = (label: string) =>
  [...document.querySelectorAll("button")].find((node) => node.textContent === label)!;

it("guards edit submission against synchronous double clicks", async () => {
  const onSaveTask = vi.fn();
  const editDraft = newComposerDraft({
    ...newTaskDraft("/project", "claude", "model"),
    id: "task-1",
    title: "Edit me",
    prompt: "Details",
  });
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(WorkComposerDialog, {
          draft: editDraft,
          recents: [],
          machines: [machine],
          saving: false,
          onClose: vi.fn(),
          onSaveTask,
          onComposed: vi.fn(),
        }),
      ),
    ),
  );
  const submit = button("submit");
  await act(async () => {
    submit.click();
    submit.click();
  });
  expect(onSaveTask).toHaveBeenCalledTimes(1);
});

it("clears the compose error banner when the user edits the draft or the seed changes", async () => {
  mocks.composeWork.mockRejectedValueOnce(new Error("Host rejected draft"));
  const firstSeed = withComposerChoice(
    newComposerDraft({ ...newTaskDraft("/project", "claude", "model"), prompt: "Plan it" }),
    { shape: "plan" },
  );
  const renderDialog = (draft: WorkComposerDraft) =>
    act(async () =>
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(WorkComposerDialog, {
            draft,
            recents: [],
            machines: [machine],
            saving: false,
            onClose: vi.fn(),
            onSaveTask: vi.fn(),
            onComposed: vi.fn(),
          }),
        ),
      ),
    );
  await renderDialog(firstSeed);
  await act(async () => button("submit").click());
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
  await act(async () => button("edit").click());
  expect(document.querySelector('[role="alert"]')).toBeNull();

  mocks.composeWork.mockRejectedValueOnce(new Error("Host rejected again"));
  await act(async () => button("submit").click());
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
  await renderDialog({ ...firstSeed, prompt: "Fresh seed" });
  expect(document.querySelector('[role="alert"]')).toBeNull();
});
