// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import {
  Surface,
  surfaceAttributes,
  surfaceRole,
  type SurfaceAppearance,
  type SurfaceVariant,
} from "./Surface";
import styles from "./Surface.module.css";

it.each(["pane", "card"] as const)(
  "divides direct children with the %s frame token",
  (dividers) => {
    expect(surfaceAttributes({ dividers })["data-surface-dividers"]).toBe(dividers);
    expect(renderToStaticMarkup(createElement(Surface, { dividers }))).toContain(
      `data-surface-dividers="${dividers}"`,
    );
  },
);

it("shares adjacent-row separators without adding a frame to the first row", () => {
  expect(surfaceAttributes({ separator: "block" })["data-surface-separator"]).toBe("block");
  expect(renderToStaticMarkup(createElement(Surface, { separator: "block" }))).toContain(
    'data-surface-separator="block"',
  );
});

it("keeps the existing default markup and adds no opt-in attributes", () => {
  expect(renderToStaticMarkup(createElement(Surface, null, "body"))).toBe(
    `<div data-variant="page" data-surface-role="page" data-padding="md" class="${styles.surface}">body</div>`,
  );
});

it("partial appearance adds no layout, frame, padding or implicit role", () => {
  const attributes = surfaceAttributes({}, "flex gap-2");
  expect(attributes.className).toBe(`${styles.appearance} flex gap-2`);
  expect(
    Object.entries(attributes).filter(([key, value]) => key !== "className" && value !== undefined),
  ).toEqual([]);
});

const variants: SurfaceVariant[] = [
  "canvas",
  "workspace-panel",
  "canvas-chat",
  "reading-base",
  "selected",
  "page",
  "card",
  "inset",
  "danger",
  "floating",
];
it.each(variants)("paints %s through the existing semantic ground", (variant) => {
  expect(surfaceAttributes({ variant })["data-surface-variant"]).toBe(variant);
  expect(renderToStaticMarkup(createElement(Surface, { variant }))).toContain(
    `data-variant="${variant}"`,
  );
});

it.each(["none", "pane", "card", "transparent", "danger", "warning", "accent"] as const)(
  "supports opt-in frame %s",
  (frame) => {
    expect(surfaceAttributes({ frame })["data-surface-frame"]).toBe(frame);
    expect(renderToStaticMarkup(createElement(Surface, { frame }))).toContain(
      `data-surface-frame="${frame}"`,
    );
  },
);

it.each([
  "all",
  "block-start",
  "block-end",
  "inline-start",
  "inline-end",
  "block",
  "inline",
  "top",
  "bottom",
  "left",
  "right",
] as const)("keeps the requested frame edges %s", (edge) => {
  expect(surfaceAttributes({ frame: "pane", edge })["data-surface-edge"]).toBe(edge);
  expect(renderToStaticMarkup(createElement(Surface, { edge }))).toContain(
    `data-surface-edge="${edge}"`,
  );
});

it.each(["none", "xs", "sm", "row", "control", "card", "panel", "popup", "pill"] as const)(
  "keeps explicit radius %s separate from layout",
  (radius) => {
    expect(surfaceAttributes({ radius })["data-surface-radius"]).toBe(radius);
    expect(renderToStaticMarkup(createElement(Surface, { radius }))).toContain(
      `data-surface-radius="${radius}"`,
    );
  },
);

it("moves a responsive start frame with the owning layout's stacked flag", () => {
  expect(surfaceAttributes({ frame: "pane", edge: "responsive-start" })["data-surface-edge"]).toBe(
    "responsive-start",
  );
  expect(
    renderToStaticMarkup(createElement(Surface, { frame: "pane", edge: "responsive-start" })),
  ).toContain('data-surface-edge="responsive-start"');
});

it.each(["solid", "dashed"] as const)(
  "supports border style %s without changing width",
  (borderStyle) => {
    const appearance: SurfaceAppearance = { borderStyle };
    expect(surfaceAttributes(appearance)["data-surface-border-style"]).toBe(borderStyle);
    expect(renderToStaticMarkup(createElement(Surface, appearance))).toContain(
      `data-surface-border-style="${borderStyle}"`,
    );
  },
);

it("keeps an icon well at the existing large radius without changing its box", () => {
  expect(surfaceAttributes({ radius: "well" })["data-surface-radius"]).toBe("well");
});

