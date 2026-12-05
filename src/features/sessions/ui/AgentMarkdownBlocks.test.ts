// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { AgentMarkdown } from "./AgentMarkdown";

async function render(text: string) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(AgentMarkdown, { text })));
  await act(async () => {});
  return {
    container,
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

it("shows only the checkbox on task list items and keeps nested bullets", async () => {
  const view = await render("- [x] done\n- [ ] todo\n  - nested bullet\n");
  try {
    const items = [...view.container.querySelectorAll("li")];
    const tasks = items.filter((item) => item.classList.contains("task-list-item"));
    expect(items.length).toBeGreaterThanOrEqual(3);
    expect(tasks.length).toBe(2);
    const nested = items.find((item) => item.firstChild?.textContent === "nested bullet");
    expect(nested?.classList.contains("task-list-item")).toBe(false);
  } finally {
    await view.cleanup();
  }
});
