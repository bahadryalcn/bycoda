// @vitest-environment happy-dom
import { openErrorDetails } from "../../features/sessions/ui/errorDetails.fixture";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionRecoveryPanel } from "./SessionRecoveryPanel";
import { newSession } from "../../features/sessions/model/session";
import { newTab } from "../../features/workspace/model/layout";
import { collectWorkspaceSnapshot } from "../../features/workspace/model/workspaceSnapshot";
import { captureSessionRecovery } from "../../features/workspace/model/sessionRecovery";
import type { RemoteRailSession } from "../../features/connections/model/remoteRailSessions";
import type { SessionRecovery } from "../../features/workspace/model/sessionRecovery";
import { markTurnInterrupted } from "../../features/sessions/model/inFlight";
import { getSession } from "../../features/sessions/data/sessionStore";
import { rememberRemoteSession } from "../../features/connections/model/connections";
import type { Session } from "../../features/sessions/model/session";

vi.mock("../../features/sessions/data/sessionStore", async (original) => ({
  ...(await original<typeof import("../../features/sessions/data/sessionStore")>()),
  getSession: vi.fn().mockResolvedValue(null),
}));

const modalMode = vi.hoisted(() => ({ real: false }));
vi.mock("../../shared/ui/Modal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/ui/Modal")>();
  return {
    ...actual,
    Modal: (props: React.ComponentProps<typeof actual.Modal>) =>
      modalMode.real
        ? createElement(actual.Modal, props)
        : createElement(
            "div",
            { role: "dialog", "aria-label": props.title },
            props.children,
            createElement("button", { onClick: props.onClose }, "Close"),
          ),
  };
});
const locked = vi.hoisted(() => new Set<string>());
vi.mock("../../features/group-lock/hooks/useGroupLock", () => ({
  useVisibleProjects: (items: { cwd: string }[]) => items.filter((item) => !locked.has(item.cwd)),
}));
let root: Root;
let container: HTMLDivElement;
const sessions = ["alpha", "beta"].map((id) => ({
  ...newSession("codex", `/${id}`),
  id,
  title: id,
  busy: true,
}));
const recovery = captureSessionRecovery(
  null,
  collectWorkspaceSnapshot(
    sessions.map((s) => newTab(s.id)),
    sessions,
    "tab",
    "/alpha",
    new Map(),
  ),
  100,
)!;
/** More rows than a short list, so the search field is offered. */
const crowdedSessions = Array.from({ length: 10 }, (_, index) => ({
  ...newSession("codex", `/crowd-${index}`),
  id: `crowd-${index}`,
  title: `crowd-${index}`,
  busy: true,
}));
const crowdedRecovery = captureSessionRecovery(
  null,
  collectWorkspaceSnapshot(
    crowdedSessions.map((s) => newTab(s.id)),
    crowdedSessions,
    "tab",
    "/crowd-0",
    new Map(),
  ),
  100,
)!;
function searchFor(value: string) {
  const input = container.querySelector<HTMLInputElement>(
    'input[aria-label="Search recovered sessions"]',
  )!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const onOpen = vi.fn<(_ids: string[], _layout: boolean) => Promise<void>>();
const onClose = vi.fn();
const onRemove = vi.fn<(_ids: string[]) => Promise<void>>();
function render(
  remoteSessions: RemoteRailSession[] = [],
  value: SessionRecovery = recovery,
  localSessions: Session[] = sessions,
) {
  act(() =>
    root.render(
      createElement(SessionRecoveryPanel, {
        recovery: value,
        sessions: localSessions,
        remoteSessions,
        onOpen,
        onClose,
        onRemove,
      }),
    ),
  );
}
async function click(label: string) {
  const button = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.startsWith(label),
  )!;
  await act(async () => {
    button.click();
  });
}

async function chooseMore(label: string) {
  const trigger = container.querySelector<HTMLButtonElement>(
    'button[aria-label="More ways to open"]',
  )!;
  expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
  await act(async () => {
    trigger.click();
  });
  const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((row) =>
    row.textContent?.startsWith(label),
  )!;
  await act(async () => {
    item.click();
  });
}

