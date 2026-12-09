// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const openExternal = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../../../platform/tauri/openExternal", () => ({ openExternal }));

import { ChatIntegrationOpenContext } from "./ChatIntegrationOpenContext";
import {
  PullRequestPanelContext,
  isPrWatchAuthor,
  usePullRequestOpener,
} from "./PrWatchMessageRow";
import { SessionMessageAuthor } from "./SessionMessageAuthor";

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

describe("pull request wake authors", () => {
  const author = {
    kind: "automation" as const,
    id: "link-1",
    name: "PR watch",
    reason: "pr-watch",
  };
  const wake = {
    version: 1,
    linkId: "link-1",
    ref: { host: "github.com", repo: "acme/app", number: 7 },
    url: PR_URL,
    outcome: "completed",
    summary: "#7: required checks passed",
    events: [{ kind: "checks-passed", count: 1, required: true }],
  };

  function label(value: Record<string, unknown>) {
    const host = document.createElement("div");
    const root = createRoot(host);
    act(() => root.render(createElement(SessionMessageAuthor, { author: value as never })));
    const text = host.textContent;
    act(() => root.unmount());
    return text;
  }

  it("renders a wake as event rows only when an entry parses", () => {
    expect(isPrWatchAuthor({ ...author, pullRequests: [wake] })).toBe(true);
    expect(isPrWatchAuthor({ ...author, pullRequests: [{ ...wake, version: 2 }] })).toBe(false);
    expect(isPrWatchAuthor(author)).toBe(false);
  });

  it("labels a malformed wake as an automation message instead of throwing", () => {
    expect(label({ ...author, pullRequests: [{ version: 2 }] })).toBe("Automation wrote");
    expect(label(author)).toBe("Automation wrote");
  });
});