it("draws a circle radius as 50% without a frame or size change", () => {
  expect(surfaceAttributes({ radius: "circle" })["data-surface-radius"]).toBe("circle");
  expect(renderToStaticMarkup(createElement(Surface, { radius: "circle" }))).toContain(
    'data-surface-radius="circle"',
  );
});

const tones = ["neutral", "accent", "info", "success", "warning", "danger"] as const;
it.each(tones)("paints the %s tone as its subtle fill token only", (tone) => {
  expect(surfaceAttributes({ tone })["data-surface-tone"]).toBe(tone);
  expect(renderToStaticMarkup(createElement(Surface, { tone }))).toContain(
    `data-surface-tone="${tone}"`,
  );
});

it.each(tones)("paints the %s tone solid only when toneFill says so", (tone) => {
  expect(surfaceAttributes({ tone, toneFill: "solid" })["data-surface-tone-fill"]).toBe("solid");
  expect(surfaceAttributes({ tone })["data-surface-tone-fill"]).toBeUndefined();
});

it("leaves a tone fill undrawn when the caller's state is off", () => {
  const off = surfaceAttributes({ tone: undefined }, "flex");
  expect(off["data-surface-tone"]).toBeUndefined();
});

it("floats a static panel with the shared elevation token", () => {
  expect(surfaceAttributes({ elevation: "floating" })["data-surface-elevation"]).toBe("floating");
  expect(renderToStaticMarkup(createElement(Surface, { elevation: "floating" }))).toContain(
    'data-surface-elevation="floating"',
  );
});

const rings = ["pane", "accent", "tone-accent", "tone-neutral"] as const;
it.each(rings)("draws the %s ring as an inset one-pixel box-shadow", (ring) => {
  expect(surfaceAttributes({ ring })["data-surface-ring"]).toBe(ring);
  expect(renderToStaticMarkup(createElement(Surface, { ring }))).toContain(
    `data-surface-ring="${ring}"`,
  );
});

it("draws a pane outer ring without adding frame geometry", () => {
  expect(surfaceAttributes({ ring: "pane-outer" })["data-surface-ring"]).toBe("pane-outer");
});

it("keeps the new roles out of the default render", () => {
  expect(renderToStaticMarkup(createElement(Surface, null, "body"))).not.toMatch(
    /data-surface-(tone|elevation|ring)/,
  );
});

it("supports the pane divider token", () => {
  expect(surfaceAttributes({ dividers: "pane" })["data-surface-dividers"]).toBe("pane");
});

it("supports opt-in settings row boundaries", () => {
  expect(surfaceAttributes({ layout: "settings-group" })["data-surface-layout"]).toBe(
    "settings-group",
  );
});

it("supports a combined logical start corner frame", () => {
  expect(surfaceAttributes({ frame: "pane", edge: "start" })["data-surface-edge"]).toBe("start");
});

it("rounds the top of a dock while leaving its bottom square", () => {
  expect(surfaceAttributes({ radius: "dock-top" })["data-surface-radius"]).toBe("dock-top");
});

it("supports the 1.5px base cutout frame", () => {
  expect(surfaceAttributes({ frame: "base-cutout" })["data-surface-frame"]).toBe("base-cutout");
});

it("supports an inset keyboard focus ring on a scrollable surface", () => {
  expect(surfaceAttributes({ focusRing: "inset" })["data-surface-focus-ring"]).toBe("inset");
});

it("supports the field radius and flat settings group corners", () => {
  expect(
    surfaceAttributes({ radius: "field", layout: "settings-group-flat" })["data-surface-radius"],
  ).toBe("field");
});

it("supports transparency checkerboards", () => {
  expect(surfaceAttributes({ variant: "transparency-grid" })["data-surface-variant"]).toBe(
    "transparency-grid",
  );
});

it("outlines a selected document cell without altering focus state", () => {
  expect(surfaceAttributes({ selectionRing: "document" })["data-surface-selection-ring"]).toBe(
    "document",
  );
});

it("supports pane hairlines between adjacent opted-in rows", () => {
  expect(surfaceAttributes({ separator: "pane-block" })["data-surface-separator"]).toBe(
    "pane-block",
  );
});

it("supports adjacent settings rows without group corners", () => {
  expect(surfaceAttributes({ layout: "settings-rows" })["data-surface-layout"]).toBe(
    "settings-rows",
  );
});

