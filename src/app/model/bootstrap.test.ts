import { expect, it, vi } from "vitest";
import { bootstrap } from "./bootstrap";

it("shows recovery without mounting on load failure, then mounts once on retry", async () => {
  const error = new Error("App chunk unavailable");
  const mounted: string[] = [];
  const failures: unknown[] = [];
  const mount = (value: string) => mounted.push(value);
  const recover = (reason: unknown) => failures.push(reason);
  await bootstrap(() => Promise.reject(error), mount, recover);
  expect(mounted).toEqual([]);
  expect(failures[0]).toBe(error);

  await bootstrap(() => Promise.resolve("ready"), mount, recover);
  expect(mounted).toEqual(["ready"]);
  expect(failures).toHaveLength(1);
});

it("also recovers if mounting throws", async () => {
  const error = new Error("missing root");
  const recover = vi.fn();
  await bootstrap(
    () => Promise.resolve(null),
    () => {
      throw error;
    },
    recover,
  );
  expect(recover).toHaveBeenCalledWith(error);
});
