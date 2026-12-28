// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppQueryClient } from "../../../shared/lib/queryClient";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  hostSupports: vi.fn(async () => true),
  recents: [{ path: "/work/web" }],
}));
vi.mock("../model/pullRequestClient", async (original) => ({
  ...(await original<object>()),
  pullRequestRequest: mocks.request,
}));
vi.mock("../../connections/public/hostFeatureClient", () => ({
  featureHost: vi.fn(async () => ({})),
  hostSupports: mocks.hostSupports,
  hostFeatureRequest: vi.fn(),
}));
vi.mock("../../projects/public/recents", () => ({
  looksLikeProject: () => true,
  useRecents: () => mocks.recents,
}));
vi.mock("../../sessions/public/models", () => ({
  modelsFor: (harness: string) => [{ id: `${harness}-model`, harness, name: `${harness} model` }],
}));

import { PrGuideSettings } from "./PrGuideSettings";
import { hideGroup, restoreHiddenGroup } from "../../group-lock/model/groupLock";
import {
  saveProjectGroupAssignments,
  saveProjectGroups,
} from "../../projects/public/projectGroups";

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
    mocks.hostSupports.mockReset();
    mocks.hostSupports.mockResolvedValue(true);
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

  it("holds further changes while a save runs and reports its failure once", async () => {
    let fail!: (reason: Error) => void;
    mocks.request.mockImplementation(async (_cwd: string, method: string) => {
      if (method === "pullRequests.guide.settings.get")
        return { global: { enabled: false }, project: null };
      return new Promise((_, reject) => {
        fail = reject;
      });
    });
    await render();
    await vi.waitFor(() => expect(toggle("Review guides")).not.toBeNull());

    await click(toggle("Review guides"));
    await vi.waitFor(() => expect(toggle("Review guides")!.disabled).toBe(true));
    expect(toggle("Own settings for web")!.disabled).toBe(true);

    await act(async () => fail(new Error("Synthetic Host busy")));
    await vi.waitFor(() => expect(toggle("Review guides")!.disabled).toBe(false));
    const title = "Could not save the review guide settings.";
    expect(container.textContent!.split(title)).toHaveLength(2);
  });

  it("does not offer or read a project of a hidden group", async () => {
    mocks.recents = [{ path: "/work/secret" }];
    saveProjectGroups([{ id: "hidden", name: "Hidden", collapsed: false }]);
    saveProjectGroupAssignments({ "/work/secret": "hidden" });
    await hideGroup("hidden");
    await render();
    expect(container.textContent).toContain("Open a project to set up review guides.");
    expect(mocks.request).not.toHaveBeenCalled();
    await act(async () => void (await restoreHiddenGroup("hidden")));
    mocks.recents = [{ path: "/work/web" }];
  });

  it("says when the project's Host cannot write review guides", async () => {
    mocks.hostSupports.mockResolvedValue(false);
    await render();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("on this project's computer to write review guides."),
    );
    expect(toggle("Review guides")).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("offers a retry, not a Host update, when the Host cannot be reached", async () => {
    mocks.hostSupports.mockRejectedValue(new Error("This project's machine is not connected."));
    await render();
    await vi.waitFor(
      () => expect(container.textContent).toContain("Could not read the review guide settings."),
      { timeout: 10_000 },
    );
    expect(container.textContent).not.toContain("to write review guides.");
  }, 15_000);
});