it("supports account-list dividers without dividing empty-to-editor", () => {
  expect(surfaceAttributes({ layout: "settings-account-list" })["data-surface-layout"]).toBe(
    "settings-account-list",
  );
});

it.each(["neutral-hover", "info-foreground"] as const)("uses existing %s fill", (variant) => {
  expect(surfaceAttributes({ variant })["data-surface-variant"]).toBe(variant);
});

it("frames a detaching surface with the existing focus color", () => {
  expect(surfaceAttributes({ frame: "focus" })["data-surface-frame"]).toBe("focus");
});

it("keeps a sticky top mask in the base background without adding layout", () => {
  expect(surfaceAttributes({ elevation: "sticky-mask" })["data-surface-elevation"]).toBe(
    "sticky-mask",
  );
});

it("supports responsive end frames and muted marker frames", () => {
  expect(surfaceAttributes({ frame: "muted", edge: "responsive-end" })["data-surface-edge"]).toBe(
    "responsive-end",
  );
});

it("supports right control corners", () => {
  expect(surfaceAttributes({ radius: "right-control" })["data-surface-radius"]).toBe(
    "right-control",
  );
});

it.each(["attachment", "accent-marker", "selection"] as const)(
  "preserves %s existing consumer fill",
  (variant) => {
    expect(surfaceAttributes({ variant })["data-surface-variant"]).toBe(variant);
  },
);

it("preserves the two-pixel base outer cutout", () => {
  expect(surfaceAttributes({ ring: "base-outer" })["data-surface-ring"]).toBe("base-outer");
});

it("supports token-based inset focus for interactive previews", () => {
  expect(surfaceAttributes({ focusRing: "preview-inset" })["data-surface-focus-ring"]).toBe(
    "preview-inset",
  );
});

it("supports an outer focus outline for the gradient dial", () => {
  expect(surfaceAttributes({ focusRing: "outer" })["data-surface-focus-ring"]).toBe("outer");
});

it("frames color stops with the strong content boundary", () => {
  expect(surfaceAttributes({ frame: "content-strong" })["data-surface-frame"]).toBe(
    "content-strong",
  );
});

it.each(["on-solid", "user-color"] as const)("supports %s static ground", (variant) => {
  expect(surfaceAttributes({ variant })["data-surface-variant"]).toBe(variant);
});

it.each(["chat-start", "chat-end"] as const)("preserves %s message corner roles", (radius) => {
  expect(surfaceAttributes({ radius })["data-surface-radius"]).toBe(radius);
});

it("supports the settings preview corner", () => {
  expect(surfaceAttributes({ radius: "preview" })["data-surface-radius"]).toBe("preview");
});

it.each(["chat-control-start", "chat-control-end"] as const)(
  "preserves %s message corner role",
  (radius) => {
    expect(surfaceAttributes({ radius })["data-surface-radius"]).toBe(radius);
  },
);

it("supports settings search reveal and marked provider sibling boundaries", () => {
  expect(surfaceAttributes({ reveal: "row" })["data-surface-reveal"]).toBe("row");
});

it("supports evidence rails and marked frames", () => {
  expect(surfaceAttributes({ variant: "neutral-boundary", frame: "neutral-marker" })).toMatchObject(
    {
      "data-surface-variant": "neutral-boundary",
      "data-surface-frame": "neutral-marker",
    },
  );
});

it.each(["drop-line", "drop-blocked"] as const)("supports %s pane drop indicator", (variant) => {
  expect(surfaceAttributes({ variant })["data-surface-variant"]).toBe(variant);
});

it.each(["diff-add", "diff-delete"] as const)(
  "tints %s rows so their code stays readable",
  (variant) => {
    expect(surfaceAttributes({ variant })["data-surface-variant"]).toBe(variant);
  },
);

it("preserves the panel-colored two-pixel face cutout", () => {
  expect(surfaceAttributes({ ring: "panel-outer" })["data-surface-ring"]).toBe("panel-outer");
});

it("maps containers onto four roles and drops a same-role nested paint", () => {
  expect(surfaceRole("page")).toBe("page");
  expect(surfaceRole("card")).toBe("card");
  expect(surfaceRole("inset")).toBe("inset");
  expect(surfaceRole("floating")).toBe("floating");
  expect(surfaceRole("canvas")).toBe("page");
  expect(surfaceRole("diff-add")).toBeUndefined();
  expect(surfaceAttributes({ variant: "inset" })["data-surface-role"]).toBe("inset");
});
