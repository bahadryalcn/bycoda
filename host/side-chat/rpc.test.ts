import { expect, it, vi } from "vitest";
import { changeSideThreads } from "./rpc";

it("refuses more than 64 model settings before anything changes", async () => {
  const change = vi.fn();
  const request = (count: number) =>
    changeSideThreads(
      { change } as never,
      {
        action: "model",
        sessionId: "session-1",
        threadId: "3f2b8c1e-5d4a-4c6b-9e7f-1a2b3c4d5e6f",
        model: "model",
        modelSettings: Object.fromEntries(
          Array.from({ length: count }, (_, index) => [`key-${index}`, "on"]),
        ),
      },
      {} as never,
    );

  await expect(request(65)).rejects.toThrow("Too many model settings");
  expect(change).not.toHaveBeenCalled();
  await request(64);
  expect(change).toHaveBeenCalledOnce();
});
