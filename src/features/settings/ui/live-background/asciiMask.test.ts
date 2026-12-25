import { describe, expect, it } from "vitest";
import { createAsciiMaskScene } from "./asciiMask";
import type { LiveBackgroundPalette, LiveBackgroundScene } from "./types";

const palette: LiveBackgroundPalette = {
  content: "rgb(200, 200, 200)",
  accent: "rgb(96, 165, 250)",
  monoFont: "monospace",
};

type Mark = { x: number; y: number; alpha: number; color: string };

/** Every dot and glyph of one frame, at its centre. */
function capture(scene: LiveBackgroundScene, time: number, delta: number, presence: number) {
  const marks: Mark[] = [];
  const context = {
    globalAlpha: 1,
    fillStyle: "",
    clearRect() {},
    fillRect(x: number, y: number, w: number, h: number) {
      marks.push({ x: x + w / 2, y: y + h / 2, alpha: this.globalAlpha, color: this.fillStyle });
    },
    fillText(_char: string, x: number, y: number) {
      marks.push({ x, y, alpha: this.globalAlpha, color: this.fillStyle });
    },
  };
  scene.draw(context as unknown as CanvasRenderingContext2D, time, delta, { presence });
  expect(context.globalAlpha).toBe(1);
  return marks;
}

function sceneAt(width: number, height: number) {
  const scene = createAsciiMaskScene(palette);
  scene.resize(width, height);
  return scene;
}

describe("ASCII core scene", () => {
  it("holds a fixed composition at rest, wherever the clock is", () => {
    const scene = sceneAt(1280, 800);
    const rest = capture(scene, 0, 0.1, 0);
    expect(rest.length).toBeGreaterThan(300);
    expect(capture(scene, 500, 0.1, 0)).toEqual(rest);
  });

  it("moves only light during a reply: the marks of the rings never shift", () => {
    const scene = sceneAt(1280, 800);
    const structure = (marks: Mark[]) => marks.filter((mark) => mark.color === palette.content);
    const first = capture(scene, 1, 0.1, 1);
    const later = capture(scene, 2, 0.1, 1);
    expect(later).not.toEqual(first);
    expect(structure(later)).toEqual(structure(first));
  });

  it("changes no mark by a visible jump between frames", () => {
    const scene = sceneAt(1280, 800);
    const lights = (marks: Mark[]) =>
      new Map(
        marks.filter((m) => m.color === palette.accent).map((m) => [`${m.x}:${m.y}`, m.alpha]),
      );
    let previous = lights(capture(scene, 0, 1 / 30, 1));
    for (let frame = 1; frame < 300; frame++) {
      const next = lights(capture(scene, frame / 30, 1 / 30, 1));
      for (const [key, alpha] of next) {
        expect(Math.abs(alpha - (previous.get(key) ?? 0))).toBeLessThan(0.08);
      }
      previous = next;
    }
  });

  it("is centred, frames both flanks and stays quieter behind the reading column", () => {
    const marks = capture(sceneAt(1440, 900), 0, 0, 0).filter((m) => m.color === palette.content);
    const mean = (list: Mark[]) => list.reduce((sum, m) => sum + m.alpha, 0) / list.length;
    expect(marks.reduce((sum, m) => sum + m.x, 0) / marks.length).toBeCloseTo(720, 0);
    expect(Math.min(...marks.map((m) => m.x))).toBeLessThan(1440 * 0.1);
    expect(Math.max(...marks.map((m) => m.x))).toBeGreaterThan(1440 * 0.9);
    const column = marks.filter((m) => Math.abs(m.x - 720) < 170);
    const flanks = marks.filter((m) => Math.abs(m.x - 720) > 450);
    expect(mean(column)).toBeLessThan(mean(flanks) * 0.5);
  });

  it.each([
    [120, 120],
    [390, 800],
    [3440, 300],
    [7680, 4320],
  ])("bounds its work and stays inside a %sx%s pane", (width, height) => {
    const marks = capture(sceneAt(width, height), 0, 0, 1);
    expect(marks.length).toBeGreaterThan(60);
    // Each mark is drawn at most twice: its ink and the light over it.
    expect(marks.length).toBeLessThanOrEqual(3000);
    for (const mark of marks) {
      expect(mark.x).toBeGreaterThanOrEqual(0);
      expect(mark.x).toBeLessThanOrEqual(width);
      expect(mark.y).toBeGreaterThanOrEqual(0);
      expect(mark.y).toBeLessThanOrEqual(height);
    }
  });

  it("paints nothing for an empty pane", () => {
    const scene = sceneAt(1280, 800);
    scene.resize(0, 0);
    expect(capture(scene, 0, 0, 1)).toEqual([]);
  });
});
