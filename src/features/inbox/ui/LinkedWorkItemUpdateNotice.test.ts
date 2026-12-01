// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LinkedWorkItemUpdateCard } from "../model/linkedWorkItemActivity";
import { resetSoundCues } from "../../settings/model/sounds";
import { LinkedWorkItemUpdateNotice } from "./LinkedWorkItemUpdateNotice";

const { openUrl, play } = vi.hoisted(() => ({
  openUrl: vi.fn(),
  play: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));
vi.mock("../../settings/model/bycodaSoundEngine", () => ({
  play,
  setEnabled: vi.fn(),
  setVolume: vi.fn(),
}));

const baseCard: LinkedWorkItemUpdateCard = {
  kind: "pr",
  repo: "acme/app",
  number: 42,
  title: "Update sidebar activity",
  url: "https://github.com/acme/app/pull/42",
  state: "open",
  since: Date.parse("2026-09-13T10:00:00Z"),
  updatedAt: Date.parse("2026-09-13T12:00:00Z"),
  status: "ready",
  counts: { comments: 1, reviews: 0, commits: 0 },
  entries: [
    {
      id: "comment-1",
      kind: "comment",
      author: "maya",
      text: "Please cover the empty state",
      createdAt: "2026-09-13T11:00:00Z",
      url: "https://github.com/acme/app/pull/42#issuecomment-1",
    },
  ],
  truncated: false,
};

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  openUrl.mockReset();
  play.mockReset();
  resetSoundCues();
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function button(label: string): HTMLButtonElement {
  const match = [...document.body.querySelectorAll("button")].find(
    (entry) => entry.textContent?.trim() === label,
  );
  if (!(match instanceof HTMLButtonElement)) {
    throw new Error(`Missing button: ${label}`);
  }
  return match;
}

describe("linked work item update notice", () => {
  it("stays hidden while details load and animates in when ready", () => {
    act(() => {
      root.render(
        createElement(LinkedWorkItemUpdateNotice, {
          sessionId: "session-1",
          card: { ...baseCard, status: "loading" },
          onAcknowledge: () => {},
          onDismiss: () => {},
          onOpenDiscussion: () => {},
          onAddToChat: () => true,
        }),
      );
    });
    expect(document.body.querySelector('[aria-label^="New activity on"]')).toBeNull();

    act(() => {
      root.render(
        createElement(LinkedWorkItemUpdateNotice, {
          sessionId: "session-1",
          card: baseCard,
          onAcknowledge: () => {},
          onDismiss: () => {},
          onOpenDiscussion: () => {},
          onAddToChat: () => true,
        }),
      );
    });
    expect(
      document.body.querySelector('[aria-label^="New activity on"] .linked-activity-notice'),
    ).not.toBeNull();
    expect(play).toHaveBeenCalledExactlyOnceWith("thread");

    act(() => {
      root.render(
        createElement(LinkedWorkItemUpdateNotice, {
          sessionId: "session-1",
          onAcknowledge: () => {},
          onDismiss: () => {},
          onOpenDiscussion: () => {},
          onAddToChat: () => true,
        }),
      );
    });
    act(() => {
      root.render(
        createElement(LinkedWorkItemUpdateNotice, {
          sessionId: "session-1",
          card: baseCard,
          onAcknowledge: () => {},
          onDismiss: () => {},
          onOpenDiscussion: () => {},
          onAddToChat: () => true,
        }),
      );
    });
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("stays silent after a tab remount but announces new activity", () => {
    const renderNotice = (card: LinkedWorkItemUpdateCard, sessionId = "session-1") => {
      act(() => {
        root.render(
          createElement(LinkedWorkItemUpdateNotice, {
            sessionId,
            card,
            onAcknowledge: () => {},
            onDismiss: () => {},
            onOpenDiscussion: () => {},
            onAddToChat: () => true,
          }),
        );
      });
    };

    renderNotice(baseCard);
    expect(play).toHaveBeenCalledExactlyOnceWith("thread");

    act(() => root.render(null));
    renderNotice({ ...baseCard });
    expect(play).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector('[aria-label^="New activity on"]')).not.toBeNull();

    const updatedCard = { ...baseCard, updatedAt: baseCard.updatedAt + 60_000 };
    renderNotice({ ...updatedCard, status: "loading" });
    renderNotice({ ...updatedCard, status: "error" });
    expect(play).toHaveBeenCalledTimes(1);
    renderNotice(updatedCard);
    expect(play).toHaveBeenCalledTimes(2);

    act(() => root.render(null));
    renderNotice({ ...updatedCard });
    expect(play).toHaveBeenCalledTimes(2);

    renderNotice(baseCard, "session-2");
    expect(play).toHaveBeenCalledTimes(3);
    renderNotice(updatedCard);
    expect(play).toHaveBeenCalledTimes(3);
  });

  it("offers discussion and agent actions for a new comment", () => {
    const onAcknowledge = vi.fn();
    const onOpenDiscussion = vi.fn();
    const onAddToChat = vi.fn(() => false);
    act(() => {
      root.render(
        createElement(LinkedWorkItemUpdateNotice, {
          sessionId: "session-1",
          card: baseCard,
          onAcknowledge,
          onDismiss: () => {},
          onOpenDiscussion,
          onAddToChat,
        }),
      );
    });

    const notice = document.body.querySelector<HTMLElement>(
      '[aria-label="New activity on Pull request 42"]',
    );
    expect(notice?.classList.contains("bg-content/10")).toBe(false);
    expect(notice?.classList.contains("bg-background-base/95")).toBe(false);
    // The comment itself is shown; no separate "1 new comment" count repeats it.
    expect(document.body.textContent).toContain("Please cover the empty state");
    expect(document.body.textContent).not.toContain("1 new comment");
    expect(notice?.querySelector('button[aria-label="Dismiss notice"]')).not.toBeNull();
    expect(button("Open PR").hasAttribute("data-truncate")).toBe(true);
    act(() => button("Open PR").click());
    expect(onAcknowledge).toHaveBeenCalledTimes(1);
    expect(onOpenDiscussion).toHaveBeenCalledTimes(1);
    act(() => button("Address with agent").click());
    // Another card is attached, so the update stays unread.
    expect(onAcknowledge).toHaveBeenCalledTimes(1);
    onAddToChat.mockReturnValue(true);
    act(() => button("Address with agent").click());
    expect(onAcknowledge).toHaveBeenCalledTimes(2);
    expect(onAddToChat).toHaveBeenLastCalledWith({
      instruction: expect.not.stringContaining("Please cover the empty state"),
      card: expect.objectContaining({
        prompt: expect.stringContaining("Please cover the empty state"),
      }),
    });
  });

  it("opens the exact commit for commit activity", () => {
    const onAcknowledge = vi.fn();
    const card: LinkedWorkItemUpdateCard = {
      ...baseCard,
      counts: { comments: 0, reviews: 0, commits: 1 },
      entries: [
        {
          id: "abcdef123456",
          kind: "commit",
          author: "nik",
          text: "Handle linked activity",
          createdAt: "2026-09-13T11:30:00Z",
          url: "https://github.com/acme/app/commit/abcdef123456",
        },
      ],
    };
    act(() => {
      root.render(
        createElement(LinkedWorkItemUpdateNotice, {
          sessionId: "session-1",
          card,
          onAcknowledge,
          onDismiss: () => {},
          onOpenDiscussion: () => {},
          onAddToChat: () => true,
        }),
      );
    });

    act(() => button("Open commit").click());
    expect(onAcknowledge).toHaveBeenCalledTimes(1);
    expect(openUrl).toHaveBeenCalledWith("https://github.com/acme/app/commit/abcdef123456");
  });

  it("offers archive and confirmed-delete flows for a merged pull request", async () => {
    const onAcknowledge = vi.fn();
    const onArchiveSession = vi.fn().mockResolvedValue(true);
    const onDeleteSession = vi.fn().mockResolvedValue(false);
    act(() => {
      root.render(
        createElement(LinkedWorkItemUpdateNotice, {
          sessionId: "session-1",
          card: { ...baseCard, state: "merged" },
          onAcknowledge,
          onDismiss: () => {},
          onOpenDiscussion: () => {},
          onAddToChat: () => true,
          onArchiveSession,
          onDeleteSession,
        }),
      );
    });

    expect(document.body.textContent).toContain("Pull request merged");
    expect(button("Archive session").querySelector("span[data-truncate]")).not.toBeNull();
    await act(async () => button("Delete…").click());
    expect(onDeleteSession).toHaveBeenCalledTimes(1);
    expect(onAcknowledge).not.toHaveBeenCalled();

    await act(async () => button("Archive session").click());
    expect(onArchiveSession).toHaveBeenCalledTimes(1);
    expect(onAcknowledge).toHaveBeenCalledTimes(1);
  });

  it("offers session cleanup when a linked issue closes", () => {
    act(() => {
      root.render(
        createElement(LinkedWorkItemUpdateNotice, {
          sessionId: "session-1",
          card: { ...baseCard, kind: "issue", state: "closed" },
          onAcknowledge: () => {},
          onDismiss: () => {},
          onOpenDiscussion: () => {},
          onAddToChat: () => true,
          onArchiveSession: async () => true,
          onDeleteSession: async () => true,
        }),
      );
    });

    expect(document.body.textContent).toContain("Issue closed");
    expect(button("Archive session")).toBeTruthy();
    expect(button("Delete…")).toBeTruthy();
  });
});

it("renders translated labels for linked activity", async () => {
  const { setLanguagePreference } = await import("../../../shared/i18n");
  try {
    await act(async () => {
      await setLanguagePreference("de");
    });
    act(() =>
      root.render(
        createElement(LinkedWorkItemUpdateNotice, {
          sessionId: "translated",
          card: { ...baseCard, state: "merged" },
          onAcknowledge: () => {},
          onDismiss: () => {},
          onOpenDiscussion: () => {},
          onAddToChat: () => true,
        }),
      ),
    );
    expect(document.body.textContent).toContain("Kommentar");
    expect(document.body.textContent).toContain("Pull-Anfrage zusammengeführt");
  } finally {
    await act(async () => {
      await setLanguagePreference("en");
    });
  }
});
