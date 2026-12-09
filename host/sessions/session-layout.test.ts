import { describe, expect, it } from "vitest";
import { parseSessionLayout } from "./session-layout";

describe("desktop session layout validation", () => {
  const layout = {
    folders: [
      {
        id: "f",
        name: "Folder",
        sessionIds: ["s", "s"],
        collapsed: true,
        parentId: "p",
        ordered: true,
      },
    ],
    order: { loose: ["s", "s"] },
  };
  it("copies only bounded typed organization and removes duplicate members", () => {
    expect(parseSessionLayout({ ...layout, credentials: "never copy" })).toEqual({
      folders: [{ ...layout.folders[0], sessionIds: ["s"] }],
      order: { loose: ["s"] },
    });
  });
  it("keeps a folder color as hex and drops anything else", () => {
    const color = (value: unknown) =>
      parseSessionLayout({ ...layout, folders: [{ ...layout.folders[0], color: value }] })
        ?.folders[0];
    expect(color("#aabbcc")?.color).toBe("#aabbcc");
    expect(color("hsl(0 100% 50%)")?.color).toBe("#ff0000");
    for (const bad of ["url(x)", 4, undefined]) expect(color(bad)).not.toHaveProperty("color");
  });
  it("keeps a valid folder icon glyph and drops malformed icon payloads", () => {
    const icon = (value: unknown) =>
      parseSessionLayout({ ...layout, folders: [{ ...layout.folders[0], icon: value }] })
        ?.folders[0];
    expect(icon({ path: "M1 1H23V23H1Z", highlight: "#ffffff" })?.icon).toEqual({
      path: "M1 1H23V23H1Z",
      highlight: "#ffffff",
    });
    for (const bad of [
      { path: "<script>", highlight: "#ffffff" },
      { path: "M1 1H23Z", highlight: "not-a-color" },
      "bug",
    ]) {
      expect(icon(bad)).not.toHaveProperty("icon");
    }
  });
  it("drops malformed or oversized optional layouts", () => {
    expect(parseSessionLayout({ ...layout, order: { loose: [42] } })).toBeUndefined();
    expect(
      parseSessionLayout({ ...layout, folders: [...layout.folders, ...layout.folders] }),
    ).toBeUndefined();
    expect(
      parseSessionLayout({ ...layout, folders: [{ ...layout.folders[0], name: "bad\0name" }] }),
    ).toBeUndefined();
    expect(
      parseSessionLayout({ ...layout, folders: Array(10001).fill(layout.folders[0]) }),
    ).toBeUndefined();
    expect(
      parseSessionLayout({ ...layout, folders: [{ ...layout.folders[0], parentId: "f" }] }),
    ).toBeUndefined();
    expect(
      parseSessionLayout({
        ...layout,
        folders: Array.from({ length: 5 }, (_, i) => ({
          id: `f${i}`,
          name: "Folder",
          sessionIds: [],
          collapsed: false,
          ...(i ? { parentId: `f${i - 1}` } : {}),
        })),
      }),
    ).toBeUndefined();
  });
});
