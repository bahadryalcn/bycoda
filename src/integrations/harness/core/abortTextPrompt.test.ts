import { describe, expect, it, vi } from "vitest";
import { abortTextPromptRace, btwTextCancelled } from "./abortTextPrompt";

describe("abortTextPromptRace", () => {
  it("rejects with a BTW cancellation error and runs the abort hook", async () => {
    const controller = new AbortController();
    const onAbort = vi.fn();
    const race = abortTextPromptRace(controller.signal, onAbort);
    controller.abort();
    await expect(race.promise).rejects.toEqual(btwTextCancelled());
    expect(onAbort).toHaveBeenCalledOnce();
    race.detach();
  });

  it.each(["throw", "reject", "pending"])(
    "settles cancellation when cleanup can %s",
    async (mode) => {
      const controller = new AbortController();
      const cleanup = vi.fn(() => {
        if (mode === "throw") throw new Error("Provider already stopped");
        if (mode === "reject") return Promise.reject(new Error("Provider offline"));
        return new Promise<void>(() => undefined);
      });
      const race = abortTextPromptRace(controller.signal, cleanup);
      const rejection = expect(race.promise).rejects.toEqual(btwTextCancelled());
      controller.abort();
      await rejection;
      expect(cleanup).toHaveBeenCalledOnce();
      race.detach();
    },
  );

  it("leaves no unhandled rejection when the abort comes before anything waits for it", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const controller = new AbortController();
      const race = abortTextPromptRace(controller.signal, () => undefined);
      controller.abort();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(unhandled).not.toHaveBeenCalled();
      await expect(race.promise).rejects.toEqual(btwTextCancelled());
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("does not run cleanup after detaching", async () => {
    const controller = new AbortController();
    const cleanup = vi.fn();
    const race = abortTextPromptRace(controller.signal, cleanup);
    race.detach();
    controller.abort();
    await Promise.resolve();
    expect(cleanup).not.toHaveBeenCalled();
  });
});
