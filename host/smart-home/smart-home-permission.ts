import {
  SMART_HOME_HARMLESS_COVER_CLASSES,
  type SmartHomeApprovalLevel,
  type SmartHomeControlAction,
  type SmartHomeDomain,
  type SmartHomePermissionMode,
} from "../../src/shared/model/host-contracts/smart-home";
import { detectBarrierWords } from "./barrier-words";
import { sanitizeUntrustedLabel } from "./name-matcher";

/** Anything other than an explicit stored "full" reads as "ask". */
export function normalizeSmartHomePermissionMode(raw: unknown): SmartHomePermissionMode {
  return raw === "full" ? "full" : "ask";
}

const HARMLESS_COVER_CLASSES: ReadonlySet<string> = new Set(SMART_HOME_HARMLESS_COVER_CLASSES);

/** Relays can drive anything, so only an owner's mark on the exact entity makes them everyday. */
const RELAY_DOMAINS: ReadonlySet<string> = new Set(["switch", "input_boolean"]);

/** Everyday devices, as long as neither they nor their members carry a barrier cue. */
const EVERYDAY_DOMAINS: ReadonlySet<string> = new Set([
  "light",
  "fan",
  "climate",
  "media_player",
  "vacuum",
]);

/** An area may be the only hint that one of these opens something. */
const AREA_SENSITIVE_DOMAINS: ReadonlySet<string> = new Set([
  "switch",
  "input_boolean",
  "light",
  "fan",
  "cover",
]);

type CoverIdentity = {
  deviceClass?: string;
  entityId?: string;
  friendlyName?: string;
  area?: string;
};

function hasBarrierCue(input: CoverIdentity): boolean {
  const { hasAccessBarrier, hasAlarmOrSiren } = detectBarrierWords(input);
  return hasAccessBarrier || hasAlarmOrSiren;
}

const hasHarmlessCoverClass = (deviceClass: string | undefined) =>
  deviceClass !== undefined && HARMLESS_COVER_CLASSES.has(deviceClass.trim().toLowerCase());

/**
 * True only for a cover with an explicit harmless device_class (blind, curtain, shade, shutter,
 * awning, damper) whose ID, name and area carry no barrier cue. Missing and unknown classes,
 * `window`, `door`, `garage` and `gate` are never harmless.
 */
export function isHarmlessCover(input: CoverIdentity): boolean {
  return hasHarmlessCoverClass(input.deviceClass) && !hasBarrierCue(input);
}

/** True when opening this cover requires exact owner approval. */
export function isSecurityCover(input: CoverIdentity): boolean {
  return !isHarmlessCover(input);
}

/** A group or leaf below a group or scene. Text fields hold the complete untrusted text. */
export type SmartHomeSceneMemberInfo = {
  entityId: string;
  domain?: string;
  state?: string;
  friendlyName?: string;
  area?: string;
  deviceClass?: string;
  present: boolean;
  /** True for a nested group, whose own members are listed as well. */
  container?: boolean;
};

export type SensitiveSceneMember = {
  entityId: string;
  friendlyName?: string;
  domain?: string;
  reason: string;
};

export type SceneSafetyInspection = {
  requiresExactApproval: boolean;
  unknownMembers: boolean;
  sensitiveMembers: SensitiveSceneMember[];
  /** Relays below this entity. They ask unless the owner marked the controlled entity itself. */
  relayMembers: SensitiveSceneMember[];
};

function memberConcern(member: SmartHomeSceneMemberInfo, domain: string, areasKnown: boolean) {
  if (!member.present) return "member entity state is unknown";
  if (domain === "lock") return "lock entity";
  if (domain === "alarm_control_panel") return "alarm panel entity";
  if (domain === "script") return "script entity";
  if (hasBarrierCue(member)) return "entity suggests a door, gate, garage, lock or alarm";
  // Home Assistant's own cover groups have no class; their leaves decide.
  if (
    domain === "cover" &&
    !hasHarmlessCoverClass(member.deviceClass) &&
    !(member.container && member.deviceClass === undefined)
  ) {
    return "cover may control a barrier or unknown class";
  }
  if (!areasKnown && AREA_SENSITIVE_DOMAINS.has(domain)) return "area could not be read";
  if (
    domain === "cover" ||
    RELAY_DOMAINS.has(domain) ||
    EVERYDAY_DOMAINS.has(domain) ||
    (member.container && (domain === "group" || domain === "scene"))
  ) {
    return undefined;
  }
  return "non-everyday or unknown domain";
}

