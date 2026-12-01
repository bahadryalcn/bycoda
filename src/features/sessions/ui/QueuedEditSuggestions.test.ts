// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { QueuedEditSuggestions, type QueuedEditSuggestionsHandle } from "./QueuedEditSuggestions";

const builtin = (name: string) => ({
  kind: "builtin",
  name,
  invocation: name,
  description: name,
  scope: "builtin",
  source: "bycoda",
});
const listed = vi.hoisted(() => ({ names: [] as string[] }));
vi.mock("./useComposerSlashInventory", () => ({
  useComposerSlashInventory: () => ({
    rankedSkills: ["plan", "subagents", "task", "epic", "crew", "automation", "compact"].map(
      builtin,
    ),
    dollarSkills: [],
  }),
}));
vi.mock("./useComposerMentionSources", () => ({
  useComposerMentionSources: () => ({ rankedFiles: [], fileRankingPending: false }),
  usePendingMentionPick: () => vi.fn(),
}));
vi.mock("./ComposerSuggestions", () => ({
  ComposerSuggestions: ({ children }: { children: unknown }) => children,
}));
vi.mock("../../skills/public/skillPicker", async (original) => ({
  ...(await original<typeof import("../../skills/public/skillPicker")>()),
  SkillPicker: ({ skills }: { skills: { name: string }[] }) => {
    listed.names = skills.map((skill) => skill.name);
    return null;
  },
}));

afterEach(() => vi.unstubAllGlobals());

it("lists the commands the Host runs from the queue and inserts one by keyboard", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const ref = createRef<QueuedEditSuggestionsHandle>();
  const field = { current: document.createElement("textarea") };
  field.current.value = "/";
  field.current.setSelectionRange(1, 1);
  const onEdit = vi.fn();
  const root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      createElement(QueuedEditSuggestions, {
        ref,
        scope: {
          harness: "claude",
          executionCwd: "/repo",
          remote: true,
          remotePlan: true,
          notesEnabled: false,
        },
        field,
        anchor: { current: null },
        canEdit: () => true,
        onEdit,
        onError: vi.fn(),
      }),
    ),
  );
  await act(async () => ref.current!.sync(field.current));
  expect(listed.names).toEqual(["subagents", "task", "epic", "crew"]);

  const key = (name: string) =>
    ref.current!.keyDown({ key: name, preventDefault: vi.fn() } as never);
  await act(async () => void key("ArrowDown"));
  await act(async () => void key("Enter"));
  expect(onEdit).toHaveBeenCalledWith("/task ", 6);
  await act(async () => root.unmount());
});
