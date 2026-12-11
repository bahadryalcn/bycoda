import { describe, expect, it } from "vitest";
import type { OwnerSecret } from "./secretsClient";
import { filterSecretGroups, groupSecretsByProject } from "./secretsGroups";

const secret = (over: Partial<OwnerSecret>): OwnerSecret => ({
  secretRef: "r",
  projectId: "p1",
  name: "api",
  purpose: "",
  createdAt: 1,
  expiresAt: null,
  materialized: false,
  ...over,
});

describe("groupSecretsByProject", () => {
  it("groups by project, sorts projects by name and secrets newest first", () => {
    const groups = groupSecretsByProject(
      [
        secret({ secretRef: "a", projectId: "p2", createdAt: 5 }),
        secret({ secretRef: "b", projectId: "p1", createdAt: 1 }),
        secret({ secretRef: "c", projectId: "p1", createdAt: 9 }),
      ],
      new Map([
        ["p1", "Zeta"],
        ["p2", "Alpha"],
      ]),
    );
    expect(groups.map((group) => group.title)).toEqual(["Alpha", "Zeta"]);
    expect(groups[1].secrets.map((entry) => entry.secretRef)).toEqual(["c", "b"]);
  });

  it("falls back to the project id when the project is unknown", () => {
    expect(groupSecretsByProject([secret({ projectId: "gone" })], new Map())[0].title).toBe("gone");
  });
});

describe("filterSecretGroups", () => {
  const groups = groupSecretsByProject(
    [
      secret({ secretRef: "a", projectId: "p1", name: "DB_PASSWORD", purpose: "Production login" }),
      secret({ secretRef: "b", projectId: "p1", name: "API_KEY" }),
      secret({ secretRef: "c", projectId: "p2", name: "STRIPE_KEY" }),
    ],
    new Map([
      ["p1", "clinic"],
      ["p2", "portal"],
    ]),
  );

  it("returns every group for a blank query", () => {
    expect(filterSecretGroups(groups, "  ")).toBe(groups);
  });

  it("keeps all secrets of a project whose title matches", () => {
    const found = filterSecretGroups(groups, "CLIN");
    expect(found.map((group) => group.title)).toEqual(["clinic"]);
    expect(found[0].secrets).toHaveLength(2);
  });

  it("keeps only matching secrets by name or purpose and drops empty groups", () => {
    expect(
      filterSecretGroups(groups, "stripe").map((group) => [group.title, group.secrets.length]),
    ).toEqual([["portal", 1]]);
    const byPurpose = filterSecretGroups(groups, "production");
    expect(byPurpose[0].secrets.map((entry) => entry.secretRef)).toEqual(["a"]);
    expect(filterSecretGroups(groups, "nothing-here")).toEqual([]);
  });
});
