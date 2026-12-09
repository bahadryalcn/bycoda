// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppQueryClient } from "../../../shared/lib/queryClient";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  featureHost: vi.fn(async () => ({})),
}));
vi.mock("../model/pullRequestClient", async (original) => ({
  ...(await original<object>()),
  pullRequestRequest: mocks.request,
}));
vi.mock("../../connections/public/hostFeatureClient", () => ({
  featureHost: mocks.featureHost,
  hostFeatureRequest: vi.fn(),
}));
vi.mock("../../projects/public/recents", () => ({
  looksLikeProject: () => true,
  useRecents: () => [{ path: "/work/web" }],
}));
vi.mock("../../sessions/public/models", () => ({
  modelsFor: (harness: string) => [{ id: `${harness}-model`, harness, name: `${harness} model` }],
}));

import { PrGuideSettings } from "./PrGuideSettings";

describe("PrGuideSettings", () => {
  let container: HTMLDivElement;
  let root: Root;
  const client = createAppQueryClient();
  const render = () =>
    act(async () =>
      root.render(createElement(QueryClientProvider, { client }, createElement(PrGuideSettings))),
    );
  const toggle = (label: string) =>
    container.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`);
  const click = (node: Element | null) =>
    act(async () => {
      node!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  const saved = () =>
    mocks.request.mock.calls
      .filter(([, method]) => method === "pullRequests.guide.settings.set")
      .map(([cwd, , params]) => [cwd, params]);

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    client.clear();
    mocks.request.mockReset();
    mocks.featureHost.mockReset();
    mocks.featureHost.mockResolvedValue({});
    let pair = { global: { enabled: false }, project: null as null | Record<string, unknown> };
    mocks.request.mockImplementation(
      async (_cwd: string, method: string, params: Record<string, unknown>) => {
        if (method === "pullRequests.guide.settings.get") return pair;
        if (method === "pullRequests.guide.settings.set") {
          pair =
            params.scope === "global"
              ? { ...pair, global: params.settings as { enabled: boolean } }
              : { ...pair, project: params.settings as Record<string, unknown> | null };
          return pair;
        }
        throw new Error(`Unexpected ${method}`);
      },
    );
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("turns review guides on for every project and gives a project its own settings", async () => {
    await render();
    await vi.waitFor(() => expect(toggle("Review guides")).not.toBeNull());
    expect(toggle("Review guides")!.getAttribute("aria-checked")).toBe("false");

    await click(toggle("Review guides"));
    await vi.waitFor(() =>
      expect(saved()).toEqual([["/work/web", { scope: "global", settings: { enabled: true } }]]),
    );
    await vi.waitFor(() =>
      expect(toggle("Review guides")!.getAttribute("aria-checked")).toBe("true"),
    );
    expect(toggle("Review guides in this project")).toBeNull();

    await click(toggle("Own settings for web"));
    await vi.waitFor(() =>
      expect(saved()[1]).toEqual(["/work/web", { scope: "project", settings: { enabled: true } }]),
    );
    await vi.waitFor(() => expect(toggle("Review guides in this project")).not.toBeNull());
    expect(container.textContent).toContain("Project instructions");

    await click(toggle("Own settings for web"));
    await vi.waitFor(() =>
      expect(saved()[2]).toEqual(["/work/web", { scope: "project", settings: null }]),
    );
  });

  it("says when the project's Host cannot write review guides", async () => {
    mocks.featureHost.mockRejectedValue(new Error("Update bycoda Host"));
    await render();
    await vi.waitFor(() =>
      expect(container.textContent).toContain(
        "Host on this project's machine to write review guides.",
      ),
    );
    expect(toggle("Review guides")).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });
});
