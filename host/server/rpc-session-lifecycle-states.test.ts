import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { SESSION_LIFECYCLE_RPC } from "../../src/shared/model/host-contracts/session-lifecycle";
import { SessionLifecycleStore } from "../sessions/lifecycle-store";
import { handleSessionLifecycleRpc } from "./rpc-account-platform";

it("answers settled ids once and then only their etag", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lifecycle-states-"));
  try {
    const lifecycleStore = new SessionLifecycleStore(directory);
    const settle = (id: string) =>
      lifecycleStore.update(id, (current) => ({
        next: { ...current, state: "settled" },
        result: undefined,
      }));
    const read = async (known?: string) => {
      const request = {
        input: { method: "sessions.lifecycle.states" },
        params: known ? { known } : {},
        result: undefined as unknown,
      };
      await handleSessionLifecycleRpc(
        { accountPlatform: { lifecycleStore } } as never,
        request as never,
      );
      return SESSION_LIFECYCLE_RPC["sessions.lifecycle.states"].result.parse(request.result);
    };
    await settle("a");
    const first = await read();
    expect(first.states).toEqual({ settled: ["a"], settling: [] });
    expect(await read(first.etag)).toEqual({ etag: first.etag });
    await settle("b");
    expect((await read(first.etag)).states?.settled).toEqual(["a", "b"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
