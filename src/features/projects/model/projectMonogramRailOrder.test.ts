import { describe, expect, it } from "vitest";
import type { ProjectGroup } from "./projectGroups";
import {
  MONOGRAM_MIN_ADJACENT_HUE_GAP,
  assignProjectMonograms,
  hueDistance,
  type MonogramPeer,
} from "./projectMonogram";
import { railMonogramPeers } from "./projectMonogramRailOrder";

const group = (id: string, name: string, memberOrder?: string[]): ProjectGroup => ({
  id,
  name,
  collapsed: false,
  ...(memberOrder ? { memberOrder } : {}),
});
const paths = (...names: string[]) => names.map((name) => ({ path: `/w/${name}` }));
const nameOf = (peer: MonogramPeer) => (typeof peer === "string" ? peer : peer.name);

describe("railMonogramPeers", () => {
  const work = group("work", "Work");
  const lab = group("lab", "Lab");
  const peers = railMonogramPeers({
    pinned: paths("pinned-a", "pinned-b"),
    groups: [
      { group: work, items: paths("api", "web"), workspaceItems: paths("ws-root") },
      { group: lab, parentId: "work", items: paths("sandbox"), workspaceItems: [] },
    ],
    ungrouped: paths("loose-a", "loose-b"),
    projectPeer: (path) => ({
      name: path.slice(3),
      color: path.endsWith("api") ? "#16a34a" : undefined,
    }),
    groupPeer: (item) => item.name,
  });

  it("lists pinned, each group with nested groups after its projects, then ungrouped", () => {
    expect(peers.map(nameOf)).toEqual([
      "pinned-a",
      "pinned-b",
      "Work",
      "api",
      "web",
      "Lab",
      "sandbox",
      "ws-root",
      "loose-a",
      "loose-b",
    ]);
  });

  it("follows a saved member order inside a group", () => {
    const ordered = railMonogramPeers({
      pinned: [],
      groups: [
        {
          group: group("work", "Work", ["/w/api", "group:lab", "/w/web"]),
          items: paths("api", "web"),
          workspaceItems: [],
        },
        { group: lab, parentId: "work", items: [], workspaceItems: [] },
      ],
      ungrouped: [],
      projectPeer: (path) => path.slice(3),
      groupPeer: (item) => item.name,
    });
    expect(ordered.map(nameOf)).toEqual(["Work", "api", "Lab", "web"]);
  });

  it("assigns well-separated hues along the visible order", () => {
    const monograms = assignProjectMonograms(peers);
    const order = peers.map((peer) => monograms.get(nameOf(peer).toLowerCase())!.hue);
    for (let index = 1; index < order.length; index++) {
      expect(hueDistance(order[index - 1], order[index])).toBeGreaterThanOrEqual(
        MONOGRAM_MIN_ADJACENT_HUE_GAP,
      );
    }
  });
});
