import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { countVisibleSidebarTools, SidebarToolRow, useSidebarTools } from "./SidebarTools";

const features = vi.hoisted(() => ({ inbox: true, notes: true, social: true, tasks: true }));
vi.mock("../../features/settings/model/workspaceFeatures", () => ({
  useWorkspaceFeatures: () => features,
}));
vi.mock("../../features/assistant/model/assistantClient", () => ({
  useAssistantRoomLabel: () => "Research Assistant",
  openAssistantRoom: vi.fn(),
}));

function renderTools(options: Partial<Parameters<typeof useSidebarTools>[0]> = {}) {
  let compactOrder: string[] = [];
  const open = () => {};
  function Navigation() {
    const tools = useSidebarTools({
      cwd: "project",
      onOpenInbox: open,
      onOpenServers: open,
      onOpenNotes: open,
      onOpenTasks: open,
      onOpenInboxMenu: open,
      ...options,
    });
    compactOrder = tools.map((tool) => tool.label);
    return createElement(SidebarToolRow, { tools });
  }
  const html = renderToStaticMarkup(createElement(Navigation));
  const expandedOrder = Array.from(
    html.matchAll(/<button[^>]+aria-label="([^"]+)"/g),
    (match) => match[1],
  ).filter((label) => label !== "More tools");
  return { expandedOrder, compactOrder };
}

it("uses the same tool membership and order in the expanded row and the compact rail", () => {
  const { expandedOrder, compactOrder } = renderTools();
  expect(compactOrder).toEqual([
    "Servers",
    "Inbox",
    "Notes",
    "Social Media",
    "Work",
    "Research Assistant",
  ]);
  expect(expandedOrder).toEqual(compactOrder);
});

it("omits gated tools and missing optional actions, keeping a gated active tool reachable", () => {
  features.inbox = false;
  features.social = false;
  features.tasks = false;
  try {
    const { expandedOrder, compactOrder } = renderTools({
      onOpenServers: undefined,
      onOpenNotes: undefined,
      tasksActive: true,
    });
    expect(compactOrder).toHaveLength(2);
    expect(compactOrder[0]).toBe("Work");
    expect(expandedOrder).toEqual(compactOrder);
  } finally {
    features.inbox = true;
    features.social = true;
    features.tasks = true;
  }
});

it("keeps the idle overflow trigger out of the tool grid", () => {
  const html = renderToStaticMarkup(
    createElement(() => {
      const tools = useSidebarTools({ cwd: "project", onOpenInboxMenu: () => {} });
      return createElement(SidebarToolRow, { tools, fill: true });
    }),
  );
  const trigger = html.match(/<button[^>]+aria-label="More tools"[^>]*>/)?.[0] ?? "";
  // Joined-group Buttons set an unlayered `position: relative`; a plain `absolute` loses to it
  // and the hidden trigger opens an empty second grid row.
  expect(trigger).toContain("absolute!");
});

it.each([
  [7, 8, 7],
  [7, 7, 7],
  [7, 6, 5],
  [7, 1, 0],
  [7, 0, 0],
  [4, 5, 4],
])("fits %i tools into %i slots with %i visible tools", (count, slots, visible) => {
  expect(countVisibleSidebarTools(count, slots)).toBe(visible);
});
