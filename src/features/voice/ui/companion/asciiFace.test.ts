import { expect, it } from "vitest";
import { assistantAsciiPaths } from "./asciiFace";
it("rotates and morphs the same dots into ASCII glyphs only while the assistant responds", () => {
  const sphere = assistantAsciiPaths(0, 0).join("");
  const face = assistantAsciiPaths(0.6, 1).join("");
  expect(sphere).not.toBe(assistantAsciiPaths(0.6, 0).join(""));
  expect(sphere).not.toContain("q.18 .27");
  expect(face).toContain("q.18 .27");
  const transition = assistantAsciiPaths(0.6, 0.55).join("");
  expect(transition.match(/M/g)).toHaveLength(sphere.match(/M/g)!.length);
  expect(face).not.toMatch(/NaN|Infinity/);
});

it("opens the lips locally while keeping the brow and sphere steady", () => {
  const coordinates = (speech: number) =>
    [
      ...assistantAsciiPaths(0.1, 1, speech)
        .join("")
        .matchAll(/M([\d.]+) ([\d.]+)/g),
    ].map(([, x, y]) => [Number(x), Number(y)]);
  const resting = coordinates(0),
    speaking = coordinates(1);
  const moved = resting.filter(
    ([x, y], i) => Math.abs(speaking[i][1] - y) > 0.5 && speaking[i][0] === x,
  );
  expect(moved.length).toBeGreaterThan(10);
  expect(moved.every(([x, y]) => x > 25 && x < 60 && y > 62 && y < 81)).toBe(true);
  expect(assistantAsciiPaths(0.1, 0, 1)).toEqual(assistantAsciiPaths(0.1, 0, 0));
});

it("varies stroke lengths even while the silent face is fully formed", () => {
  const lengths = (angle: number) =>
    assistantAsciiPaths(angle, 1, 0)
      .join("")
      .match(/[hv]\d+\.\d+/g);
  expect(lengths(0.2)).not.toEqual(lengths(0.9));
});

it("reveals the opposite cheek and returns to the original side", () => {
  const meanX = (angle: number) => {
    const positions = [
      ...assistantAsciiPaths(angle, 1)
        .join("")
        .matchAll(/M([\d.]+)/g),
    ];
    return positions.reduce((sum, match) => sum + Number(match[1]), 0) / positions.length;
  };
  expect(meanX(7.5)).toBeLessThan(meanX(1) - 10);
  expect(meanX(12)).toBeCloseTo(meanX(1), -1);
});
