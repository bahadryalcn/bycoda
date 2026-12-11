import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MONOGRAM_SHAPE_PATH, MONOGRAM_TYPOGRAPHY } from "../model/projectMonogram";
import { ProjectMascot } from "./ProjectMascot";

describe("project icon renderer", () => {
  it("renders a vivid solid-color uppercase monogram automatically when no explicit sigil is set", () => {
    const html = renderToStaticMarkup(createElement(ProjectMascot, { project: "pf-api" }));
    expect(html).toContain('data-project-monogram="PA"');
    expect(html).toContain('data-project-icon="monogram:PA"');
    expect(html).toContain("<text");
    expect(html).toContain("PA</text>");
    expect(html).not.toContain("<use");
    expect(html).not.toContain("linearGradient");
    expect(html).not.toContain("bycoda-sigil-active");
  });

  it("keeps explicit color overrides on monograms and separate SVG clip references on sigils", () => {
    const monograms = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(ProjectMascot, { project: "one", color: "#123456" }),
        createElement(ProjectMascot, { project: "two", color: "#654321" }),
      ),
    );
    expect(monograms).toContain('data-project-color="#123456"');
    expect(monograms).toContain('data-project-color="#654321"');

    const sigils = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(ProjectMascot, { project: "one", name: "weave" }),
        createElement(ProjectMascot, { project: "two", name: "orbit" }),
      ),
    );
    const ids = [...sigils.matchAll(/<clipPath id="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(sigils).toContain(`url(#${id})`);
  });

  it("reuses the code glyph artwork when an explicit sigil name or sigil variant is passed", () => {
    const html = renderToStaticMarkup(
      createElement(ProjectMascot, { project: "web", name: "weave" }),
    );
    expect(html).toContain('data-project-icon-label="Web / Frontend"');
    expect(html).toContain("<use");
    expect(html).not.toContain("<text");
    expect(html).toContain("clipPath");
    expect(html).toContain("#60a5fa");
    expect(html).not.toContain("bycoda-sigil-active");

    const crewFallback = renderToStaticMarkup(
      createElement(ProjectMascot, { project: "crew-1", variant: "sigil" }),
    );
    expect(crewFallback).toContain("<use");
  });

  it("tone gives the symbol a shared ink instead of its palette; color still wins", () => {
    const toned = renderToStaticMarkup(
      createElement(ProjectMascot, { project: "web", name: "weave", tone: "muted" }),
    );
    expect(toned).toContain('data-tone="muted"');
    expect(toned).not.toContain("#60a5fa");
    expect(toned).toContain("--sigil-hi:currentColor");
    const colored = renderToStaticMarkup(
      createElement(ProjectMascot, { project: "web", tone: "muted", color: "#123456" }),
    );
    expect(colored).not.toContain("data-tone");
    expect(colored).toContain('data-project-color="#123456"');
  });

  it("draws every monogram with the same rounded-square shape and typography", () => {
    const projects = ["pf-api", "my-wiki", "x", "bycoda", "Work", "analytics", "ŞÖ-lab"];
    for (const project of projects) {
      const html = renderToStaticMarkup(createElement(ProjectMascot, { project }));
      expect(html).toContain(`d="${MONOGRAM_SHAPE_PATH}"`);
      expect(html).toContain(`font-weight="${MONOGRAM_TYPOGRAPHY.fontWeight}"`);
      expect(html).toContain(`font-size="${MONOGRAM_TYPOGRAPHY.fontSize}"`);
      expect(html).toContain(`letter-spacing="${MONOGRAM_TYPOGRAPHY.letterSpacing}"`);
      expect(html).not.toContain("data-project-monogram-shape");
    }
  });
});
