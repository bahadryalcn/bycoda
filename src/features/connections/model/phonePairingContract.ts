import type { MobileAccessStatus } from "../../../integrations/mobile-access";
import { isLanKey, isPrivateRouteAddress } from "../../../integrations/mobile-lan";
import {
  MOBILE_PAIRING_TTL_MS,
  mobilePairingEndpoint,
  parseMobilePairingCode,
  type MobilePairingRoute,
} from "../../../integrations/mobile-pairing";
import { t } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { localizeConnectionReason, sanitizeConnectionError } from "./connectionReason";
import type { RemoteMachine } from "./protocol";
import type {
  PhonePairingCreated,
  PhonePairingError,
  PhonePairingStatus,
} from "./phonePairingTypes";

const accessStates = new Set(["ready", "setup-required", "unavailable"]);
const pairingStates = new Set(["pending", "paired", "expired", "cancelled"]);

export class InvalidPhonePairingResponse extends Error {
  constructor() {
    super("Invalid phone pairing response");
  }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new InvalidPhonePairingResponse();
  }
  return value as Record<string, unknown>;
}

export function readMobileAccessStatus(value: unknown): MobileAccessStatus {
  const input = record(value);
  if (typeof input.state !== "string" || !accessStates.has(input.state)) {
    throw new InvalidPhonePairingResponse();
  }
  let endpoint: string | undefined;
  if (input.mode !== undefined && input.mode !== "lan" && input.mode !== "tailscale")
    throw new InvalidPhonePairingResponse();
  if (input.lanKey !== undefined && (!isLanKey(input.lanKey) || input.mode === undefined))
    throw new InvalidPhonePairingResponse();
  if (input.state === "ready" && !isLanKey(input.lanKey)) throw new InvalidPhonePairingResponse();
  if (input.state === "ready") {
    if (typeof input.endpoint !== "string") throw new InvalidPhonePairingResponse();
    try {
      endpoint = mobilePairingEndpoint(input.endpoint, input.lanKey as string | undefined);
    } catch {
      throw new InvalidPhonePairingResponse();
    }
  }
  return {
    state: input.state as MobileAccessStatus["state"],
    ...(input.mode ? { mode: input.mode as "lan" | "tailscale" } : {}),
    ...(input.lanKey ? { lanKey: input.lanKey as string } : {}),
    ...(Array.isArray(input.addresses)
      ? {
          addresses: input.addresses
            .filter(
              (value): value is string => typeof value === "string" && isPrivateRouteAddress(value),
            )
            .slice(0, 32),
        }
      : {}),
    ...(endpoint ? { endpoint } : {}),
    ...(input.addressInterfaces && typeof input.addressInterfaces === "object"
      ? {
          addressInterfaces: Object.fromEntries(
            Object.entries(input.addressInterfaces)
              .filter(
                (entry): entry is [string, string] =>
                  isPrivateRouteAddress(entry[0]) &&
                  typeof entry[1] === "string" &&
                  entry[1].length <= 256,
              )
              .slice(0, 32),
          ),
        }
      : {}),
    ...(typeof input.networkHint === "string" && input.networkHint.length <= 500
      ? { networkHint: input.networkHint }
      : {}),
    ...(typeof input.reason === "string" && input.reason.length <= 500
      ? { reason: input.reason }
      : {}),
    ...(typeof input.machineName === "string" && input.machineName.length <= 120
      ? { machineName: input.machineName.trim() }
      : {}),
  };
}

export function readPhonePairingCreated(
  value: unknown,
  machine: RemoteMachine,
): PhonePairingCreated {
  const input = record(value);
  if (
    typeof input.pairingId !== "string" ||
    !input.pairingId ||
    input.pairingId.length > 200 ||
    typeof input.ticket !== "string" ||
    typeof input.expiresAt !== "string" ||
    input.environmentId !== machine.environmentId
  ) {
    throw new InvalidPhonePairingResponse();
  }
  return {
    pairingId: input.pairingId,
    ticket: input.ticket,
    expiresAt: input.expiresAt,
    environmentId: machine.environmentId,
  };
}

export function readPhonePairingStatus(value: unknown): PhonePairingStatus {
  const input = record(value);
  if (typeof input.state !== "string" || !pairingStates.has(input.state)) {
    throw new InvalidPhonePairingResponse();
  }
  return {
    state: input.state as PhonePairingStatus["state"],
    ...(typeof input.deviceName === "string" && input.deviceName.length <= 120
      ? { deviceName: input.deviceName.trim() }
      : {}),
  };
}

const PHONE_PAIRING_ERROR_PREFIX = "phone-pairing-error:";
const KNOWN_MOBILE_ACCESS_TEXTS = new Set([
  "The saved mobile port is in use. Free it and retry.",
  "No free mobile port is available on this computer. Free a local port and retry.",
  "The mobile port is blocked by Windows or system policy. Check firewall or network permissions and retry.",
  "The mobile port is blocked by Windows or system policy. Choose another port or check network permissions.",
  "The selected mobile address is no longer available. Choose an active network and retry.",
  "Mobile access could not start. Check the selected network and retry.",
  "The selected mobile network interface is unavailable.",
  "Mobile address changed. Reconnect paired devices using the new endpoint.",
  "Windows treats this network as Public, which can block your phone. Set it to Private in Windows network settings.",
]);

