// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { VoiceDetailsPanel } from "./VoiceDetailsPanel";

let root: Root | undefined;
let host: HTMLDivElement;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  vi.unstubAllGlobals();
});

async function render(overrides: Partial<ComponentProps<typeof VoiceDetailsPanel>> = {}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const props = {
    tab: "conversation" as const,
    turns: [],
    hasWork: false,
    activities: [],
    onTabChange: vi.fn(),
    onStopWaiting: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  await act(async () => root!.render(createElement(VoiceDetailsPanel, props)));
  return props;
}

it("shows the conversation on its own and says when it is empty", async () => {
  await render({ work: createElement("p", null, "Shop checkout"), hasWork: true });
  expect(host.textContent).toContain("No messages yet");
  expect(host.textContent).not.toContain("Shop checkout");
});

it("lists started work before the actions and keeps Stop waiting", async () => {
  const props = await render({
    tab: "actions",
    work: createElement("p", null, "Shop checkout"),
    hasWork: true,
    activities: [
      {
        id: "a",
        name: "workspace.sessions.send",
        target: "Shop",
        projectPath: "/shop",
        startedAt: 0,
        state: "waiting-owner",
      },
    ],
  });
  const text = host.textContent!;
  expect(text.indexOf("Shop checkout")).toBeLessThan(text.indexOf("sessions send"));
  expect(text).toContain("Waiting for you");
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label^="Stop waiting for"]')!.click(),
  );
  expect(props.onStopWaiting).toHaveBeenCalledExactlyOnceWith("a");
});

it("says when there are no actions, and reports tab and close", async () => {
  const props = await render({ tab: "actions" });
  expect(host.textContent).toContain("No actions yet");
  const tab = [...host.querySelectorAll<HTMLElement>('[role="tab"]')][0]!;
  await act(async () => tab.click());
  expect(props.onTabChange).toHaveBeenCalledWith("conversation");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click());
  expect(props.onClose).toHaveBeenCalledOnce();
});
