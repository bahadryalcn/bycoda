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
import { saveExperimentalFeature } from "../../features/settings/public/experimentalFeatures";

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
  localStorage.clear();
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
  const { container, onSelect } = await mount(true, true, "servers", true, false, openReviews);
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
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(4);
  expect(container.textContent).not.toContain("Social Media");
  const selected = container.querySelector<HTMLButtonElement>('[aria-selected="true"]')!;
  expect(selected.textContent).toBe("Servers");
  expect(container.querySelector('[aria-label="Open in new window"]')).not.toBeNull();
  expect(container.querySelector('[aria-label="Open all tools in one window"]')).toBeNull();
  await act(() =>
    selected.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
  );
  expect(onSelect).toHaveBeenCalledWith("tasks");
  expect(invoke).not.toHaveBeenCalled();
});

it("shows Social Media in ToolNavigation only when enabled in Experimentals", async () => {
  saveExperimentalFeature("social", true);
  const { container, onSelect } = await mount(true, true, "servers", true);
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(5);
  const selected = container.querySelector<HTMLButtonElement>('[aria-selected="true"]')!;
  await act(() =>
    selected.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
  );
  expect(onSelect).toHaveBeenCalledWith("social");
});

it.each([false, true])(
  "opens or reveals the combined tools window from Servers (existing: %s)",
  async (existing) => {
    vi.mocked(routeWindowDestination).mockResolvedValueOnce(existing);
    const { container } = await mount(true, true, "servers", true);
    await act(() =>
      container.querySelector<HTMLButtonElement>('[aria-label="Open in new window"]')!.click(),
    );
    const destination = { tool: "servers", cwd: "/repo", grouped: true };
    expect(routeWindowDestination).toHaveBeenCalledWith({ kind: "tool", ...destination });
    if (existing) expect(invoke).not.toHaveBeenCalled();
    else expect(invoke).toHaveBeenCalledWith("open_tool_window", destination);
  },
);

it("hands keyboard focus to the header of the newly visible retained tool", async () => {
  saveExperimentalFeature("social", true);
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
  expect(container.querySelector('[role="tab"]')?.textContent).toBe("Workflows");
  expect(container.querySelector('[aria-label="Open in new window"]')).not.toBeNull();
});

it("offers the tools with keyboard navigation and respects disabled Notes", async () => {
  const { container, onSelect } = await mount(false);
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(2);
  const tab = container.querySelector<HTMLButtonElement>('[aria-selected="true"]')!;
  await act(() =>
    tab.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
  );
  expect(onSelect).toHaveBeenCalledWith("inbox" satisfies ToolId);
  expect(document.activeElement?.textContent).toBe("Inbox");
});

it("opens all tools in one window with the current project from a single button", async () => {
  const { container } = await mount();
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(3);
  expect(container.querySelector('[aria-label="Open all tools in one window"]')).toBeNull();
  await act(() =>
    container.querySelector<HTMLButtonElement>('[aria-label="Open in new window"]')!.click(),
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

it("shows progress and prevents duplicate clicks while the combined tools window is opening", async () => {
  let resolve!: () => void;
  vi.mocked(invoke).mockReturnValueOnce(
    new Promise<void>((done) => {
      resolve = done;
    }),
  );
  const { container } = await mount();
  const button = container.querySelector<HTMLButtonElement>('[aria-label="Open in new window"]')!;
  button.focus();
  await act(async () => {
    button.click();
    button.click();
  });
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(document.activeElement).toBe(button);
  await act(async () => resolve());
  expect(button.hasAttribute("aria-busy")).toBe(false);
  expect(button.disabled).toBe(false);
});

it("reveals the existing combined tools window instead of opening a duplicate", async () => {
  vi.mocked(routeWindowDestination).mockResolvedValueOnce(true);
  const { container } = await mount();
  await act(() =>
    container.querySelector<HTMLButtonElement>('[aria-label="Open in new window"]')!.click(),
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
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(6);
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

it("maps Automations and Crews routes into Workflows without a standalone Crews tab", async () => {
  const { container } = await mount(true, true, "automations");
  const tabs = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const names = tabs.map((tab) => tab.textContent);
  expect(names).not.toContain("Automations");
  expect(names).not.toContain("Crews");
  expect(container.querySelector('[aria-selected="true"]')!.textContent).toBe("Workflows");
  await act(() =>
    container.querySelector<HTMLButtonElement>('[aria-label="Open in new window"]')!.click(),
  );
  expect(invoke).toHaveBeenLastCalledWith("open_tool_window", {
    tool: "automations",
    cwd: "/repo",
    grouped: true,
  });
});

it("marks Workflows active on the Crews route and opens Workflows in a combined window", async () => {
  const { container } = await mount(true, true, "crews");
  expect(container.querySelector('[aria-selected="true"]')!.textContent).toBe("Workflows");
  await act(() =>
    container.querySelector<HTMLButtonElement>('[aria-label="Open in new window"]')!.click(),
  );
  expect(invoke).toHaveBeenLastCalledWith("open_tool_window", {
    tool: "tasks",
    cwd: "/repo",
    grouped: true,
  });
});
