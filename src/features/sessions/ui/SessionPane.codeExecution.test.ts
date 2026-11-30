// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { newSession } from "../model/session";
import type { AgentTranscript } from "./AgentTranscript";
import { SessionPane } from "./SessionPane";

const ports = vi.hoisted(() => ({ transcript: vi.fn((_props: object) => null) }));
vi.mock("./AgentTranscript", async (original) => ({
  ...(await original<typeof import("./AgentTranscript")>()),
  AgentTranscript: ports.transcript,
}));
// Every conversation is Host-backed, so the pane always gets `remoteSession`.
vi.mock("../../connections/public/RemoteSession", () => ({
  RemoteSession: ({ render }: { render: (overrides: object) => unknown }) =>
    render({ remoteSession: true, remoteSessionStarted: true }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => {}), isTauri: () => false }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onFocusChanged: async () => () => {} }),
}));

afterEach(() => {
  ports.transcript.mockClear();
  vi.unstubAllGlobals();
});

async function nativeRunFor(cwd: string): Promise<boolean | undefined> {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const noop = () => {};
  const props = {
    session: {
      ...newSession("codex", cwd, ""),
      id: `pane-${cwd}`,
      blocks: [
        { id: "u1", role: "user" as const, text: "Run the tests" },
        { id: "a1", role: "assistant" as const, text: "```bash\npnpm test\n```" },
      ],
    },
    visible: true,
    focused: false,
    inSplit: false,
    composerFocused: false,
    recents: [],
    onFocus: noop,
    onClose: noop,
    onCwdChange: noop,
    onSubmit: noop,
    onStop: noop,
  } as unknown as ComponentProps<typeof SessionPane>;
  try {
    await act(async () => root.render(createElement(SessionPane, props)));
    const last = ports.transcript.mock.lastCall?.[0] as
      | ComponentProps<typeof AgentTranscript>
      | undefined;
    return last?.codeExecution?.native;
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
}

it("runs code in a real terminal for a Host-backed conversation on this computer only", async () => {
  expect(await nativeRunFor("/work/shop")).toBe(true);
  expect(await nativeRunFor("remote://other/work/shop")).toBe(false);
});
