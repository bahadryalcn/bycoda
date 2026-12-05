// @vitest-environment happy-dom
import { openErrorDetails } from "../../features/sessions/ui/errorDetails.fixture";
import { act, createElement as h, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  OpenSshReviewsContext,
  ToolHeader,
  ToolNavigationContext,
  ToolPanel,
} from "./ToolNavigation";
import type { ToolId, WorkspaceToolId } from "../model/toolWindows";
import { routeWindowDestination } from "../model/windowNavigation";
import { preloadToolSurface } from "../workspace/surfaces/lazySurfaces";

vi.mock("../workspace/surfaces/lazySurfaces", () => ({ preloadToolSurface: vi.fn() }));
const ssh = vi.hoisted(() => ({ intents: [] as { id: string }[] }));
vi.mock("../../features/connections/model/sshRunbookQueue", () => ({
  useSshRunbookQueue: () => ssh,
}));
vi.mock("../../features/assistant/model/assistantClient", () => ({
  useAssistantIdentity: () => ({ name: "Emir", room: "Emir's Room", setupComplete: true }),
}));

vi.mock("../model/windowNavigation", () => ({
  routeWindowDestination: vi.fn().mockResolvedValue(false),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../shared/i18n", () => ({
  t: (text: string) => text,
  useT: () => (text: string) => text,
  useLocale: () => {},
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await act(() => root.unmount());
  document.body.innerHTML = "";
  ssh.intents = [];
  vi.clearAllMocks();
  vi.mocked(routeWindowDestination).mockResolvedValue(false);
});

async function mount(
  notesEnabled = true,
  grouped = true,
  active: WorkspaceToolId = "tasks",
  includeServers = false,
  includeAuxiliaryTools = false,
  includeCrews = false,
  onOpenSshReviews?: () => void,
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  const onSelect = vi.fn();
  await act(() =>
    root.render(
      h(
        ToolNavigationContext.Provider,
        {
          value: {
            active,
            cwd: "/repo",
            notesEnabled,
            grouped,
            onSelect,
            includeServers,
            includeAuxiliaryTools,
            includeCrews,
          },
        },
        h(
          OpenSshReviewsContext.Provider,
          { value: onOpenSshReviews },
          h(ToolHeader, null, "Title"),
        ),
      ),
    ),
  );
  return { container, onSelect };
}

it("opens the Servers workspace review dialog without reselecting its tab", async () => {
  ssh.intents = [{ id: "pending" }];
  const openReviews = vi.fn();
  const { container, onSelect } = await mount(
    true,
    true,
    "servers",
    true,
    false,
    false,
    openReviews,
  );
  const button = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Pending SSH reviews"]',
  );
  expect(button?.textContent).toBe("1");
  expect(button?.getAttribute("aria-haspopup")).toBe("dialog");
  expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(
    "Servers",
  );
  await act(async () => button!.click());
  expect(openReviews).toHaveBeenCalledTimes(1);
  expect(onSelect).not.toHaveBeenCalled();
});

it("preloads a tool on pointer and keyboard intent without navigating", async () => {
  const { container, onSelect } = await mount();
  const inbox = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (tab) => tab.textContent === "Inbox",
  )!;
  await act(() => inbox.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
  expect(preloadToolSurface).toHaveBeenCalledWith("inbox");
  vi.mocked(preloadToolSurface).mockClear();
  await act(() => inbox.focus());
  expect(preloadToolSurface).toHaveBeenCalledWith("inbox");
  expect(onSelect).not.toHaveBeenCalled();
});

it("includes Servers in the main workspace and offers the combined tools window", async () => {
  const { container, onSelect } = await mount(true, true, "servers", true);
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(5);
  const selected = container.querySelector<HTMLButtonElement>('[aria-selected="true"]')!;
  expect(selected.textContent).toBe("Servers");
  expect(container.querySelector('[aria-label="Open in new window"]')).not.toBeNull();
  expect(container.querySelector('[aria-label="Open all tools in one window"]')).not.toBeNull();
  await act(() =>
    selected.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
  );
  expect(onSelect).toHaveBeenCalledWith("social");
  expect(invoke).not.toHaveBeenCalled();
});

