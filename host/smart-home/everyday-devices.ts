import {
  SmartHomeEverydayRequestSchema,
  type SmartHomeEverydayBlock,
  type SmartHomeEverydayEntity,
  type SmartHomeEverydayResult,
} from "../../src/shared/model/host-contracts/smart-home";
import { everydayFingerprint, indexStates, reviewEntity, type ReviewedEntity } from "./entity-tree";
import { extractAllowedDomain, toSmartHomeDeviceSummary, type RawHaState } from "./ha-allowlist";
import type { HaAreaMap, HomeAssistantClient } from "./ha-client";
import { sanitizeUntrustedLabel } from "./name-matcher";
import { classifySmartHomeAction, inspectSceneSafety } from "./smart-home-permission";

const MAX_LISTED = 1000;
export const MAX_EVERYDAY_MARKS = 2000;

export type EverydayMarkStore = {
  /** Marks for exactly this server address: entity ID to reviewed fingerprint. */
  read(baseUrl: string): Promise<Readonly<Record<string, string>>>;
  /** Stores or removes one mark; refuses when the server address changed meanwhile. */
  write(baseUrl: string, entityId: string, fingerprint: string | undefined): Promise<void>;
};

/** True for a relay, and for a group or scene that contains one. Only these can be marked. */
function needsMark(entity: ReviewedEntity): boolean {
  const relay = (domain?: string) => domain === "switch" || domain === "input_boolean";
  return relay(entity.domain) || Boolean(entity.members?.some((member) => relay(member.domain)));
}

/** Asks the gate itself, so a mark is offered exactly when it would have an effect. */
function blockedReason(entity: ReviewedEntity): SmartHomeEverydayBlock | undefined {
  const domain = extractAllowedDomain(entity.entityId);
  if (!domain) return "sensitive_member";
  const input = {
    domain,
    action: domain === "cover" ? ("open" as const) : ("turn_on" as const),
    entityId: entity.entityId,
    friendlyName: entity.friendlyName,
    area: entity.area,
    coverDeviceClass: entity.deviceClass,
    sceneMembersKnown: entity.membersKnown,
    sceneMembers: entity.members,
    everydayMarked: true,
  };
  if (!classifySmartHomeAction({ ...input, areasKnown: entity.areasKnown }).alwaysAsk) {
    return undefined;
  }
  if (entity.membersKnown === false) return "unknown_members";
  if (!classifySmartHomeAction({ ...input, areasKnown: true }).alwaysAsk) {
    return "areas_unavailable";
  }
  return entity.members && inspectSceneSafety({ ...input, areasKnown: true }).requiresExactApproval
    ? "sensitive_member"
    : "barrier_cue";
}

/** Owner-only list of everyday marks. Never pass this to a conversation or voice tool. */
export class SmartHomeEverydayDevices {
  constructor(
    private readonly options: {
      resolveClient: () => Promise<{ client: HomeAssistantClient; baseUrl: string } | undefined>;
      marks: EverydayMarkStore;
    },
  ) {}

  async request(raw: unknown, signal?: AbortSignal): Promise<SmartHomeEverydayResult> {
    const request = SmartHomeEverydayRequestSchema.parse(raw);
    const resolved = await this.options.resolveClient();
    if (!resolved) throw new Error("Home Assistant is not configured.");
    const { client, baseUrl } = resolved;
    const { marks } = this.options;

    if (request.op === "set" && !request.everyday) {
      // Withdrawing a mark needs no server, so it also works offline and for removed devices.
      await marks.write(baseUrl, request.entityId, undefined);
      return { op: "set", ok: true };
    }

    const [rawStates, areaMap] = await Promise.all([
      client.getStates(signal),
      client.getAreaMap(signal),
    ]);
    const states = indexStates(rawStates);

    if (request.op === "set") {
      const target = states.get(request.entityId);
      const found = target && (await this.describe(target, areaMap, states, {}));
      if (!found) return { op: "set", ok: false, reason: target ? "not_needed" : "not_found" };
      if (found.blockedReason) {
        return { op: "set", ok: false, entity: found, reason: found.blockedReason };
      }
      if (request.fingerprint && request.fingerprint !== found.fingerprint) {
        return { op: "set", ok: false, entity: found, reason: "changed" };
      }
      const current = await marks.read(baseUrl);
      if (
        !Object.hasOwn(current, found.entityId) &&
        Object.keys(current).length >= MAX_EVERYDAY_MARKS
      ) {
        return { op: "set", ok: false, entity: found, reason: "too_many" };
      }
      signal?.throwIfAborted();
      await marks.write(baseUrl, found.entityId, found.fingerprint);
      return { op: "set", ok: true, entity: { ...found, marked: true, changed: false } };
    }

    const current = await marks.read(baseUrl);
    const entities: SmartHomeEverydayEntity[] = [];
    let truncated = false;
    for (const id of [...states.keys()].sort()) {
      const entity = await this.describe(states.get(id)!, areaMap, states, current);
      if (!entity) continue;
      if (entities.length >= MAX_LISTED) {
        truncated = true;
        break;
      }
      entities.push(entity);
    }
    return { op: "list", entities, truncated, areasAvailable: areaMap.available };
  }

  /** Undefined for entities that do not need a mark or cannot be controlled at all. */
  private async describe(
    raw: RawHaState,
    areaMap: HaAreaMap,
    states: Map<string, RawHaState>,
    marks: Readonly<Record<string, string>>,
  ): Promise<SmartHomeEverydayEntity | undefined> {
    const summary = toSmartHomeDeviceSummary(raw, areaMap.entityAreas.get(raw.entity_id));
    if (!summary) return undefined;
    const reviewed = await reviewEntity(raw, areaMap, async () => states);
    if (!needsMark(reviewed)) return undefined;
    const fingerprint = everydayFingerprint(reviewed);
    const blocked = blockedReason(reviewed);
    const saved = Object.hasOwn(marks, reviewed.entityId) ? marks[reviewed.entityId] : undefined;
    const marked = saved === fingerprint && !blocked;
    return {
      entityId: summary.entityId,
      domain: summary.domain,
      name: summary.friendlyName,
      ...(summary.area ? { area: summary.area } : {}),
      ...(reviewed.members
        ? {
            members: reviewed.members.map((member) => ({
              entityId: member.entityId,
              name: sanitizeUntrustedLabel(member.friendlyName) || member.entityId.slice(0, 200),
            })),
          }
        : {}),
      marked,
      changed: saved !== undefined && saved !== fingerprint,
      ...(blocked ? { blockedReason: blocked } : {}),
      fingerprint,
    };
  }
}
