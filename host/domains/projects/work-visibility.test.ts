import { expect, it, vi } from "vitest";
import { createWorkAccess, workVisibility, type WorkVisibility } from "./work-visibility";
import { createHostWorkService } from "../work/service";

const context = { authorized: async () => true, principalId: "phone" };
const directory = (ids: string[], privacyReady = true) =>
  workVisibility({
    version: 1,
    privacyReady,
    groups: [],
    projects: privacyReady
      ? ids.map((id) => ({ id, cwd: `/${id}`, name: id, registered: true }))
      : [],
  });

it("rechecks only the touched projects and ignores a missing directory", async () => {
  let current: WorkVisibility = directory(["a", "b"]);
  const access = createWorkAccess(async () => current, context);
  await access.admit();
  access.touch(["a"]);
  current = directory(["a"]);
  expect(await access.retained()).toBe(true);
  current = directory([], false);
  expect(await access.retained()).toBe(true);
  expect((await access.latest())?.projectIds).toEqual(new Set(["a", "b"]));
  current = directory(["b", "c"]);
  expect(await access.retained()).toBe(false);
  // What appeared after admission stays out; what is excluded now is dropped.
  expect((await access.latest())?.projectIds).toEqual(new Set(["b"]));
});

it("admits nothing while the directory is missing", async () => {
  const access = createWorkAccess(async () => directory([], false), context);
  expect((await access.admit())?.projectIds.size).toBe(0);
});

it.each([
  { name: "an unrelated lock", next: directory(["a"]), delivered: true },
  { name: "a missing desktop beat", next: directory([], false), delivered: true },
  { name: "a lock of its own project", next: directory(["b"]), delivered: false },
])("after $name an admitted write is delivered: $delivered", async ({ next, delivered }) => {
  let current = directory(["a", "b"]);
  let check: () => Promise<boolean> = async () => true;
  const effect = vi.fn();
  const work = createHostWorkService({
    visibility: async () => current,
    withAuthorization: (authorized, run) => {
      check = authorized;
      return run();
    },
    compose: async () => {
      current = next;
      if (!(await check())) throw new Error("revoked");
      effect();
      return { kind: "task", id: "t" };
    },
    createdNothing: (error): error is Error => error instanceof RangeError,
  });
  const result = work.compose(
    {
      draft: {
        requestId: "request-a",
        request: "Fix it.",
        projectIds: ["a"],
        shape: "task",
        when: { kind: "now" },
        execution: { harness: "claude", model: "claude:test", runtimeMode: "auto" },
        origin: { kind: "board" },
      },
    },
    context,
  );
  if (delivered) await expect(result).resolves.toMatchObject({ id: "t" });
  else await expect(result).rejects.toThrow("revoked");
  expect(effect).toHaveBeenCalledTimes(delivered ? 1 : 0);
});