export function isKnownMobileAccessText(text: string): boolean {
  return (
    KNOWN_MOBILE_ACCESS_TEXTS.has(text) ||
    /^The saved mobile port \((\d+)\) is in use(?:\. Free port \1 and retry)?\.$/.test(text)
  );
}

export function phonePairingErrorCopy(error: PhonePairingError, name?: string): string {
  switch (error) {
    case "host-update":
      return t("Update the host on this machine to connect your phone.");
    case "invalid-response":
      return t("This machine returned an invalid pairing response. Check its host and try again.");
    case "management-required":
      return t("This desktop cannot manage devices on {p0}.", {
        p0: name || t("This computer"),
      });
    case "connection":
      return t("This machine could not be reached. Reconnect it and try again.");
  }
}

/** Keeps known Host mobile reasons; classifies all other rejected errors through `phonePairingError`. */
export function rejectedListenerReason(error: unknown): string {
  const raw = sanitizeConnectionError(errorText(error));
  if (raw && isKnownMobileAccessText(raw)) return raw;
  return `${PHONE_PAIRING_ERROR_PREFIX}${phonePairingError(error)}`;
}

/**
 * Translates Host-supplied mobile listener reasons and Windows network hints at presentation,
 * retaining compatibility with older Host wording and falling back to connection-reason copy.
 */
export function localizeMobileAccessText(text: string, machineName?: string): string {
  if (text.startsWith(PHONE_PAIRING_ERROR_PREFIX)) {
    const code = text.slice(PHONE_PAIRING_ERROR_PREFIX.length);
    if (
      code === "host-update" ||
      code === "invalid-response" ||
      code === "management-required" ||
      code === "connection"
    ) {
      return phonePairingErrorCopy(code, machineName);
    }
  }
  if (text === "Invalid phone pairing response") {
    return phonePairingErrorCopy("invalid-response", machineName);
  }
  const savedPortRetry =
    /^The saved mobile port \((\d+)\) is in use\. Free port \1 and retry\.$/.exec(text);
  if (savedPortRetry) {
    return t("The saved mobile port ({p0}) is in use. Free port {p0} and retry.", {
      p0: savedPortRetry[1]!,
    });
  }
  const savedPortShort = /^The saved mobile port \((\d+)\) is in use\.$/.exec(text);
  if (savedPortShort) {
    return t("The saved mobile port ({p0}) is in use.", { p0: savedPortShort[1]! });
  }
  switch (text) {
    case "The saved mobile port is in use. Free it and retry.":
      return t("The saved mobile port is in use. Free it and retry.");
    case "No free mobile port is available on this computer. Free a local port and retry.":
      return t("No free mobile port is available on this computer. Free a local port and retry.");
    case "The mobile port is blocked by Windows or system policy. Check firewall or network permissions and retry.":
      return t(
        "The mobile port is blocked by Windows or system policy. Check firewall or network permissions and retry.",
      );
    case "The mobile port is blocked by Windows or system policy. Choose another port or check network permissions.":
      return t(
        "The mobile port is blocked by Windows or system policy. Choose another port or check network permissions.",
      );
    case "The selected mobile address is no longer available. Choose an active network and retry.":
      return t(
        "The selected mobile address is no longer available. Choose an active network and retry.",
      );
    case "Mobile access could not start. Check the selected network and retry.":
      return t("Mobile access could not start. Check the selected network and retry.");
    case "The selected mobile network interface is unavailable.":
      return t("The selected mobile network interface is unavailable.");
    case "Mobile address changed. Reconnect paired devices using the new endpoint.":
      return t("Mobile address changed. Reconnect paired devices using the new endpoint.");
    case "Windows treats this network as Public, which can block your phone. Set it to Private in Windows network settings.":
      return t(
        "Windows treats this network as Public, which can block your phone. Set it to Private in Windows network settings.",
      );
    default:
      return localizeConnectionReason(text);
  }
}

export function phonePairingError(error: unknown): PhonePairingError {
  if (error instanceof InvalidPhonePairingResponse) return "invalid-response";
  const message = String(error);
  if (message.includes("Invalid phone pairing response")) return "invalid-response";
  if (message.includes("Device management permission required")) return "management-required";
  if (/unknown method|not supported|unsupported method|method not found/i.test(message)) {
    return "host-update";
  }
  // Native/host diagnostic text can contain addresses or subprocess output.
  // The UI displays bounded application-owned recovery copy instead.
  return "connection";
}

/**
 * The code a phone reads. Its expiry comes from the issuing Host's clock, so it is checked for
 * shape against that clock, never against this computer's.
 */
export function phonePairingCode(
  machine: RemoteMachine,
  access: MobileAccessStatus,
  created: PhonePairingCreated,
  extraRoutes?: MobilePairingRoute[],
) {
  try {
    return parseMobilePairingCode(
      JSON.stringify({
        kind: "bycoda.mobile-pairing",
        version: 1,
        endpoint: access.endpoint,
        lanKey: access.lanKey,
        ...(extraRoutes?.length ? { routes: extraRoutes } : {}),
        environmentId: created.environmentId,
        name: access.machineName || machine.name,
        ticket: created.ticket,
        expiresAt: created.expiresAt,
      }),
      Date.parse(created.expiresAt) - MOBILE_PAIRING_TTL_MS,
    );
  } catch {
    throw new InvalidPhonePairingResponse();
  }
}
