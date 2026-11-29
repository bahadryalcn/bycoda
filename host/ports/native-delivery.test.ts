import { expect, it, vi } from "vitest";
import {
  deliveryIdentity,
  nativeDeliveryFixture,
} from "../native-delivery/native-delivery.test-support";
import { nativeDeliveryConsumedResult } from "../native-delivery/native-delivery-store";

const TARGET = "native.services.conversation.desktop.finish";

/** Applies a finish original and returns the retained result-authority checks it registered. */
async function applyFinish(f: Awaited<ReturnType<typeof nativeDeliveryFixture>>) {
  const paramsJson = JSON.stringify({ id: "request-1", result: { text: "done" } });
  const identity = deliveryIdentity(paramsJson);
  const retained: Array<() => Promise<boolean>> = [];
  const context = {
    ...f.context(),
    retainResultAuthority: (check: () => Promise<boolean>) => void retained.push(check),
  };
  const applied = await f.call(
    "native.services.delivery.apply",
    { ...identity, target: TARGET, paramsJson },
    context,
  );
  return { applied, identity, retained };
}

it("keeps a finish delivered when the desktop's ACK retires the row before the retained check", async () => {
  const f = await nativeDeliveryFixture();
  try {
    const { applied, identity, retained } = await applyFinish(f);
    expect(applied).toMatchObject({ state: "recorded" });
    // The desktop ACKs the recorded finish while the transport still has to run its second check.
    await f.call("native.services.delivery.ack", {
      ...identity,
      target: TARGET,
      consumedResult: nativeDeliveryConsumedResult(TARGET, { accepted: true }),
    });
    expect(retained.length).toBeGreaterThan(0);
    for (const check of retained) expect(await check()).toBe(true);
  } finally {
    await f.close();
  }
});

it("fails a retained check when the row was retired with a different consumed digest", async () => {
  const f = await nativeDeliveryFixture();
  try {
    const { retained } = await applyFinish(f);
    // The store refuses a conflicting ACK digest, so present the row as such a retirement.
    vi.spyOn(f.journal, "readMetadata").mockResolvedValue({
      state: "retired",
      consumedResult: { sha256: "b".repeat(64), byteLength: 17 },
    } as never);
    // The device-only check still holds; the result-bound check must not.
    const outcomes = await Promise.all(retained.map((check) => check()));
    expect(outcomes).toContain(false);
    expect(outcomes.at(-1)).toBe(false);
  } finally {
    await f.close();
  }
});

it("still fails a retained check when the device authority is revoked", async () => {
  const f = await nativeDeliveryFixture();
  try {
    const { retained } = await applyFinish(f);
    f.setAllowed(false);
    for (const check of retained) expect(await check()).toBe(false);
  } finally {
    await f.close();
  }
});