const CONCERN_ORDER = ["lock", "alarm_control_panel", "script", "cover"];
export const concernRank = (member: { domain?: string }) => {
  const index = CONCERN_ORDER.indexOf(member.domain ?? "");
  return index < 0 ? CONCERN_ORDER.length : index;
};

/**
 * Inspects every group and leaf below a scene or group. Locks, alarm panels, scripts, barrier
 * covers or cues, and anything missing or unknown force exact approval. Most sensitive first.
 */
export function inspectSceneSafety(input: {
  sceneMembersKnown?: boolean;
  sceneMembers?: readonly SmartHomeSceneMemberInfo[];
  areasKnown?: boolean;
}): SceneSafetyInspection {
  const sensitiveMembers: SensitiveSceneMember[] = [];
  const relayMembers: SensitiveSceneMember[] = [];
  for (const member of input.sceneMembers ?? []) {
    const domain = member.domain ?? member.entityId.split(".")[0] ?? "";
    const friendlyName = sanitizeUntrustedLabel(member.friendlyName);
    const base = {
      entityId: member.entityId,
      ...(friendlyName ? { friendlyName } : {}),
      domain,
    };
    const reason = memberConcern(member, domain, input.areasKnown === true);
    if (reason) sensitiveMembers.push({ ...base, reason });
    else if (RELAY_DOMAINS.has(domain)) {
      relayMembers.push({ ...base, reason: "switch that may control anything" });
    }
  }
  sensitiveMembers.sort((a, b) => concernRank(a) - concernRank(b));
  const unknownMembers = input.sceneMembersKnown !== true || !input.sceneMembers?.length;
  return {
    requiresExactApproval: unknownMembers || sensitiveMembers.length > 0,
    unknownMembers,
    sensitiveMembers,
    relayMembers,
  };
}

export type SmartHomeGateInput = {
  mode: SmartHomePermissionMode;
  domain: SmartHomeDomain;
  action: SmartHomeControlAction;
  /** Original caller action before toggle translation. */
  requestedAction?: SmartHomeControlAction;
  /** Home Assistant device_class attribute of the entity, for every domain. */
  coverDeviceClass?: string;
  entityId?: string;
  /** Complete untrusted name and area, not shortened labels. */
  friendlyName?: string;
  area?: string;
  /** Only an explicit true counts: area assignments were read, so no area cue can be missing. */
  areasKnown?: boolean;
  /** The owner marked this exact entity as everyday and its fingerprint is unchanged. */
  everydayMarked?: boolean;
  /** Target position (0..100) for cover set_position. */
  position?: number;
  /** Target tilt position (0..100) for cover set_tilt_position. */
  tiltPosition?: number;
  /** Set for scenes and groups: whether every member at every level is known. */
  sceneMembersKnown?: boolean;
  /** For scenes and groups: every group and leaf below. */
  sceneMembers?: readonly SmartHomeSceneMemberInfo[];
};

export type SmartHomeGate = {
  /** Exact owner approval must be granted before dispatching to Home Assistant. */
  ask: boolean;
  /** Classification of the requested operation. */
  level: SmartHomeApprovalLevel;
  /** True when Full access mode can never bypass owner approval. */
  alwaysAsk: boolean;
  /** Concise human-readable reason for the gate decision. */
  reason: string;
  /** For scenes and groups requiring exact approval: members that triggered escalation. */
  sensitiveMembers?: SensitiveSceneMember[];
  /** True when a scene or group had missing or unknown members. */
  sceneMembersUnknown?: boolean;
};

type Classification = Omit<SmartHomeGate, "ask">;

const exact = (reason: string): Classification => ({ level: "exact", alwaysAsk: true, reason });

/** Lock, arm, close and stop: normal writes, as long as a group holds only its own kind. */
function classifySecuringAction(
  input: Omit<SmartHomeGateInput, "mode">,
  reason: string,
): Classification {
  const foreign = input.sceneMembers?.some(
    (member) => !member.present || member.domain !== input.domain,
  );
  if (input.sceneMembersKnown === false || foreign) {
    return {
      ...exact("Controlling a group with unknown or mixed members requires exact owner approval."),
      sceneMembersUnknown: true,
    };
  }
  return { level: "write", alwaysAsk: false, reason };
}

