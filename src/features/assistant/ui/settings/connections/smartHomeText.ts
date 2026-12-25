import { t } from "../../../../../shared/i18n";
import type {
  SmartHomeEverydayBlock,
  SmartHomeEverydayResult,
  SmartHomeTestResult,
} from "../../../../../shared/model/host-contracts/smart-home";

/** Why a device keeps asking before every use. */
export function everydayBlockText(reason: SmartHomeEverydayBlock) {
  switch (reason) {
    case "barrier_cue":
      return t("Looks like a door, gate, garage, lock or alarm, so it always asks");
    case "sensitive_member":
      return t("Controls a device that always asks");
    case "unknown_members":
      return t("Not everything it controls is known, so it always asks");
    case "areas_unavailable":
      return t("Its area could not be read, so it always asks");
  }
}

type Refusal = NonNullable<Extract<SmartHomeEverydayResult, { op: "set" }>["reason"]>;

export function everydayRefusalText(reason: Refusal | undefined, name: string) {
  switch (reason) {
    case "changed":
      return t("{p0} changed in Home Assistant. Check it and mark it again.", { p0: name });
    case "not_found":
      return t("{p0} is no longer in Home Assistant.", { p0: name });
    case "not_needed":
      return t("{p0} already runs without a question in Full access.", { p0: name });
    case "too_many":
      return t("Too many devices are marked. Turn one off first.");
    case undefined:
      return t("The change could not be saved.");
    default:
      return `${name}: ${everydayBlockText(reason)}`;
  }
}

export const areasMissingText = () =>
  t("Home Assistant did not return its areas. Use an access token from an administrator account.");

export const insecureHttpText = () =>
  t(
    "This address uses plain http outside your home network, so others can read the access token on the way. Use https or a local address.",
  );

export function smartHomeFailureText(code: SmartHomeTestResult["errorCode"]) {
  switch (code) {
    case "invalid_url":
      return t("Enter the full address, starting with http:// or https://.");
    case "unauthorized":
      return t("Home Assistant did not accept the access token.");
    case "not_configured":
      return t("The access token is missing. Enter it again.");
    case "offline":
    case "timeout":
      return t("Home Assistant did not answer. Check the address and that it is running.");
    case "redirect_rejected":
      return t("Home Assistant redirected to another address. Enter that address instead.");
    default:
      return t("The server at this address did not answer like Home Assistant.");
  }
}
