import { expect, it } from "vitest";
import { AssistantOperators, type AssistantOperator } from "./assistant-operator";

const operators = () =>
  new AssistantOperators((error) => {
    throw error;
  });

it("promises words only while a loop reads them", async () => {
  const running = operators();
  let operator!: AssistantOperator;
  let end!: () => void;
  const work = running.run("room", "task", async (own) => {
    operator = own;
    await new Promise<void>((resolve) => (end = resolve));
  });
  let answered = false;
  const early = running.steer("room", "First").finally(() => (answered = true));
  await new Promise((resolve) => setImmediate(resolve));
  // The request may still turn out to need no loop at all.
  expect(answered).toBe(false);
  expect(operator.takeSteering()).toEqual([]);
  expect(await early).toEqual({ taskId: "task" });
  expect(await operator.settle()).toBe(false);
  expect(operator.takeSteering()).toEqual(["First"]);
  expect(await operator.settle()).toBe(true);
  expect(await running.steer("room", "Late")).toBeUndefined();
  end();
  await work;

  const plain = running.run("room", "plain", async (own) => {
    await new Promise((resolve) => setImmediate(resolve));
    await own.settle();
  });
  expect(await running.steer("room", "Too early")).toBeUndefined();
  await plain;
});

it("settles only after words that are being saved have arrived", async () => {
  const running = operators();
  await running.run("room", "task", async (operator) => {
    operator.takeSteering();
    let saved!: (value: string) => void;
    const save = () => new Promise<string>((resolve) => (saved = resolve));
    const steered = running.steer("room", "Also this", save, "key");
    await Promise.resolve();
    const settled = operator.settle();
    saved("message");
    expect(await settled).toBe(false);
    expect(await steered).toEqual({ taskId: "task", saved: "message" });
    expect(operator.takeSteering()).toEqual(["Also this"]);
  });
});
