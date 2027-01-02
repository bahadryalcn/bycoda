import { expect, it } from "vitest";
import { organizationForAssistant, validateRoomOrganization } from "./assistant-room-organization";

it("puts what the project holds before the lists of looks, and keeps every icon ID", () => {
  const icons = Array.from({ length: 100 }, (_, i) => ({ id: `icon-${i}`, label: `Icon ${i}` }));
  const read = organizationForAssistant({
    name: "App",
    appearanceOptions: { icons, colors: [{ index: 0, color: "#111111" }] },
    folders: [{ id: "f", name: "Work" }],
    sessions: [{ id: "s", title: "Fix login" }],
  });
  const text = JSON.stringify(read);
  expect(text.indexOf("Fix login")).toBeLessThan(text.indexOf("icon-0"));
  expect(read).toMatchObject({
    folders: [{ id: "f", name: "Work" }],
    appearanceOptions: {
      icons: icons.map(({ id }) => id),
      colors: [{ index: 0, color: "#111111" }],
    },
  });
  expect(organizationForAssistant(null)).toBeNull();
});

it("binds an organization write to its request and rejects injected target identity", () => {
  const input = {
    requestId: "original",
    expectedRevision: "a".repeat(64),
    change: { kind: "projectName", name: "Name" },
  };
  expect(validateRoomOrganization("projects.organization.patch", input, "original")).toEqual(input);
  expect(() => validateRoomOrganization("projects.organization.patch", input, "other")).toThrow(
    "identity changed",
  );
  expect(() =>
    validateRoomOrganization(
      "projects.organization.patch",
      { ...input, cwd: "/foreign" },
      "original",
    ),
  ).toThrow();
  expect(() =>
    validateRoomOrganization("projects.organization.read", { projectId: "forged" }, "r"),
  ).toThrow();
});
