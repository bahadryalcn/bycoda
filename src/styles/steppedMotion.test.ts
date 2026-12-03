import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const switchSheet = read("src/styles/stepped-motion.css");

/** Each smooth loop and the role it reads; the fallback is the easing used with the switch off. */
const LOOPS = [
  ["src/shared/ui/Spinner.module.css", "spin", "linear"],
  ["src/shared/ui/Spinner.module.css", "pulse", "var(--motion-ease-standard)"],
  ["src/shared/ui/WorkingIndicator.module.css", "pulse", "var(--motion-ease-standard)"],
  ["src/shared/ui/StatusDot.module.css", "ping", "var(--motion-ease-enter)"],
  ["src/features/crews/ui/MemberAvatar.css", "blink", "ease"],
  ["src/shared/ui/arc/button/button.module.css", "spin", "linear"],
  ["src/shared/ui/arc/inline-edit/inline-edit.module.css", "spin", "linear"],
  ["src/shared/ui/arc/line-chart/line-chart.module.css", "breathe", "var(--ease-in-out)"],
  [
    "src/shared/ui/arc/shortcut-recorder/shortcut-recorder.module.css",
    "record",
    "var(--ease-standard)",
  ],
  [
    "src/shared/ui/arc/expanding-button-group/expanding-button-group.module.css",
    "pending",
    "var(--ebg-ease)",
  ],
  ["src/shared/ui/arc/progress/progress.module.css", "progress", "ease-in-out"],
  ["src/shared/ui/arc/skeleton/skeleton.module.css", "shimmer", "ease-in-out"],
] as const;

describe("stepped looping motion", () => {
  it.each(LOOPS)("%s reads the %s role and keeps its own easing as fallback", (file, role, off) => {
    expect(read(file).replace(/\s+/g, " ")).toContain(`var(--motion-step-${role}, ${off})`);
    expect(switchSheet).toMatch(new RegExp(`--motion-step-${role}: steps\\(\\d+\\)`));
  });

  it("defines the roles only behind the opt-in root switch", () => {
    const rules = switchSheet.replace(/\/\*[\s\S]*?\*\//g, "").trim();
    expect(rules.match(/\{/g)).toHaveLength(1);
    expect(rules.startsWith(':root[data-motion-stepped="on"] {')).toBe(true);
    expect(read("src/styles/index.css")).toContain('@import "./stepped-motion.css";');
  });
});
