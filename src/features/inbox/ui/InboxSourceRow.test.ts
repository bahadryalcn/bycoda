// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { InboxSourceRow } from "./InboxSourceRow";

it("shows Mail and Slack as separate sources and reports the chosen one", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onSelect = vi.fn();
  const onSelectMessaging = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(InboxSourceRow, {
          sources: ["github"],
          source: "github",
          messagingSources: ["email", "slack"],
          messagingSource: "email",
          onSelect,
          onSelectMessaging,
          connectable: false,
          connectOpen: false,
          connectButtonRef: createRef<HTMLButtonElement>(),
          onToggleConnect: () => {},
        }),
      ),
    );
    const tabs = [...container.querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual(["GitHub", "Mail", "Slack"]);
    expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual([
      "false",
      "true",
      "false",
    ]);
    await act(async () => tabs[2].click());
    expect(onSelectMessaging).toHaveBeenCalledExactlyOnceWith("slack");
    await act(async () => tabs[0].click());
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("github");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
