// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DraftProjectPicker } from "./DraftProjectPicker";

const state = vi.hoisted(() => ({ listed: [] as { path: string }[] }));
vi.mock("../../group-lock/public/useGroupLock", () => ({ useLockSnapshot: () => ({}) }));
vi.mock("../../group-lock/public/lockState", () => ({
  isProjectLockedIn: (_: unknown, path: string) => path.endsWith("locked"),
}));
vi.mock("../../projects/public/recents", async (original) => ({
  ...(await original<typeof import("../../projects/public/recents")>()),
  useRecents: () =>
    [
      "G:/work/shop",
      "G:/work/locked",
      "remote://build/work/shop",
      "remote://build/work/locked",
    ].map((path) => ({ path, openedAt: 1 })),
}));
vi.mock("../../connections/public/remoteProjects", async (original) => ({
  ...(await original<typeof import("../../connections/public/remoteProjects")>()),
  useRemoteProjectsOn: () => [
    { key: "remote://build/work/remembered" },
    { key: "remote://build/work/remembered-locked" },
  ],
}));
vi.mock("../../connections/public/connections", () => ({
  cachedRemoteCapabilities: () => [],
  loadRemoteCapabilities: async () => [],
  useRemoteMachines: () => ({ machines: [{ id: "build", environmentId: "build" }] }),
}));
vi.mock("../../projects/public/SearchableProjectPicker", () => ({
  SearchableProjectPicker: ({ recents }: { recents: { path: string }[] }) => {
    state.listed = recents;
    return null;
  },
}));

it("leaves locked projects out, on this computer and on another one", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const show = (environmentId?: string) =>
    act(async () =>
      root.render(
        createElement(DraftProjectPicker, { cwd: "~", environmentId, onProjectChange: () => {} }),
      ),
    );
  const paths = () => state.listed.map((project) => project.path);
  try {
    await show();
    expect(paths()).toContain("G:/work/shop");
    expect(paths()).not.toContain("G:/work/locked");
    await show("build");
    expect(paths()).toEqual(["remote://build/work/shop", "remote://build/work/remembered"]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
