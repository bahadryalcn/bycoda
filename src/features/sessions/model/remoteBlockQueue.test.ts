import { expect, it } from "vitest";
import { createLoadQueue } from "./remoteBlockQueue";

it("runs a bounded number of loads, newest request first, and drops cancelled ones", async () => {
  const queue = createLoadQueue(1);
  const started: string[] = [];
  const finish = new Map<string, () => void>();
  const load = (name: string) => () =>
    new Promise<void>((resolve) => {
      started.push(name);
      finish.set(name, resolve);
    });
  queue(load("oldest"));
  queue(load("middle"));
  const cancel = queue(load("cancelled"));
  queue(load("newest"));
  cancel();
  expect(started).toEqual(["oldest"]);
  finish.get("oldest")!();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(started).toEqual(["oldest", "newest"]);
  finish.get("newest")!();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(started).toEqual(["oldest", "newest", "middle"]);
});

it("keeps going after a failed load", async () => {
  const queue = createLoadQueue(1);
  const started: string[] = [];
  queue(() => Promise.reject(new Error("offline")));
  queue(async () => {
    started.push("next");
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(started).toEqual(["next"]);
});
