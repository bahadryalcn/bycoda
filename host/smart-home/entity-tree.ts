import { createHash } from "node:crypto";
import { VALID_ENTITY_ID_RE, extractGroupMembers, type RawHaState } from "./ha-allowlist";
import type { HaAreaMap } from "./ha-client";
import type { SmartHomeSceneMemberInfo } from "./smart-home-permission";

/** Deeper or larger trees are not reviewed; they count as unknown and ask the owner. */
const MAX_DEPTH = 6;
const MAX_NODES = 250;

/**
 * One entity and everything it controls, as read from Home Assistant at one moment. Names, areas
 * and classes are the complete untrusted text, so nothing can hide behind a display limit.
 * Sanitize them before they are shown.
 */
export type ReviewedEntity = {
  entityId: string;
  domain: string;
  state: string;
  friendlyName: string;
  area?: string;
  deviceClass?: string;
  /** False when area assignments could not be read, so an area cue may be missing. */
  areasKnown: boolean;
  /** Set only for groups and scenes: whether every member at every level is known. */
  membersKnown?: boolean;
  /** Groups and leaves below this entity, each once, sorted by ID. */
  members?: SmartHomeSceneMemberInfo[];
};

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    const entry = (value as Record<string, unknown>)[key];
    if (entry !== undefined) out[key] = canonicalize(entry);
  }
  return out;
}

export function hashCanonical(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalize(value)))
    .digest("hex");
}

export function indexStates(states: readonly RawHaState[]): Map<string, RawHaState> {
  return new Map(states.map((state) => [state.entity_id.toLowerCase(), state]));
}

function describe(raw: RawHaState, areaMap: HaAreaMap) {
  const { friendly_name: name, device_class: deviceClass } = raw.attributes;
  const area = areaMap.entityAreas.get(raw.entity_id);
  return {
    domain: raw.entity_id.slice(0, raw.entity_id.indexOf(".")),
    state: raw.state,
    friendlyName: typeof name === "string" && name.trim() ? name : raw.entity_id,
    ...(area ? { area } : {}),
    ...(typeof deviceClass === "string" && deviceClass ? { deviceClass } : {}),
  };
}

/** Direct member IDs, "unknown" when they cannot be trusted, or undefined for a plain device. */
function memberIds(raw: RawHaState): string[] | "unknown" | undefined {
  // A script's own attributes never say what it does; the gate always asks for scripts.
  if (raw.entity_id.startsWith("script.")) return undefined;
  const isContainer =
    raw.attributes.entity_id !== undefined ||
    raw.attributes.group_entities !== undefined ||
    /^(?:scene|group)\./.test(raw.entity_id);
  return isContainer ? (extractGroupMembers(raw.attributes) ?? "unknown") : undefined;
}

/**
 * Expands groups and scenes down to their leaves. A missing, malformed, cyclic, too deep or too
 * large member list sets `membersKnown: false`. `loadStates` runs only for groups and scenes.
 */
export async function reviewEntity(
  raw: RawHaState,
  areaMap: HaAreaMap,
  loadStates: () => Promise<Map<string, RawHaState>>,
): Promise<ReviewedEntity> {
  const reviewed: ReviewedEntity = {
    entityId: raw.entity_id,
    ...describe(raw, areaMap),
    areasKnown: areaMap.available,
  };
  const direct = memberIds(raw);
  if (direct === undefined) return reviewed;

  const nodes = new Map<string, SmartHomeSceneMemberInfo>();
  let known = direct !== "unknown";
  const states = direct === "unknown" ? new Map<string, RawHaState>() : await loadStates();
  const visit = (ids: string[], path: readonly string[]) => {
    for (const id of ids) {
      if (path.includes(id) || path.length > MAX_DEPTH) {
        known = false;
        continue;
      }
      if (nodes.has(id)) continue;
      if (nodes.size >= MAX_NODES) {
        known = false;
        return;
      }
      const member = states.get(id);
      if (!member || !VALID_ENTITY_ID_RE.test(member.entity_id)) {
        nodes.set(id, { entityId: id, domain: id.slice(0, id.indexOf(".")), present: false });
        known = false;
        continue;
      }
      const children = memberIds(member);
      nodes.set(id, {
        entityId: id,
        ...describe(member, areaMap),
        present: true,
        ...(children === undefined ? {} : { container: true }),
      });
      if (children === "unknown") known = false;
      else if (children) visit(children, [...path, id]);
    }
  };
  if (direct !== "unknown") visit(direct, [raw.entity_id]);
  reviewed.membersKnown = known;
  reviewed.members = [...nodes.values()].sort((a, b) =>
    a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0,
  );
  return reviewed;
}

/** What an owner's everyday mark is bound to: identity and members, not the changing state. */
export function everydayFingerprint(entity: ReviewedEntity): string {
  return hashCanonical({
    entityId: entity.entityId,
    domain: entity.domain,
    deviceClass: entity.deviceClass,
    friendlyName: entity.friendlyName,
    area: entity.area,
    members: entity.members?.map(({ state: _state, ...identity }) => identity),
  });
}
