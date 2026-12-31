import { expect, it } from "vitest";
import { voiceTurnFacts } from "./voice-turn-facts";

const projects = async () => [
  { id: "p1", name: "Bycoda" },
  { id: "p2", name: "Garden planner" },
];
const windows = async () => [
  { app: "Notes", title: "Shopping list" },
  { app: "Google Chrome", title: "Weather", foreground: true },
];

it("names what is open and exists here, without changing the owner's words", async () => {
  const facts = await voiceTurnFacts("Baykoda projesini Chrome'da aç", { projects, windows });
  expect(facts.foreground).toEqual({ app: "Google Chrome", title: "Weather" });
  expect(facts.soundsLike).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "project", id: "p1", name: "Bycoda", heard: "Baykoda" }),
      expect.objectContaining({ kind: "app", name: "Google Chrome" }),
    ]),
  );
  expect(facts.soundsLike!.some(({ name }) => name === "Garden planner")).toBe(false);
});

it("adds no names for a request that contains none", async () => {
  const facts = await voiceTurnFacts("Yarın hava nasıl olacak?", { projects, windows });
  expect(facts).not.toHaveProperty("soundsLike");
});

it("does not hold the request up for a refused or slow desktop", async () => {
  const refused = await voiceTurnFacts("Open Bycoda", {
    projects,
    windows: async () => {
      throw new Error("Computer Use is off.");
    },
  });
  expect(refused).toEqual({ soundsLike: [expect.objectContaining({ id: "p1" })] });
  expect(
    await voiceTurnFacts("Open Bycoda", { projects, windows: () => new Promise(() => {}) }, 20),
  ).toEqual(refused);
});

it("looks at a bounded part of a long request and a long list", async () => {
  let read = 0;
  const many = Array.from({ length: 5_000 }, (_, i) => ({
    id: `p${i}`,
    get name() {
      read++;
      return `Garden ${i}`;
    },
  }));
  await voiceTurnFacts("please look at the thing we discussed ".repeat(200), {
    projects: async () => many,
    windows,
  });
  expect(read).toBeLessThanOrEqual(5_000);
});
