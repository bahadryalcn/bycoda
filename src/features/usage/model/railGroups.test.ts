import { expect, it, vi } from "vitest";
import { railGroupLookup } from "./railGroups";

const owner = vi.hoisted(() => vi.fn<(path: string) => string | undefined>());
vi.mock("../../projects/model/projectGroups", () => ({
  loadProjectGroups: () => [],
  loadProjectGroupAssignments: () => ({}),
  projectGroupTree: () => [{ group: { id: "team" }, label: "Team" }],
  projectOwnerGroupId: owner,
}));

it("resolves each path once per snapshot, including projects with no group", () => {
  owner.mockImplementation((path) => (path === "assigned" ? "team" : undefined));
  const lookup = railGroupLookup();
  for (let i = 0; i < 2; i++) {
    expect(lookup("assigned")).toEqual({ id: "team", name: "Team" });
    expect(lookup("other")).toBeNull();
  }
  expect(owner).toHaveBeenCalledTimes(2);
  owner.mockReturnValue("team");
  expect(railGroupLookup()("other")).toEqual({ id: "team", name: "Team" });
});
