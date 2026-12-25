import { describe, expect, it } from "vitest";
import { EDGE_SCENES } from "../../model/themeRanges";
import { createCodeShadowScene } from "./codeShadow";
import { createEdgeScene } from "./edgeScenes";
import { createNeuralTreeScene } from "./neuralTree";
import { createSilhouetteScene } from "./silhouette";
import { createStillnessScene } from "./stillness";
import { createThoughtWeaverScene } from "./thoughtWeaver";
import type { LiveBackgroundPalette } from "./types";

const palette: LiveBackgroundPalette = {
  content: "content-token",
  accent: "accent-token",
  monoFont: "monospace",
};

const gradient = { addColorStop() {} };

/** Capture rendered geometry and paint state, without a real GPU or timing loop. */
function recordingContext() {
  const calls: unknown[][] = [];
  const context = new Proxy({} as CanvasRenderingContext2D, {
    get(_target, key) {
      if (key === "createLinearGradient" || key === "createConicGradient") return () => gradient;
      return (...args: unknown[]) => calls.push([key, ...args]);
    },
    set(_target, key, value) {
      calls.push([key, value]);
      return true;
    },
  });
  return { context, calls };
}

const scenes = [
  ["silhouette", createSilhouetteScene],
  ["code shadow", createCodeShadowScene],
  ["stillness", createStillnessScene],
  ["neural tree", createNeuralTreeScene],
  ["thought weaver", createThoughtWeaverScene],
  ...EDGE_SCENES.map(
    (name) => [name, (colors: LiveBackgroundPalette) => createEdgeScene(name, colors)] as const,
  ),
] as const;

describe.each(scenes)("%s conversation response", (name, createScene) => {
  it("keeps idle artwork fixed regardless of elapsed time", () => {
    const scene = createScene(palette);
    scene.resize(1440, 900);
    const first = recordingContext();
    const later = recordingContext();
    scene.draw(first.context, 0, 0.1, { presence: 0 });
    scene.draw(later.context, 100, 0.1, { presence: 0 });
    expect(later.calls).toEqual(first.calls);
  });

  it("moves visible artwork during a reply", () => {
    const scene = createScene(palette);
    scene.resize(1440, 900);
    const first = recordingContext();
    const later = recordingContext();
    scene.draw(first.context, 0.12, 0.1, { presence: 1 });
    scene.draw(later.context, 0.42, 0.1, { presence: 1 });
    // These figures hold still on purpose: only light and dot size travel.
    const still = name === "silhouette" || name === "stillness";
    const moving = ["fillText", "arc", "moveTo", "lineTo", "bezierCurveTo"];
    if (still) moving.push("globalAlpha", "fillRect");
    const geometry = (calls: unknown[][]) =>
      calls.filter(([call]) => moving.includes(call as string));
    expect(geometry(later.calls)).not.toEqual(geometry(first.calls));
  });

  it("bounds drawing work when the pane grows", () => {
    const scene = createScene(palette);
    const normal = recordingContext();
    const large = recordingContext();
    scene.resize(1440, 900);
    scene.draw(normal.context, 0, 0, { presence: 1 });
    scene.resize(14400, 9000);
    scene.draw(large.context, 0, 0, { presence: 1 });
    expect(large.calls.length).toBeLessThanOrEqual(normal.calls.length + 30);
    expect(large.calls.length).toBeLessThan(5000);
  });
});

describe.each([
  // Half width, top and bottom of a zone well inside the body in a 1280 x 800 pane.
  ["silhouette", createSilhouetteScene, [100, 170, 780]],
  ["code shadow", createCodeShadowScene, [50, 130, 780]],
  ["stillness", createStillnessScene, [28, 165, 650]],
] as const)("%s figure", (_name, createScene, [halfWidth, top, bottom]) => {
  /** Total opacity of everything painted, whatever kind of mark the scene uses. */
  const ink = (calls: unknown[][]) => {
    let alpha = 1;
    let total = 0;
    for (const [name, value] of calls) {
      if (name === "globalAlpha") alpha = value as number;
      if (["fillText", "fillRect", "stroke"].includes(name as string)) total += alpha;
    }
    return total;
  };

  it("appears only during a reply and leaves the pane empty at rest", () => {
    const scene = createScene(palette);
    scene.resize(1440, 900);
    const initial = recordingContext();
    const active = recordingContext();
    const resting = recordingContext();
    scene.draw(initial.context, 0, 0, { presence: 0 });
    scene.draw(active.context, 0.15, 0.1, { presence: 1 });
    scene.draw(resting.context, 8, 0.1, { presence: 0 });
    expect(initial.calls.map(([name]) => name)).toEqual(["clearRect"]);
    expect(ink(active.calls)).toBeGreaterThan(5);
    expect(resting.calls).toEqual(initial.calls);
  });

  it("kindles gradually as the reply fades in", () => {
    const scene = createScene(palette);
    scene.resize(1440, 900);
    const faint = recordingContext();
    const full = recordingContext();
    scene.draw(faint.context, 1, 0, { presence: 0.25 });
    scene.draw(full.context, 1, 0, { presence: 1 });
    expect(ink(faint.calls)).toBeGreaterThan(0);
    expect(ink(faint.calls)).toBeLessThan(ink(full.calls) * 0.6);
  });

  it("keeps the figure featureless: marks surround the body and never fill it", () => {
    const scene = createScene(palette);
    scene.resize(1280, 800);
    for (const time of [0, 3, 11]) {
      const { context, calls } = recordingContext();
      scene.draw(context, time, 0.1, { presence: 1, energy: 1 });
      const marks = calls.flatMap(([name, ...args]) => {
        if (name === "fillText") return [[args[1], args[2], 0, 0] as number[]];
        return name === "fillRect" ? [args as number[]] : [];
      });
      const within = ([x, y, w, h]: number[], from: number, to: number) =>
        x! + w! > from && x! < to && y! + h! > top && y! < bottom;
      expect(marks.filter((m) => within(m, 640 - halfWidth, 640 + halfWidth))).toEqual([]);
      expect(marks.filter((m) => within(m, 0, 400)).length).toBeGreaterThan(10);
      expect(marks.filter((m) => within(m, 880, 1280)).length).toBeGreaterThan(10);
    }
  });
});
