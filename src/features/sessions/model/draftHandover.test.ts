import { expect, it } from "vitest";
import { draftWritesFree, holdDraftWrites } from "./draftHandover";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
/** Whether writing this composer's draft may start now. */
const isFree = async (composerId: string) => {
  let free = false;
  void draftWritesFree(composerId).then(() => {
    free = true;
  });
  await new Promise((resolve) => setTimeout(resolve));
  return free;
};

it("holds one composer's draft until every send has saved its message, also after a failure", async () => {
  const first = deferred();
  const second = deferred();
  holdDraftWrites("chat", first.promise);
  expect(await isFree("chat")).toBe(false);
  expect(await isFree("other")).toBe(true);
  holdDraftWrites("chat", second.promise);
  first.reject(new Error("Disk full"));
  expect(await isFree("chat")).toBe(false);
  second.resolve();
  expect(await isFree("chat")).toBe(true);
});
