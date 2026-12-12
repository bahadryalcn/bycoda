// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { localHostRequest } from "../../connections/public/localHost";
import { newSession } from "../model/session";
import { AgentTabView } from "./AgentTabView";
import { AgentTranscript } from "./AgentTranscript";

async function rawDetails(scope: ParentNode = document): Promise<string> {
  const trigger = scope.querySelector<HTMLButtonElement>('button[aria-label^="Details"]');
  if (!trigger) return "";
  await act(async () => trigger.click());
  return (
    document.querySelector<HTMLElement>('[role="dialog"][aria-label^="Details"]')?.textContent ?? ""
  );
}

vi.mock("../../connections/public/localHost", async (original) => ({
  ...(await original<typeof import("../../connections/public/localHost")>()),
  localHostRequest: vi.fn(
    async (_method: string, args?: unknown) => (args as { note?: never })?.note,
  ),
}));

it("waits for note storage, reports failure, and lets the user retry", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  let rejectSave!: (error: Error) => void;
  vi.mocked(localHostRequest).mockImplementation(async (command: string) => {
    if (command !== "notes.upsert") return undefined;
    return new Promise((_resolve, reject) => {
      rejectSave = reject;
    });
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        createElement(AgentTabView, {
          title: "Worker",
          visible: true,
          session: {
            ...newSession("codex", "/project"),
            blocks: [{ id: "p", role: "user", text: "Keep me" }],
          },
        }),
      ),
    );
    const button = container.querySelector<HTMLButtonElement>('[aria-label="Save as note"]')!;
    await act(async () => button.click());
    expect(container.querySelector('[aria-label="Saved to Notes"]')).toBeNull();
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-busy")).toBe("true");
    await act(async () => button.click());
    expect(
      vi.mocked(localHostRequest).mock.calls.filter(([command]) => command === "notes.upsert"),
    ).toHaveLength(1);
    await act(async () => rejectSave(new Error("Storage unavailable")));
    const alert = container.querySelector<HTMLElement>('[role="alert"]');
    expect(alert?.textContent).toContain("Could not save note");
    expect(await rawDetails(alert!)).toContain("Storage unavailable");
    expect(button.disabled).toBe(false);
    vi.mocked(localHostRequest).mockImplementation(
      async (_command: string, args?: unknown) => (args as { note?: unknown })?.note as never,
    );
    await act(async () => button.click());
    expect(button.getAttribute("aria-label")).toBe("Saved to Notes");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it.each(["worker", "main"])("offers the correct selection actions in %s chat", async (view) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const session = {
    ...newSession("codex", "/project"),
    blocks: [{ id: "prompt", role: "user" as const, text: "Keep this sentence" }],
  };
  const save = vi.fn();
  const chat = vi.fn();
  try {
    act(() =>
      root.render(
        view === "worker"
          ? createElement(AgentTabView, {
              title: "Worker",
              session,
              visible: true,
            })
          : createElement(AgentTranscript, {
              blocks: session.blocks,
              onSaveSelectionNote: save,
              onAddToChat: chat,
            }),
      ),
    );
    const text = container.querySelector("[data-selectable-agent-response] p")!.firstChild!;
    const range = document.createRange();
    range.selectNodeContents(text);
    vi.spyOn(range, "getClientRects").mockReturnValue({
      length: 0,
    } as DOMRectList);
    vi.spyOn(range, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 20, 120, 20));
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    await act(async () => {
      document.dispatchEvent(new Event("selectionchange"));
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
    });
    await act(async () =>
      vi.waitFor(() => {
        expect(document.querySelector('[aria-label="Selected text actions"]')).not.toBeNull();
      }),
    );
    const toolbar = document.querySelector('[aria-label="Selected text actions"]');
    expect(toolbar).not.toBeNull();
    // Notes is an icon button, so find it by its accessible name.
    const notes = toolbar!.querySelector<HTMLButtonElement>('button[aria-label="Add to notes"]')!;
    expect(notes).not.toBeNull();
    expect(toolbar!.textContent!.includes("Add to chat")).toBe(view === "main");
    await act(async () => notes.click());
    if (view === "main") expect(save).toHaveBeenCalledWith("Keep this sentence");
    else
      expect(localHostRequest).toHaveBeenCalledWith(
        "notes.upsert",
        {
          note: expect.objectContaining({
            body: "Keep this sentence",
            sourceSessionId: session.id,
          }),
          expectedUpdatedAt: 0,
        },
        true,
      );
  } finally {
    act(() => root.unmount());
    window.getSelection()?.removeAllRanges();
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("binds the worker transcript to its session for citations and session-scoped tools", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const session = {
    ...newSession("codex", "/project"),
    blocks: [{ id: "prompt", role: "user" as const, text: "Cite me" }],
  };
  try {
    act(() =>
      root.render(createElement(AgentTabView, { title: "Worker", session, visible: true })),
    );
    expect(
      container
        .querySelector("[data-chat-citation-session]")
        ?.getAttribute("data-chat-citation-session"),
    ).toBe(session.id);
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("saves worker prompts and responses with their source session and project", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const session = {
    ...newSession("codex", "/project"),
    title: "Inspect notifications",
    busy: false,
    blocks: [
      {
        id: "prompt",
        role: "user" as const,
        internal: true,
        durationMs: 500,
        text: "Check notifications",
      },
      { id: "answer", role: "assistant" as const, text: "Notifications work." },
    ],
  };
  try {
    act(() =>
      root.render(
        createElement(AgentTabView, {
          title: "Worker",
          session,
          visible: true,
        }),
      ),
    );
    // The prompt saves from its own actions, the response from its More menu.
    const prompt = container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Save as note"]',
    );
    expect(prompt).toHaveLength(1);
    await act(async () => prompt[0]!.click());
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="More actions"]')!.click(),
    );
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('[role="menu"] [data-menu-id="save-note"]')!
        .click(),
    );
    for (const body of ["Check notifications", "Notifications work."]) {
      expect(localHostRequest).toHaveBeenCalledWith(
        "notes.upsert",
        {
          note: expect.objectContaining({
            body,
            title: "Inspect notifications",
            sourceSessionId: session.id,
            sourceCwd: session.cwd,
          }),
          expectedUpdatedAt: 0,
        },
        true,
      );
    }
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