/** Classifies a validated smart home action into everyday, normal write, or exact-approval risk. */
export function classifySmartHomeAction(input: Omit<SmartHomeGateInput, "mode">): Classification {
  const { domain, action } = input;
  const isGroup = input.sceneMembersKnown !== undefined || domain === "scene";
  if (domain === "script") {
    return exact("Running a Home Assistant script always requires exact owner approval.");
  }
  if (domain === "lock") {
    return action === "lock"
      ? classifySecuringAction(input, "Locking a lock follows normal write approval.")
      : exact("Unlocking or opening a lock always requires exact owner approval.");
  }
  if (domain === "alarm_control_panel") {
    return action.startsWith("arm_")
      ? classifySecuringAction(input, "Arming an alarm panel follows normal write approval.")
      : exact("Disarming an alarm panel always requires exact owner approval.");
  }
  if (
    domain === "cover" &&
    (action === "close" ||
      action === "stop" ||
      action === "close_tilt" ||
      action === "stop_tilt" ||
      (action === "set_position" && input.position === 0) ||
      (action === "set_tilt_position" && input.tiltPosition === 0))
  ) {
    return classifySecuringAction(input, "Closing or stopping a cover follows write approval.");
  }

  // Everything below can open something, so the entity itself and all its members must be clear.
  const identity = {
    deviceClass: input.coverDeviceClass,
    entityId: input.entityId,
    friendlyName: input.friendlyName,
    area: input.area,
  };
  const inspection = isGroup ? inspectSceneSafety(input) : undefined;
  const members = {
    ...(inspection?.sensitiveMembers.length
      ? { sensitiveMembers: inspection.sensitiveMembers }
      : {}),
    ...(inspection ? { sceneMembersUnknown: inspection.unknownMembers } : {}),
  };
  if (inspection?.requiresExactApproval) {
    return {
      ...exact(
        inspection.unknownMembers
          ? "Controlling a scene or group with unknown members always requires exact owner approval."
          : "Controlling a scene or group with a lock, alarm, script or barrier always requires exact owner approval.",
      ),
      ...members,
    };
  }
  if (hasBarrierCue(identity)) {
    return exact(
      "The name, ID, area or class suggests a door, gate, garage, lock or alarm, which always requires exact owner approval.",
    );
  }
  if (
    domain === "cover" &&
    !hasHarmlessCoverClass(input.coverDeviceClass) &&
    !(isGroup && input.coverDeviceClass === undefined)
  ) {
    return exact("Opening a cover without a harmless class always requires exact owner approval.");
  }
  if (input.areasKnown !== true && AREA_SENSITIVE_DOMAINS.has(domain)) {
    return exact("Home Assistant areas could not be read, so exact owner approval is required.");
  }
  if (
    (RELAY_DOMAINS.has(domain) || inspection?.relayMembers.length) &&
    input.everydayMarked !== true
  ) {
    return {
      ...exact(
        "A switch can control anything. It asks until the owner marks this exact entity as everyday in Settings.",
      ),
      ...(inspection?.relayMembers.length ? { sensitiveMembers: inspection.relayMembers } : {}),
    };
  }
  if (domain === "scene") {
    return {
      level: "write",
      alwaysAsk: false,
      reason: "Activating a scene with verified everyday members follows normal write approval.",
    };
  }
  if (domain === "cover" || RELAY_DOMAINS.has(domain) || EVERYDAY_DOMAINS.has(domain)) {
    return {
      level: "everyday",
      alwaysAsk: false,
      reason: "Everyday device control runs without a question only in Full access mode.",
    };
  }
  return exact("This device type is unknown and requires exact owner approval.");
}

/** Fails closed: an exact-approval action asks even in Full access mode. */
export function smartHomeGate(input: SmartHomeGateInput): SmartHomeGate {
  const classified = classifySmartHomeAction(input);
  const full = normalizeSmartHomePermissionMode(input.mode) === "full";
  return { ask: classified.alwaysAsk || !full, ...classified };
}

/** Final check right before dispatch, matching `desktopGatePermits`. */
export function smartHomeGatePermits(gate: SmartHomeGate, state: { approved: boolean }): boolean {
  return !gate.ask || state.approved;
}
