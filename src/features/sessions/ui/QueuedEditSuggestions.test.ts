// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { mailMentionHintRows, mailMentionItemRows } from "../model/mailMentions";
import { QueuedEditSuggestions, type QueuedEditSuggestionsHandle } from "./QueuedEditSuggestions";

const builtin = (name: string) => ({
  kind: "builtin",
  name,
  invocation: name,
  description: name,
  scope: "builtin",
  source: "bycoda",
});
const listed = vi.hoisted(() => ({
  names: [] as string[],
  mentionRows: [] as ReturnType<typeof mailMentionHintRows>,
  mailScoped: false,
}));
vi.mock("./useComposerSlashInventory", () => ({
  useComposerSlashInventory: () => ({
    rankedSkills: ["plan", "subagents", "task", "epic", "crew", "automation", "compact"].map(
      builtin,
    ),
    dollarSkills: [],
  }),
}));
vi.mock("./useComposerMentionSources", () => ({
  useComposerMentionSources: (input: { mentionQuery?: string }) => ({
    rankedFiles: listed.mentionRows,
    fileRankingPending: false,
    mailScoped: listed.mailScoped,
    mailAvailable: listed.mentionRows.length > 0,
    mentionIndex: { labels: new Map(), labelOf: new Map() },
    query: input.mentionQuery,
  }),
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

afterEach(() => {
  listed.names = [];
  listed.mentionRows = [];
  listed.mailScoped = false;
  vi.unstubAllGlobals();
});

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

it("expands the Mail shortcut and inserts a selected mail token in queued edits by keyboard", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const token = "@mail:550e8400-e29b-41d4-a716-446655440000_1_0123456789abcdef0123456789abcdef";
  listed.mentionRows = mailMentionHintRows("ma");
  const ref = createRef<QueuedEditSuggestionsHandle>();
  const field = { current: document.createElement("textarea") };
  field.current.value = "Check @ma";
  field.current.setSelectionRange(9, 9);
  const onEdit = vi.fn((text: string, caret: number) => {
    field.current.value = text;
    field.current.setSelectionRange(caret, caret);
  });
  const root = createRoot(document.createElement("div"));
  const render = () =>
    act(async () =>
      root.render(
        createElement(QueuedEditSuggestions, {
          ref,
          scope: {
            harness: "claude",
            executionCwd: "/repo",
            remote: false,
            runsHere: true,
            remotePlan: false,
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
  await render();
  await act(async () => ref.current!.sync(field.current));

  const key = (name: string) =>
    ref.current!.keyDown({ key: name, preventDefault: vi.fn() } as never);
  await act(async () => void key("Enter"));
  expect(onEdit).toHaveBeenLastCalledWith("Check @mail:", 12);

  listed.mentionRows = mailMentionItemRows(
    [{ token, title: "Q4 Invoice", subtitle: "billing@acme.com" }],
    "",
  );
  listed.mailScoped = true;
  await render();
  await act(async () => void key("Enter"));
  expect(onEdit).toHaveBeenLastCalledWith(`Check ${token} `, 6 + token.length + 1);
  await act(async () => root.unmount());
});
