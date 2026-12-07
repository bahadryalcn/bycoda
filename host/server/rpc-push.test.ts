import { describe, expect, it } from "vitest";
import { HostDomainOutcomeError } from "../domains/context";
import { PushDeliveryError, type PushNotifications } from "../push/push-service";
import type { PushDeviceStore } from "../push/push-store";
import type { OwnerRpcRequest } from "./owner-rpc-context";
import { handlePushRpc } from "./rpc-push";

function call(test: PushNotifications["test"]) {
  const request = {
    input: { method: "push.test" },
    params: { body: "Computer notifications work on this phone." },
    tokenHash: "phone",
    result: undefined,
  } as unknown as OwnerRpcRequest;
  const run = handlePushRpc(
    {
      pushDevices: {} as PushDeviceStore,
      pushNotifications: { test } as PushNotifications,
    },
    request,
  );
  return { request, run };
}

describe("push.test", () => {
  it("answers sent as before", async () => {
    const { request, run } = call(async () => true);
    await run;
    expect(request.result).toEqual({ sent: true });
  });

  it("reports a refused delivery as a request error the phone shows", async () => {
    const { run } = call(async () => {
      throw new PushDeliveryError("DeveloperError", "FCM 403 PERMISSION_DENIED", "android");
    });
    const error = await run.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HostDomainOutcomeError);
    expect((error as HostDomainOutcomeError).delivery).toBe("accepted");
    expect((error as Error).message).toBe(
      "The computer sent the test notification, but Android delivery failed (DeveloperError: FCM 403 PERMISSION_DENIED). The push credentials of this app build are not valid for this phone.",
    );
  });

  it("asks an unregistered phone to register again", async () => {
    const { run } = call(async () => {
      throw new PushDeliveryError("DeviceNotRegistered", undefined, undefined);
    });
    await expect(run).rejects.toThrow(
      "The computer sent the test notification, but delivery failed (DeviceNotRegistered). Open bycoda on this phone so it registers again.",
    );
  });

  it("passes other errors through unchanged", async () => {
    const failure = new Error("Expo push rejected the request (400)");
    const { run } = call(async () => {
      throw failure;
    });
    await expect(run).rejects.toBe(failure);
  });
});
