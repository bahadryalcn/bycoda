// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const openExternal = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../../../platform/tauri/openExternal", () => ({ openExternal }));

import { ChatIntegrationOpenContext } from "./ChatIntegrationOpenContext";
import { PullRequestPanelContext, usePullRequestOpener } from "./PrWatchMessageRow";

const PR_URL = "https://github.com/acme/app/pull/7";

function openWith(
  url: string,
  contexts: { panel?: (item: unknown) => void; document?: (target: unknown) => void },
) {
  let open: ((url: string) => void) | undefined;
  function Probe() {
    open = usePullRequestOpener("/repo");
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() =>
    root.render(
      createElement(
        ChatIntegrationOpenContext.Provider,
        { value: contexts.document ?? null },
        createElement(
          PullRequestPanelContext.Provider,
          { value: contexts.panel ?? null },
          createElement(Probe),
        ),
      ),
    ),
  );
  open!(url);
  act(() => root.unmount());
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  openExternal.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe("usePullRequestOpener", () => {
  it("opens a GitHub pull request in the session's panel", () => {
    const panel = vi.fn();
    const beside = vi.fn();
    openWith(PR_URL, { panel, document: beside });
    expect(panel).toHaveBeenCalledExactlyOnceWith({
      kind: "pr",
      repo: "acme/app",
      number: 7,
      url: PR_URL,
    });
    expect(beside).not.toHaveBeenCalled();
  });

  it("falls back to a document beside the conversation, then to the browser", () => {
    const beside = vi.fn();
    openWith(PR_URL, { document: beside });
    expect(beside).toHaveBeenCalledOnce();
    openWith(PR_URL, {});
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(PR_URL);
  });
});
