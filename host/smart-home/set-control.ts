import { truncateCodeUnits } from "../../src/shared/lib/text/truncate";
import {
  SMART_HOME_UNTRUSTED_DATA_NOTICE,
  type SmartHomeApprovalLevel,
  type SmartHomeCandidate,
  type SmartHomeControlAction,
  type SmartHomeControlArgs,
  type SmartHomeControlReceipt,
  type SmartHomeDeviceSummary,
  type SmartHomeSetDeviceResult,
} from "../../src/shared/model/host-contracts/smart-home";
import { hashCanonical, reviewEntity, type ReviewedEntity } from "./entity-tree";
import { buildAllowedServiceCall, type AllowedServiceCall, type RawHaState } from "./ha-allowlist";
import type { HaAreaMap } from "./ha-client";
import { sanitizeUntrustedLabel } from "./name-matcher";
import {
  concernRank,
  type SensitiveSceneMember,
  type SmartHomeGate,
} from "./smart-home-permission";

const MAX_LEFT_OUT = 20;
const MAX_MEMBERS_SHOWN = 6;
/** Shorter than a single device's label, so 30 devices fit into one confirmation. */
const label = (text: string | undefined) => sanitizeUntrustedLabel(text, 80);

export type SetDevice = {
  summary: SmartHomeDeviceSummary;
  raw: RawHaState;
  reviewed: ReviewedEntity;
  serviceCall: AllowedServiceCall;
};

/** A device of the set that cannot do this. Nothing is sent to it, and it is reported by name. */
export type SkippedDevice = {
  summary: SmartHomeDeviceSummary;
  reviewed: ReviewedEntity;
  errorCode: "unavailable" | "unsupported";
  message: string;
};

export type ReviewedSet = {
  devices: SetDevice[];
  skipped: SkippedDevice[];
  leftOut: SmartHomeCandidate[];
  /** Covers every device and all their members, so any change in between stops the action. */
  hash: string;
};

export const toCandidate = (device: SmartHomeDeviceSummary): SmartHomeCandidate => ({
  entityId: device.entityId,
  domain: device.domain,
  friendlyName: device.friendlyName,
  ...(device.area ? { area: device.area } : {}),
  state: device.state,
});

/**
 * Gives every device exactly one command, sent to the device itself and never through a group. A
 * group whose complete members are in the set is redundant. Any other group is left out and
 * reported, because it would reach something outside the set or its members are not known.
 */
function pruneGroups<T extends { reviewed: ReviewedEntity }>(items: T[]) {
  const isGroup = ({ reviewed }: T) => reviewed.membersKnown !== undefined;
  const kept = items.filter((item) => !isGroup(item));
  const inSet = new Set(kept.map(({ reviewed }) => reviewed.entityId));
  const reachesOutside = items.filter(
    (item) =>
      isGroup(item) &&
      !(
        item.reviewed.membersKnown &&
        item.reviewed.members?.length &&
        item.reviewed.members.every((member) => member.container || inSet.has(member.entityId))
      ),
  );
  return { kept, reachesOutside };
}

/** Reviews every device of a resolved set on one snapshot of states. Sends nothing. */
export async function reviewSet(
  target: {
    entities: readonly SmartHomeDeviceSummary[];
    leftOut: readonly SmartHomeDeviceSummary[];
  },
  args: SmartHomeControlArgs,
  states: Map<string, RawHaState>,
  areaMap: HaAreaMap,
): Promise<ReviewedSet> {
  const items: { summary: SmartHomeDeviceSummary; raw: RawHaState; reviewed: ReviewedEntity }[] =
    [];
  for (const summary of target.entities) {
    const raw = states.get(summary.entityId.toLowerCase());
    if (!raw) continue;
    items.push({ summary, raw, reviewed: await reviewEntity(raw, areaMap, async () => states) });
  }
  const { kept, reachesOutside } = pruneGroups(items);
  kept.sort((a, b) => (a.reviewed.entityId < b.reviewed.entityId ? -1 : 1));

  const devices: SetDevice[] = [];
  const skipped: SkippedDevice[] = [];
  for (const { summary, raw, reviewed } of kept) {
    if (raw.state === "unavailable") {
      const message = "Home Assistant cannot reach this device.";
      skipped.push({ summary, reviewed, errorCode: "unavailable", message });
      continue;
    }
    try {
      devices.push({ summary, raw, reviewed, serviceCall: buildAllowedServiceCall(raw, args) });
    } catch (error) {
      const message = error instanceof Error ? error.message : "This device cannot do that.";
      skipped.push({ summary, reviewed, errorCode: "unsupported", message });
    }
  }
  return {
    devices,
    skipped,
    leftOut: [...target.leftOut, ...reachesOutside.map(({ summary }) => summary)]
      .slice(0, MAX_LEFT_OUT)
      .map(toCandidate),
    hash: hashCanonical(kept.map(({ reviewed }) => reviewed)),
  };
}