it.each([false, true])(
  "opens or reveals the combined tools window from Servers (existing: %s)",
  async (existing) => {
    vi.mocked(routeWindowDestination).mockResolvedValueOnce(existing);
    const { container } = await mount(true, true, "servers", true);
    await act(() =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Open all tools in one window"]')!
        .click(),
    );
    const destination = { tool: "servers", cwd: "/repo", grouped: true };
    expect(routeWindowDestination).toHaveBeenCalledWith({ kind: "tool", ...destination });
    if (existing) expect(invoke).not.toHaveBeenCalled();
    else expect(invoke).toHaveBeenCalledWith("open_tool_window", destination);
  },
);

it("hands keyboard focus to the header of the newly visible retained tool", async () => {
  function Workspace() {
    const [active, onSelect] = useState<WorkspaceToolId>("servers");
    return h(
      ToolNavigationContext.Provider,
      { value: { active, cwd: "", notesEnabled: true, includeServers: true, onSelect } },
      ...(["servers", "social"] as const).map((tool) =>
        h(ToolPanel, { key: tool, active: active === tool }, h(ToolHeader, null, tool)),
      ),
    );
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(() => root.render(h(Workspace)));
  const selected = container.querySelector<HTMLButtonElement>('[aria-selected="true"]')!;
  selected.focus();
  await act(() =>
    selected.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
  );
  expect(document.activeElement?.textContent).toBe("Social Media");
  await act(() =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
    ),
  );
  expect(document.activeElement?.textContent).toBe("Servers");
});

it("shows only the selected tool in an individual window and offers the combined window", async () => {
  const { container } = await mount(true, false);
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(1);
  expect(container.querySelector('[role="tab"]')?.textContent).toBe("Work");
  expect(container.querySelector('[aria-label="Open all tools in one window"]')).not.toBeNull();
});

it("offers the tools with keyboard navigation and respects disabled Notes", async () => {
  const { container, onSelect } = await mount(false);
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(3);
  const tab = container.querySelector<HTMLButtonElement>('[aria-selected="true"]')!;
  await act(() =>
    tab.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
  );
  expect(onSelect).toHaveBeenCalledWith("inbox" satisfies ToolId);
  expect(document.activeElement?.textContent).toBe("Inbox");
});

it("opens a separate tool or a combined tool window with the current project", async () => {
  const { container } = await mount();
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(4);
  await act(() =>
    container.querySelector<HTMLButtonElement>('[aria-label="Open in new window"]')!.click(),
  );
  expect(invoke).toHaveBeenLastCalledWith("open_tool_window", {
    tool: "tasks",
    cwd: "/repo",
    grouped: false,
  });
  await act(() =>
    container
      .querySelector<HTMLButtonElement>('[aria-label="Open all tools in one window"]')!
      .click(),
  );
  expect(invoke).toHaveBeenLastCalledWith("open_tool_window", {
    tool: "tasks",
    cwd: "/repo",
    grouped: true,
  });
});