async function maintain(label: string) {
  await act(async () => {
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Recovery list maintenance"]')!
      .click();
  });
  const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((row) =>
    row.getAttribute("aria-label")?.startsWith(label),
  )!;
  await act(async () => {
    item.click();
  });
}

describe("session recovery navigation", () => {
  it("keeps failed verification distinct from missing records and retries that read", async () => {
    vi.mocked(getSession)
      .mockRejectedValueOnce(new Error("history temporarily offline"))
      .mockResolvedValueOnce(null);
    render([], recovery, []);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).toContain("Could not verify this session.");
    expect(openErrorDetails(container)).toContain("history temporarily offline");
    vi.mocked(getSession).mockResolvedValue(sessions[0]);
    await click("Retry verification");
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(vi.mocked(getSession).mock.calls.filter(([id]) => id === "alpha")).toHaveLength(2);
    expect(vi.mocked(getSession).mock.calls.filter(([id]) => id === "beta")).toHaveLength(1);
  });
  it("keeps progress on the chosen recovery action and prevents duplicate requests", async () => {
    let finish!: () => void;
    onOpen.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    render();
    const button = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.startsWith("Open sessions"),
    )!;
    button.focus();
    act(() => {
      button.click();
      button.click();
    });
    expect(onOpen).toHaveBeenCalledOnce();
    expect(container.querySelectorAll('button[aria-busy="true"]')).toHaveLength(1);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(button);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(onClose).toHaveBeenCalledOnce();
  });
  it("disables the header close button and blocks Escape and backdrop while opening, then re-enables on failure", async () => {
    let failOpen!: (reason: Error) => void;
    onOpen.mockReturnValueOnce(
      new Promise<void>((_, reject) => {
        failOpen = reject;
      }),
    );
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    modalMode.real = true;
    try {
      render();
      const headerClose = () =>
        document.querySelector<HTMLButtonElement>('header button[aria-label="Close"]')!;
      const openButton = () =>
        [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) =>
          item.textContent?.startsWith("Open sessions"),
        )!;
      const backdrop = () => document.querySelector<HTMLElement>("[data-modal-layer]")!;

      expect(headerClose().disabled).toBe(false);
      await act(async () => openButton().click());

      expect(headerClose().disabled).toBe(true);
      await act(async () => {
        headerClose().click();
        backdrop().dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(onClose).not.toHaveBeenCalled();

      await act(async () => failOpen(new Error("Host busy")));
      expect(headerClose().disabled).toBe(false);
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(onClose).toHaveBeenCalledOnce();
    } finally {
      modalMode.real = false;
      vi.unstubAllGlobals();
    }
  });
  it("removes selected entries without opening or deleting conversations", async () => {
    act(() => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await maintain("Remove 1 selected from list");
    expect(onRemove).toHaveBeenCalledExactlyOnceWith(["alpha"]);
    expect(onOpen).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
  it("clears completed entries while preserving working entries", async () => {
    render([], recovery, [sessions[0], { ...sessions[1], busy: false, blocks: [] }]);
    await maintain("Remove 1 completed from list");
    expect(onRemove).toHaveBeenCalledExactlyOnceWith(["beta"]);
  });
  it("reports cleanup errors and leaves entries available to retry", async () => {
    onRemove.mockRejectedValueOnce(new Error("disk"));
    await maintain("Clear recovery list (2)");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Try again");
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
    await maintain("Clear recovery list (2)");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
  beforeEach(() => {
    localStorage.clear();
    locked.clear();
    onOpen.mockReset().mockResolvedValue(undefined);
    onClose.mockClear();
    onRemove.mockReset().mockResolvedValue(undefined);
    vi.mocked(getSession).mockReset().mockResolvedValue(null);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    render();
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });
  it("opens every project without a list count limit and restores layout separately", async () => {
    await click("Open sessions");
    expect(onOpen).toHaveBeenLastCalledWith(["alpha", "beta"], false);
    await chooseMore("Restore chat layout");
    expect(onOpen).toHaveBeenLastCalledWith(["alpha", "beta"], true);
  });
  it("opens only selected conversations", async () => {
    act(() => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await click("Open sessions");
    expect(onOpen).toHaveBeenCalledWith(["alpha"], false);
  });
  it("preserves the list and enables retry after an open failure", async () => {
    onOpen.mockRejectedValueOnce(new Error("missing"));
    await click("Open sessions");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Check the open tabs before retrying",
    );
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
    await click("Open sessions");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
  it("does not reveal or bulk-open locked projects", async () => {
    locked.add("/beta");
    render();
    expect(container.textContent).not.toContain("beta");
    await click("Open sessions");
    expect(onOpen).toHaveBeenCalledWith(["alpha"], false);
  });
  it("closing the dialog only acknowledges it", async () => {
    await click("Close");
    expect(onClose).toHaveBeenCalledOnce();
    expect(onOpen).not.toHaveBeenCalled();
  });
  it("shows unfinished work by default while Open all in the menu includes completed sessions", async () => {
    const interrupted = markTurnInterrupted({ ...sessions[0], busy: false });
    const finished = {
      ...sessions[1],
      busy: false,
      blocks: [{ id: "done", role: "user" as const, text: "Task", durationMs: 10 }],
    };
    render([], recovery, [interrupted, finished]);
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
    expect(container.querySelector("ul")?.textContent).toContain("Interrupted");
    expect(container.querySelector("ul")?.textContent).not.toContain("beta");
    await click("Open sessions");
    expect(onOpen).toHaveBeenLastCalledWith(["alpha"], false);
    await chooseMore("Open all");
    expect(onOpen).toHaveBeenLastCalledWith(["alpha", "beta"], false);
    await click("All sessions");
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
    expect(container.querySelector("ul")?.textContent).toContain("Done");
  });
  it("counts errors and restores all tabs independently of search", async () => {
    const failed = {
      ...sessions[0],
      busy: false,
      blocks: [
        {
          id: "error",
          role: "system" as const,
          text: "Provider failure",
          notice: "error" as const,
        },
      ],
    };
    render([], recovery, [failed, sessions[1]]);
    expect(container.textContent).toContain("Failed");
    // A short list is scanned by eye: no search field until it grows.
    expect(container.querySelector('input[aria-label="Search recovered sessions"]')).toBeNull();
    render([], crowdedRecovery, [{ ...failed, id: "crowd-0" }, ...crowdedSessions.slice(1)]);
    searchFor("crowd-0");
    expect(container.querySelectorAll("ul > li")).toHaveLength(1);
    await chooseMore("Restore chat layout");
    expect(onOpen).toHaveBeenLastCalledWith(
      crowdedSessions.map((item) => item.id),
      true,
    );
  });
  it("reads closed local conversations without reopening them to hide completed entries", async () => {
    vi.mocked(getSession).mockResolvedValue({
      ...sessions[1],
      busy: false,
      blocks: [{ id: "done", role: "user", text: "Finished task", durationMs: 10 }],
    });
    await act(async () => {
      render([], recovery, [sessions[0]]);
    });
    expect(getSession).toHaveBeenCalledWith("beta");
    expect(container.querySelector("ul")?.textContent).not.toContain("beta");
    expect(onOpen).not.toHaveBeenCalled();
  });
  it("trusts only fresh host statuses with the matching machine and project identity", async () => {
    const remoteRecovery = {
      ...recovery,
      workspace: {
        ...recovery.workspace,
        sessions: [
          {
            ...recovery.workspace.sessions[0],
            cwd: "remote://machine-a/repo",
            remoteSessionId: "host-alpha",
          },
        ],
      },
    };
    const summary: RemoteRailSession = {
      project: "remote://machine-a/repo",
      fresh: false,
      session: {
        id: "host-alpha",
        title: "alpha",
        harness: "codex",
        projectId: "project",
        revision: 1,
        updatedAt: 100,
        status: "running",
      },
    };
    render([summary], remoteRecovery);
    expect(container.textContent).toContain("Status not verified");
    render([{ ...summary, fresh: true, project: "remote://machine-b/repo" }], remoteRecovery);
    expect(container.textContent).toContain("Status not verified");
    render([{ ...summary, fresh: true }], remoteRecovery);
    expect(container.textContent).not.toContain("Status not verified");
    expect(container.textContent).toContain("Working");
    await click("Open sessions");
    expect(onOpen).toHaveBeenCalledWith(["alpha"], false);
  });
  it("hides remote entries whose host session is already open and keeps the rest", () => {
    const stub = recovery.workspace.sessions[0];
    const stubs = [
      {
        ...stub,
        id: "r-open",
        cwd: "remote://machine-a/repo",
        remoteSessionId: "host-open",
      },
      {
        ...stub,
        id: "r-new",
        cwd: "remote://machine-a/repo",
        remoteSessionId: "host-new",
      },
    ];
    const remoteRecovery = {
      ...recovery,
      workspace: { ...recovery.workspace, sessions: stubs },
    };
    const shown = {
      ...newSession("codex", "remote://machine-a/repo"),
      id: "live-shell",
    };
    localStorage.clear();
    rememberRemoteSession(shown.id, "host-open");
    render([], remoteRecovery, [shown]);
    expect(container.querySelectorAll("ul > li")).toHaveLength(1);
    render([], remoteRecovery, []);
    expect(container.querySelectorAll("ul > li")).toHaveLength(2);
    localStorage.clear();
  });
  it("names list maintenance truthfully with target counts and keeps it out of the main actions", async () => {
    const direct = [...container.querySelectorAll("button")].map((button) => button.textContent);
    expect(direct.some((text) => text?.startsWith("Clear"))).toBe(false);
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Recovery list maintenance"]')!
        .click();
    });
    const rows = [...document.querySelectorAll('[role="menuitem"]')];
    // Nothing selected and nothing completed: only the applicable action is offered.
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual(["Clear recovery list (2)"]);
    expect(rows[0].getAttribute("aria-description")).toContain("history is kept");
  });
  it("keeps the same primary label and counts the filtered sessions", async () => {
    const primary = () =>
      [...container.querySelectorAll("button")].find((item) =>
        item.textContent?.startsWith("Open sessions"),
      )!;
    expect(primary().querySelector('[data-variant="count"]')?.textContent).toBe("2");
    const finished = [{ id: "done", role: "user" as const, text: "Task", durationMs: 10 }];
    render([], recovery, [{ ...sessions[0], busy: false, blocks: finished }, sessions[1]]);
    expect(primary().querySelector('[data-variant="count"]')?.textContent).toBe("1");
    await chooseMore("Open all (2)");
    expect(onOpen).toHaveBeenLastCalledWith(["alpha", "beta"], false);
  });
  it("hides the filter when it would not separate anything and defaults to every entry", async () => {
    const finished = {
      ...sessions[1],
      busy: false,
      blocks: [{ id: "done", role: "user" as const, text: "Task", durationMs: 10 }],
    };
    render([], recovery, [{ ...sessions[0], busy: false, blocks: finished.blocks }, finished]);
    expect(container.textContent).not.toContain("No sessions need attention");
    expect(container.textContent).not.toContain("Needs attention");
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
    render([], recovery, sessions);
    expect(container.textContent).not.toContain("Needs attention");
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
  });
  it("separates a search miss from an empty list and offers a way out", async () => {
    const finished = [{ id: "done", role: "user" as const, text: "Task", durationMs: 10 }];
    render(
      [],
      crowdedRecovery,
      crowdedSessions.map((item) => ({ ...item, busy: false, blocks: finished })),
    );
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(10);
    searchFor("zzz");
    expect(container.textContent).toContain("No matching sessions");
    await click("Clear search");
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(10);
  });
  it("shows open failures next to the open actions and list failures with the list", async () => {
    onOpen.mockRejectedValueOnce(new Error("missing"));
    await click("Open sessions");
    expect(container.querySelector(".recovery-footer [role='alert']")).not.toBeNull();
    onRemove.mockRejectedValueOnce(new Error("disk"));
    await maintain("Clear recovery list (2)");
    expect(container.querySelector(".recovery-footer [role='alert']")).toBeNull();
    expect(container.querySelector(".recovery-pane > [role='alert']")?.textContent).toContain(
      "Try again",
    );
  });
});
