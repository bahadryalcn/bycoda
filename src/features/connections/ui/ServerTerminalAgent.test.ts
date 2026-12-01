// @vitest-environment happy-dom
import { act, createElement, type ContextType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ServerAgentContext } from "../model/serverAgent";
import { ServerTerminalAgent } from "./ServerTerminalAgent";

const show = vi.hoisted(() => vi.fn());
vi.mock("../../../shared/ui/ToastRegion", async (original) => ({
  ...(await original<typeof import("../../../shared/ui/ToastRegion")>()),
  toast: { show },
}));

const opened = { sessionId: "chat", cwd: "/shop" };
const bridge = {
  projects: [{ path: "/shop", openedAt: 1 }],
  open: vi.fn(async () => opened),
  mount: vi.fn(() => () => undefined),
  addSelection: vi.fn(),
  sendSelection: vi.fn(async () => undefined),
};
let container: HTMLDivElement;
let root: Root;
let sendToAgent: (text: string) => Promise<void>;
let sendToHost: (text: string) => Promise<void>;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(
        ServerAgentContext.Provider,
        { value: bridge as unknown as ContextType<typeof ServerAgentContext> },
        createElement(ServerTerminalAgent, {
          target: { terminalId: "terminal", name: "Shop server" },
          visible: true,
          children: (actions, onSendToAgent, onSendToHost) => {
            sendToAgent = onSendToAgent!;
            sendToHost = onSendToHost!;
            return actions;
          },
        }),
      ),
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("shows why the only project's chat did not open", async () => {
  bridge.open.mockRejectedValueOnce(new Error("The computer is not connected."));
  await act(async () => container.querySelector("button")!.click());
  expect(show).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ tone: "danger", message: "The computer is not connected." }),
  );
});

it("passes a failed send to the selection menu, which keeps its text", async () => {
  bridge.sendSelection.mockRejectedValueOnce(new Error("Session is busy"));
  let failed: unknown;
  await act(async () => {
    failed = await sendToHost("Server log").catch((error: unknown) => error);
  });
  expect(failed).toMatchObject({ message: "Session is busy" });
  expect(bridge.sendSelection).toHaveBeenCalledExactlyOnceWith(opened, "Server log");
  expect(show).not.toHaveBeenCalled();
});

it("adds the text to the composer of the only project's chat", async () => {
  await act(async () => {
    await sendToAgent("Server log");
  });
  expect(bridge.addSelection).toHaveBeenCalledExactlyOnceWith("chat", "Server log");
  expect(bridge.sendSelection).not.toHaveBeenCalled();
});