it("reports a rejected native window and permits retry", async () => {
  vi.mocked(invoke).mockRejectedValueOnce(new Error("window failed"));
  const { container } = await mount();
  const button = container.querySelector<HTMLButtonElement>('[aria-label="Open in new window"]')!;
  await act(() => button.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Could not open window");
  expect(openErrorDetails(container)).toContain("window failed");
  expect(button.disabled).toBe(false);
});

it.each([false, true])(
  "shows progress only on the initiating window action (grouped=%s)",
  async (grouped) => {
    let resolve!: () => void;
    vi.mocked(invoke).mockReturnValueOnce(
      new Promise<void>((done) => {
        resolve = done;
      }),
    );
    const { container } = await mount();
    const single = container.querySelector<HTMLButtonElement>('[aria-label="Open in new window"]')!;
    const combined = container.querySelector<HTMLButtonElement>(
      '[aria-label="Open all tools in one window"]',
    )!;
    const selected = grouped ? combined : single;
    const other = grouped ? single : combined;
    selected.focus();
    await act(async () => {
      selected.click();
      selected.click();
    });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(selected.getAttribute("aria-busy")).toBe("true");
    expect(other.hasAttribute("aria-busy")).toBe(false);
    expect(other.getAttribute("aria-disabled")).toBe("true");
    await act(async () => other.click());
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(selected);
    await act(async () => resolve());
    expect(selected.hasAttribute("aria-busy")).toBe(false);
    expect(other.disabled).toBe(false);
  },
);

it("reveals the existing combined tools window instead of opening a duplicate", async () => {
  vi.mocked(routeWindowDestination).mockResolvedValueOnce(true);
  const { container } = await mount();
  await act(() =>
    container
      .querySelector<HTMLButtonElement>('[aria-label="Open all tools in one window"]')!
      .click(),
  );
  expect(routeWindowDestination).toHaveBeenCalledWith({
    kind: "tool",
    tool: "tasks",
    cwd: "/repo",
    grouped: true,
  });
  expect(invoke).not.toHaveBeenCalled();
});

it("retains edits between tool tabs and suspends hidden listeners", async () => {
  const effect = vi.fn(),
    cleanup = vi.fn();
  function Editor() {
    const [value, setValue] = useState("");
    useEffect(() => {
      effect();
      return cleanup;
    }, []);
    return h("input", { value, onInput: (event) => setValue(event.currentTarget.value) });
  }
  const container = document.createElement("div");
  document.body.append(container);
  const visibleRoot = createRoot(container);
  roots.push(visibleRoot);
  const render = (active: boolean) => visibleRoot.render(h(ToolPanel, { active }, h(Editor)));
  await act(() => render(false));
  expect(effect).not.toHaveBeenCalled();
  await act(() => render(true));
  const input = container.querySelector("input")!;
  await act(() => {
    input.value = "unsaved note";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(() => render(false));
  expect(cleanup).toHaveBeenCalled();
  await act(() => render(true));
  expect(container.querySelector("input")?.value).toBe("unsaved note");
});

it("lists workspace tools without a standalone Terminal in a grouped window", async () => {
  const { container, onSelect } = await mount(true, true, "inbox", true, true);
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(7);
  expect(container.textContent).not.toContain("Terminal");
  for (const label of ["Servers", "Conversation tools", "Emir's Room"]) {
    // Tabs are named by their visible label; the hint rides in the shared tooltip.
    const tab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((item) =>
      [...item.querySelectorAll("span")].some((span) => span.textContent === label),
    )!;
    expect(tab).not.toBeNull();
    await act(() => tab.click());
  }
  expect(onSelect.mock.calls.map(([tool]) => tool)).toEqual([
    "servers",
    "conversation-tools",
    "assistant",
  ]);
});

it("shows the Automations route as Work, lists Crews after it and opens Repeats in a window", async () => {
  const { container, onSelect } = await mount(true, true, "automations", false, false, true);
  const tabs = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const names = tabs.map((tab) => tab.textContent);
  expect(names).not.toContain("Automations");
  expect(container.querySelector('[aria-selected="true"]')!.textContent).toBe("Work");
  expect(names.indexOf("Crews")).toBe(names.indexOf("Work") + 1);
  await act(() =>
    container.querySelector<HTMLButtonElement>('[aria-label="Open in new window"]')!.click(),
  );
  expect(invoke).toHaveBeenLastCalledWith("open_tool_window", {
    tool: "automations",
    cwd: "/repo",
    grouped: false,
  });
  await act(() => tabs[names.indexOf("Crews")]!.click());
  expect(onSelect).toHaveBeenCalledWith("crews");
});

it("marks Crews active and hides the window actions on the Crews page", async () => {
  const { container } = await mount(true, true, "crews");
  expect(container.querySelector('[aria-selected="true"]')!.textContent).toBe("Crews");
  expect(container.querySelector('[aria-label="Open in new window"]')).toBeNull();
  expect(container.querySelector('[aria-label="Open all tools in one window"]')).toBeNull();
});
