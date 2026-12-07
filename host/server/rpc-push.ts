import { HostDomainOutcomeError } from "../domains/context";
import { PushDeliveryError } from "../push/push-service";
import { parsePushRegistration, pushText } from "../push/push-store";
import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";

/** Phone push registration. Every method acts only on the caller's own pairing. */
export async function handlePushRpc(
  dependencies: Pick<ServerBindings, "pushDevices" | "pushNotifications">,
  request: OwnerRpcRequest,
): Promise<void> {
  switch (request.input.method) {
    case "push.register":
      await dependencies.pushDevices.register(
        request.tokenHash,
        parsePushRegistration(request.params),
      );
      request.result = { registered: true };
      break;
    case "push.unregister":
      request.result = {
        unregistered: await dependencies.pushDevices.unregister(request.tokenHash),
      };
      break;
    case "push.test":
      try {
        request.result = {
          sent: await dependencies.pushNotifications.test(
            request.tokenHash,
            pushText(request.params.body, "text"),
          ),
        };
      } catch (error) {
        // Expo took the test push but APNs or FCM refused it. Every phone version shows a request
        // error's message; "accepted" tells it a retry sends another push rather than a missing one.
        if (error instanceof PushDeliveryError)
          throw new HostDomainOutcomeError(deliveryFailureMessage(error), "accepted", {
            cause: error,
          });
        throw error;
      }
      break;
  }
}

/** English sentence for the phone; it names the failure and, where one exists, what fixes it. */
function deliveryFailureMessage(error: PushDeliveryError): string {
  const hint =
    error.kind === "DeviceNotRegistered"
      ? " Open bycoda on this phone so it registers again."
      : error.kind === "DeveloperError" ||
          error.kind === "InvalidCredentials" ||
          error.kind === "MismatchSenderId"
        ? " The push credentials of this app build are not valid for this phone."
        : "";
  return `The computer sent the test notification, but ${error.message.replace(/^Delivery/, "delivery")}.${hint}`;
}
