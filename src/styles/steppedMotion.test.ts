import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const flat = (path: string) => read(path).replace(/\s+/g, " ");
const bare = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const sheet = bare(read("src/styles/stepped-motion.css")).trim();

const ARC = "src/shared/ui/arc";
const SPINNER = "src/shared/ui/Spinner.module.css";

/** Each functional loop and its step; the fallback is the easing used everywhere else. */
const FUNCTIONAL = [
  [SPINNER, "spin", "linear"],
  [SPINNER, "pulse", "var(--motion-ease-standard)"],
  [`${ARC}/button/button.module.css`, "spin", "linear"],
  [`${ARC}/inline-edit/inline-edit.module.css`, "spin", "linear"],
  [`${ARC}/progress/progress.module.css`, "progress", "ease-in-out"],
  [`${ARC}/line-chart/line-chart.module.css`, "breathe", "var(--ease-in-out)"],
  [`${ARC}/shortcut-recorder/shortcut-recorder.module.css`, "record", "var(--ease-standard)"],
  [`${ARC}/expanding-button-group/expanding-button-group.module.css`, "pending", "var(--ebg-ease)"],
] as const;

/** Decorative loops keep their own timing on every display. */
const DECORATIVE = [
  "src/shared/ui/WorkingIndicator.module.css",
  "src/shared/ui/StatusDot.module.css",
  "src/features/crews/ui/MemberAvatar.css",
  "src/shared/ui/arc/skeleton/skeleton.module.css",
  "src/shared/ui/Skeleton.module.css",
  "src/styles/working-row.css",
  "src/styles/bycoda.css",
  "src/features/sessions/ui/chat-controls.css",
];

describe("stepped feedback loops", () => {
  it.each(FUNCTIONAL)("%s steps %s and keeps %s as its ordinary easing", (file, role, easing) => {
    expect(flat(file)).toContain(`var(--motion-step-${role}, ${easing})`);
    expect(sheet).toMatch(new RegExp(`--motion-step-${role}: steps\\(\\d+\\)`));
  });

  // Without the attribute every step is undefined, so each loop computes its fallback easing:
  // below 120 Hz nothing changes.
  it("defines the steps only under the refresh-rate state", () => {
    expect(sheet.match(/\{/g)).toHaveLength(1);
    expect(sheet.startsWith(':root[data-refresh-limited="on"] {')).toBe(true);
    expect(read("src/styles/index.css")).toContain('@import "./stepped-motion.css";');
    expect(sheet).not.toContain("animation-play-state");
  });

  it.each([...new Set(FUNCTIONAL.map(([file]) => file))])(
    "%s keeps running only when the refresh rate alone turned decoration off",
    (file) => {
      const css = bare(read(file));
      const off = css.match(/data-decorative-motion="off"\][^{]*?\)/g) ?? [];
      expect(off.length).toBeGreaterThan(0);
      expect(css.match(/:not\(\[data-refresh-limited="on"\]\)/g)?.length).toBe(
        css.match(/data-decorative-motion="off"/g)?.length,
      );
      // A hidden window still stops the loop on every display.
      expect(css).not.toMatch(/data-window-visible="off"\]:not/);
    },
  );

  it.each(DECORATIVE)("%s is not stepped and not exempt", (file) => {
    expect(read(file)).not.toMatch(/--motion-step-|data-refresh-limited/);
  });

  it("has no manual switch left", () => {
    expect(read("src/styles/stepped-motion.css")).not.toContain("data-motion-stepped");
    expect(read("src/features/settings/model/decorativeMotion.ts")).not.toMatch(/motionStepped/);
  });

  it("keeps a held skeleton's shimmer paused without !important", () => {
    expect(flat("src/shared/ui/Skeleton.module.css")).toContain(
      ".held.held, .held.held * { animation-play-state: paused; }",
    );
  });

  it("has no unused keyframes or overridden dot timing left", () => {
    expect(read("src/styles/index.css")).not.toMatch(
      /activity-dock-waiting|ui-reduced-pending|terminal-live|steps\(6, jump-none\)/,
    );
  });
});