export type SmartHomeSetApprovalOperation = Readonly<{
  kind: "smart-home-set";
  requestId: string;
  requestedAction: SmartHomeControlAction;
  parameters: Record<string, unknown>;
  level: SmartHomeApprovalLevel;
  alwaysAsk: boolean;
  /** Hash over the complete reviewed set. */
  reviewedStateHash: string;
  deviceCount: number;
  /** Every device that will be controlled, sensitive ones first. */
  devices: readonly {
    entityId: string;
    friendlyName: string;
    area?: string;
    beforeState: string;
    service: string;
    /** Why this device always needs the owner's confirmation. */
    sensitive?: string;
    members?: readonly SensitiveSceneMember[];
    moreMembers?: number;
  }[];
  /** Devices that will not be controlled. */
  skipped?: readonly { entityId: string; friendlyName: string; reason: string }[];
}>;

const LEVELS: readonly SmartHomeApprovalLevel[] = ["everyday", "write", "exact"];

/** The strictest level of any device. */
export const strictestLevel = (gates: readonly SmartHomeGate[]): SmartHomeApprovalLevel =>
  LEVELS[Math.max(0, ...gates.map((gate) => LEVELS.indexOf(gate.level)))]!;

export function describeSetOperation(
  args: SmartHomeControlArgs,
  set: ReviewedSet,
  gates: readonly SmartHomeGate[],
): SmartHomeSetApprovalOperation {
  const {
    requestId,
    action,
    name: _name,
    area: _area,
    domain: _domain,
    entityId: _entityId,
    all: _all,
    ...parameters
  } = args;
  const devices = set.devices
    .map((device, i) => ({ device, gate: gates[i]! }))
    .sort(
      (a, b) =>
        Number(b.gate.alwaysAsk) - Number(a.gate.alwaysAsk) ||
        concernRank(a.device.reviewed) - concernRank(b.device.reviewed),
    )
    .map(({ device: { summary, serviceCall }, gate }) => {
      const area = label(summary.area);
      const members = gate.sensitiveMembers ?? [];
      return {
        entityId: summary.entityId,
        friendlyName: label(summary.friendlyName),
        ...(area ? { area } : {}),
        beforeState: label(summary.state),
        service: `${serviceCall.domain}.${serviceCall.service}`,
        ...(gate.alwaysAsk ? { sensitive: gate.reason } : {}),
        ...(members.length > 0 ? { members: members.slice(0, MAX_MEMBERS_SHOWN) } : {}),
        ...(members.length > MAX_MEMBERS_SHOWN
          ? { moreMembers: members.length - MAX_MEMBERS_SHOWN }
          : {}),
      };
    });
  return Object.freeze({
    kind: "smart-home-set",
    requestId,
    requestedAction: action,
    parameters,
    level: strictestLevel(gates),
    alwaysAsk: gates.some((gate) => gate.alwaysAsk),
    reviewedStateHash: set.hash,
    deviceCount: devices.length,
    devices,
    ...(set.skipped.length > 0
      ? {
          skipped: set.skipped.map(({ summary, message }) => ({
            entityId: summary.entityId,
            friendlyName: label(summary.friendlyName),
            reason: label(message),
          })),
        }
      : {}),
  });
}

export function formatSetSummary(op: SmartHomeSetApprovalOperation): string {
  const details = Object.entries(op.parameters)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(", ");
  const names = (devices: SmartHomeSetApprovalOperation["devices"]) =>
    devices.map(({ friendlyName, entityId }) => `${JSON.stringify(friendlyName)} [${entityId}]`);
  const sensitive = names(op.devices.filter((device) => device.sensitive));
  const others = names(op.devices.filter((device) => !device.sensitive));
  return [
    `Home Assistant: ${op.requestedAction} on ${op.deviceCount} devices${details ? ` (${details})` : ""}.`,
    ...(sensitive.length > 0 ? [`Sensitive: ${sensitive.join(", ")}.`] : []),
    ...(others.length > 0 ? [`Devices: ${others.join(", ")}.`] : []),
  ].join(" ");
}

const identityOf = ({ entityId, domain, friendlyName, area }: SmartHomeDeviceSummary) => ({
  entityId,
  domain,
  friendlyName,
  ...(area ? { area } : {}),
});

export const pendingResult = (device: SetDevice): SmartHomeSetDeviceResult => ({
  ...identityOf(device.summary),
  verification: "unknown",
  delivery: "delivery_uncertain",
  beforeState: device.summary.state,
  errorCode: "interrupted_before_settlement",
});

