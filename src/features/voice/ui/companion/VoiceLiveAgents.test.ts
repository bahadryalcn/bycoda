// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newSession, type Block, type Session } from "../../../sessions/model/session";
import { VoiceLiveAgents } from "./VoiceLiveAgents";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const ask: Block = { id: "ask", role: "user", text: "Fix the parser.", startedAt: 1_000 };
const review: Block = {
  id: "review",
  role: "tool",
  text: "Agent: Review",
  tool: { kind: "agent", status: "in_progress" },
};

const busy: Session = {
  ...newSession("codex", "/repo/games", "codex:gpt-a"),
  id: "s1",
  title: "Snake game",
  busy: true,
  blocks: [ask, review],
};

const trigger = () => container.querySelector<HTMLButtonElement>("[data-voice-live-agents]");

const render = (sessions: Session[], compact = false, onOpenSession = vi.fn()) =>
  act(async () =>
    root.render(
      createElement(VoiceLiveAgents, {
        sessions,
        visible: () => true,
        compact,
        onOpenSession,
      }),
    ),
  );

it("renders nothing while nothing runs", async () => {
  await render([{ ...busy, busy: false, blocks: [ask] }]);
  expect(container.innerHTML).toBe("");
});

it("names both counts and shortens them in the compact pill", async () => {
  await render([busy]);
  expect(trigger()?.getAttribute("aria-label")).toBe("Working sessions: 1 · Active subagents: 1");
  expect(trigger()?.textContent).toContain("Working");
  expect(trigger()?.textContent).toContain("Subagents");
  await render([busy], true);
  expect(trigger()?.textContent).toBe("11");
  expect(trigger()?.getAttribute("aria-label")).toBe("Working sessions: 1 · Active subagents: 1");
});

it("lists the session with its running subagents and opens it", async () => {
  const onOpenSession = vi.fn();
  await render([busy], false, onOpenSession);
  await act(async () => trigger()!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(trigger()?.getAttribute("aria-expanded")).toBe("true");
  expect(dialog.textContent).toContain("Snake game");
  expect(dialog.textContent).toContain("games");
  expect(dialog.textContent).toContain("Review");
  expect(dialog.textContent).toContain("Running");
  await act(async () =>
    dialog.querySelector<HTMLButtonElement>('[data-voice-live-session="s1"]')!.click(),
  );
  expect(onOpenSession).toHaveBeenCalledWith("s1", "/repo/games");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("closes its list when the work ends and stays closed when new work starts", async () => {
  await render([busy]);
  await act(async () => trigger()!.click());
  await render([{ ...busy, busy: false, blocks: [ask] }]);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await render([busy]);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("toggles from its own button", async () => {
  await render([busy]);
  const press = async () =>
    act(async () => {
      trigger()!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      trigger()!.click();
    });
  await press();
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  await press();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