export function deviceResult(
  device: SetDevice,
  receipt: SmartHomeControlReceipt,
): SmartHomeSetDeviceResult {
  const { verification, delivery, beforeState, afterState, errorCode, message } = receipt;
  if (
    verification !== "verified" &&
    verification !== "unverified" &&
    verification !== "failed" &&
    verification !== "unknown"
  ) {
    throw new Error("A dispatched device must have a delivery result.");
  }
  return {
    ...identityOf(device.summary),
    verification,
    delivery,
    ...(beforeState ? { beforeState } : {}),
    ...(afterState ? { afterState } : {}),
    ...(errorCode ? { errorCode } : {}),
    ...(verification === "failed" && message
      ? { message: sanitizeUntrustedLabel(message, 200) }
      : {}),
  };
}

const skippedResult = (device: SkippedDevice): SmartHomeSetDeviceResult => ({
  ...identityOf(device.summary),
  verification: "rejected",
  delivery: "not_dispatched",
  beforeState: device.summary.state,
  errorCode: device.errorCode,
  message: sanitizeUntrustedLabel(device.message, 200),
});

function nameList(devices: readonly { friendlyName: string }[]): string {
  const shown = devices
    .slice(0, 4)
    .map(({ friendlyName }) => JSON.stringify(sanitizeUntrustedLabel(friendlyName, 40)));
  const more = devices.length - shown.length;
  return `${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** Names switches that were not touched, so the owner can ask for one of them. */
export const leftOutNote = (leftOut: readonly SmartHomeCandidate[]) =>
  leftOut.length > 0 ? [`Not included, ask before controlling: ${nameList(leftOut)}.`] : [];

/** One receipt for the whole set. The message is short enough to be spoken. */
export function setReceipt(input: {
  args: SmartHomeControlArgs;
  set: ReviewedSet;
  results: readonly SmartHomeSetDeviceResult[];
  approvalLevel?: SmartHomeApprovalLevel;
  elapsedMs?: number;
}): SmartHomeControlReceipt {
  const { args, set, approvalLevel, elapsedMs } = input;
  const devices = [...input.results, ...set.skipped.map(skippedResult)];
  const having = (...kinds: SmartHomeSetDeviceResult["verification"][]) =>
    devices.filter((device) => kinds.includes(device.verification));
  const unknown = having("unknown");
  const failed = having("failed");
  const skipped = having("rejected");
  const unconfirmed = having("unverified");
  const done = having("verified", "unverified");

  let outcome: Pick<SmartHomeControlReceipt, "ok" | "verification" | "delivery">;
  if (devices.length === 0) {
    outcome = { ok: false, verification: "not_found", delivery: "not_dispatched" };
  } else if (unknown.length > 0) {
    outcome = { ok: false, verification: "unknown", delivery: "delivery_uncertain" };
  } else if (skipped.length === devices.length) {
    outcome = { ok: false, verification: "rejected", delivery: "not_dispatched" };
  } else if (done.length === 0) {
    outcome = { ok: false, verification: "failed", delivery: "failed" };
  } else {
    const delivery = unconfirmed.length > 0 ? "delivered_unverified" : "delivered_verified";
    outcome =
      done.length < devices.length
        ? { ok: false, verification: "partial", delivery }
        : { ok: true, verification: unconfirmed.length ? "unverified" : "verified", delivery };
  }
  const message = [
    devices.length > 0
      ? `${done.length} of ${devices.length} devices done.`
      : "No device could be controlled; nothing was dispatched.",
    ...(failed.length > 0 ? [`Failed: ${nameList(failed)}.`] : []),
    ...(unknown.length > 0 ? [`Unknown, not retried: ${nameList(unknown)}.`] : []),
    ...(skipped.length > 0 ? [`Skipped, cannot do this now: ${nameList(skipped)}.`] : []),
    ...(unconfirmed.length > 0 ? [`Sent but not confirmed: ${nameList(unconfirmed)}.`] : []),
    ...leftOutNote(set.leftOut),
  ].join(" ");
  return {
    requestId: args.requestId,
    ...outcome,
    retryable: false,
    requestedAction: args.action,
    ...(approvalLevel ? { approvalLevel } : {}),
    ...(elapsedMs !== undefined ? { elapsedMs } : {}),
    devices,
    ...(set.leftOut.length > 0 ? { leftOut: set.leftOut } : {}),
    message: truncateCodeUnits(message, 500),
    dataTrust: "untrusted_external_data",
    untrustedDataNotice: SMART_HOME_UNTRUSTED_DATA_NOTICE,
  };
}
