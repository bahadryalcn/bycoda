import {
  SMART_HOME_DOMAINS,
  SMART_HOME_MAX_ENTITY_ID_LENGTH,
  type SmartHomeControlAction,
  type SmartHomeControlArgs,
  type SmartHomeDeviceSummary,
  type SmartHomeDomain,
  type SmartHomeEntityAttributesSummary,
} from "../../src/shared/model/host-contracts/smart-home";
import { sanitizeUntrustedLabel } from "./name-matcher";

export type RawHaState = {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed?: string;
  last_updated?: string;
};

const ALLOWED_DOMAIN_SET: ReadonlySet<string> = new Set(SMART_HOME_DOMAINS);
export const VALID_ENTITY_ID_RE = /^[a-z][a-z0-9_]*\.[a-z0-9_]+$/;

export function extractAllowedDomain(entityId: string): SmartHomeDomain | undefined {
  if (!VALID_ENTITY_ID_RE.test(entityId)) return undefined;
  const domain = entityId.slice(0, entityId.indexOf("."));
  return ALLOWED_DOMAIN_SET.has(domain) ? (domain as SmartHomeDomain) : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asStringList(value: unknown, maxItems: number, maxLen: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const item of value) {
    if (out.length >= maxItems) break;
    const cleaned = sanitizeUntrustedLabel(item, maxLen);
    if (cleaned) out.push(cleaned);
  }
  return out.length ? out : undefined;
}

function hasFeature(attributes: Record<string, unknown>, bit: number): boolean {
  const mask = asFiniteNumber(attributes.supported_features);
  return mask !== undefined && (Math.trunc(mask) & bit) !== 0;
}

const LIGHT_CAPABLE_COLOR_MODES = new Set([
  "brightness",
  "color_temp",
  "hs",
  "xy",
  "rgb",
  "rgbw",
  "rgbww",
]);

/** True only when a light advertises brightness dimming or color capabilities (not an on/off relay). */
export function hasLightBrightnessOrColor(attributes: Record<string, unknown>): boolean {
  if (Array.isArray(attributes.supported_color_modes)) {
    for (const mode of attributes.supported_color_modes) {
      if (typeof mode === "string" && LIGHT_CAPABLE_COLOR_MODES.has(mode.toLowerCase())) {
        return true;
      }
    }
  }
  if (asFiniteNumber(attributes.brightness) !== undefined) return true;
  if (asFiniteNumber(attributes.color_temp_kelvin) !== undefined) return true;
  if (
    Array.isArray(attributes.rgb_color) &&
    attributes.rgb_color.length === 3 &&
    attributes.rgb_color.every((v) => typeof v === "number" && Number.isFinite(v))
  ) {
    return true;
  }
  return false;
}

const MAX_GROUP_MEMBERS = 200;
const MAX_LISTED_SCENE_MEMBERS = 100;

function parseMemberList(raw: unknown): string[] | undefined {
  const list = typeof raw === "string" ? [raw] : raw;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_GROUP_MEMBERS) {
    return undefined;
  }
  const members = new Set<string>();
  for (const entry of list) {
    if (typeof entry !== "string") return undefined;
    const normalized = entry.trim().toLowerCase();
    if (normalized.length > SMART_HOME_MAX_ENTITY_ID_LENGTH) return undefined;
    if (!VALID_ENTITY_ID_RE.test(normalized)) return undefined;
    members.add(normalized);
  }
  return [...members];
}

/**
 * Extracts Home Assistant scene or group member IDs from `attributes.entity_id`. Returns
 * `undefined` when missing, empty, malformed or too long, so callers fail closed. Never shortens.
 */
export function extractSceneMembers(attributes: Record<string, unknown>): string[] | undefined {
  return parseMemberList(attributes.entity_id);
}

/** Like `extractSceneMembers`, plus `group_entities`, which integrations use for their groups. */
export function extractGroupMembers(attributes: Record<string, unknown>): string[] | undefined {
  if (attributes.group_entities === undefined) return extractSceneMembers(attributes);
  const own = parseMemberList(attributes.group_entities);
  if (attributes.entity_id === undefined || !own) return own;
  const helper = extractSceneMembers(attributes);
  return helper && [...new Set([...own, ...helper])];
}

/** Decodes Home Assistant supported_features bitmasks and attributes into readable capabilities. */
export function describeEntitySupports(
  domain: SmartHomeDomain,
  attributes: Record<string, unknown>,
): string[] {
  const supports: string[] = [];
  switch (domain) {
    case "light": {
      supports.push("turn_on", "turn_off", "toggle");
      const modes = Array.isArray(attributes.supported_color_modes)
        ? attributes.supported_color_modes.filter((m): m is string => typeof m === "string")
        : [];
      if (
        modes.some((m) =>
          ["brightness", "color_temp", "hs", "xy", "rgb", "rgbw", "rgbww"].includes(m),
        ) ||
        asFiniteNumber(attributes.brightness) !== undefined
      ) {
        supports.push("brightness");
      }
      if (
        modes.includes("color_temp") ||
        asFiniteNumber(attributes.color_temp_kelvin) !== undefined
      ) {
        supports.push("color_temp");
      }
      if (modes.some((m) => ["hs", "xy", "rgb", "rgbw", "rgbww"].includes(m))) {
        supports.push("rgb_color");
      }
      break;
    }
    case "switch":
    case "input_boolean":
      supports.push("turn_on", "turn_off", "toggle");
      break;
    case "fan":
      supports.push("turn_on", "turn_off", "toggle");
      if (hasFeature(attributes, 1) || asFiniteNumber(attributes.percentage) !== undefined) {
        supports.push("set_percentage");
      }
      if (hasFeature(attributes, 2) || typeof attributes.oscillating === "boolean") {
        supports.push("oscillate");
      }
      if (hasFeature(attributes, 4) || typeof attributes.direction === "string") {
        supports.push("set_direction");
      }
      if (hasFeature(attributes, 8) || Array.isArray(attributes.preset_modes)) {
        supports.push("set_preset_mode");
      }
      break;
    case "climate":
      supports.push("set_hvac_mode");
      if (hasFeature(attributes, 1) || asFiniteNumber(attributes.temperature) !== undefined) {
        supports.push("set_temperature");
      }
      if (hasFeature(attributes, 2)) supports.push("set_temperature_range");
      if (hasFeature(attributes, 4)) supports.push("set_humidity");
      if (hasFeature(attributes, 8) || Array.isArray(attributes.fan_modes))
        supports.push("set_fan_mode");
      if (hasFeature(attributes, 16) || Array.isArray(attributes.preset_modes)) {
        supports.push("set_preset_mode");
      }
      if (hasFeature(attributes, 32) || Array.isArray(attributes.swing_modes)) {
        supports.push("set_swing_mode");
      }
      if (hasFeature(attributes, 128)) supports.push("turn_off");
      if (hasFeature(attributes, 256)) supports.push("turn_on");
      break;
    case "cover":
      if (hasFeature(attributes, 1) || attributes.supported_features === undefined)
        supports.push("open");
      if (hasFeature(attributes, 2) || attributes.supported_features === undefined)
        supports.push("close");
      if (hasFeature(attributes, 4)) supports.push("set_position");
      if (hasFeature(attributes, 8)) supports.push("stop");
      if (hasFeature(attributes, 16)) supports.push("open_tilt");
      if (hasFeature(attributes, 32)) supports.push("close_tilt");
      if (hasFeature(attributes, 64)) supports.push("stop_tilt");
      if (hasFeature(attributes, 128)) supports.push("set_tilt_position");
      break;
    case "media_player":
      if (hasFeature(attributes, 128)) supports.push("turn_on");
      if (hasFeature(attributes, 256)) supports.push("turn_off");
      if (hasFeature(attributes, 16384)) supports.push("play");
      if (hasFeature(attributes, 1)) supports.push("pause");
      if (hasFeature(attributes, 4096)) supports.push("stop");
      if (hasFeature(attributes, 32)) supports.push("next_track");
      if (hasFeature(attributes, 16)) supports.push("previous_track");
      if (hasFeature(attributes, 4)) supports.push("volume_set");
      if (hasFeature(attributes, 8)) supports.push("volume_mute");
      if (hasFeature(attributes, 1024)) supports.push("volume_step");
      if (hasFeature(attributes, 2048) || Array.isArray(attributes.source_list)) {
        supports.push("select_source");
      }
      if (hasFeature(attributes, 65536) || Array.isArray(attributes.sound_mode_list)) {
        supports.push("select_sound_mode");
      }
      if (!supports.length) supports.push("turn_on", "turn_off", "play", "pause");
      break;
    case "scene":
      supports.push("activate");
      break;
    case "script":
      supports.push("run");
      break;
    case "vacuum":
      if (hasFeature(attributes, 1024) || attributes.supported_features === undefined)
        supports.push("start");
      if (hasFeature(attributes, 8)) supports.push("pause");
      if (hasFeature(attributes, 16)) supports.push("stop");
      if (hasFeature(attributes, 32)) supports.push("return_to_base");
      if (hasFeature(attributes, 256)) supports.push("locate");
      if (hasFeature(attributes, 64) || Array.isArray(attributes.fan_speed_list)) {
        supports.push("set_fan_speed");
      }
      break;
    case "lock":
      supports.push("lock", "unlock");
      if (hasFeature(attributes, 1)) supports.push("open");
      break;
    case "alarm_control_panel":
      supports.push("disarm");
      if (hasFeature(attributes, 1)) supports.push("arm_home");
      if (hasFeature(attributes, 2)) supports.push("arm_away");
      if (hasFeature(attributes, 4)) supports.push("arm_night");
      if (hasFeature(attributes, 32)) supports.push("arm_vacation");
      if (supports.length === 1) supports.push("arm_home", "arm_away");
      break;
  }
  return supports;
}

/** Extracts an allowlisted, bounded summary of entity attributes (never raw unbounded JSON). */
export function summarizeEntityAttributes(
  domain: SmartHomeDomain,
  attributes: Record<string, unknown>,
): SmartHomeEntityAttributesSummary | undefined {
  const out: SmartHomeEntityAttributesSummary = {};
  if (domain === "light") {
    const brightness = asFiniteNumber(attributes.brightness);
    if (brightness !== undefined) {
      out.brightnessPct = Math.max(0, Math.min(100, Math.round((brightness / 255) * 100)));
    }
    const kelvin = asFiniteNumber(attributes.color_temp_kelvin);
    if (kelvin !== undefined && kelvin >= 500 && kelvin <= 30000)
      out.colorTempKelvin = Math.round(kelvin);
    const minK = asFiniteNumber(attributes.min_color_temp_kelvin);
    if (minK !== undefined && minK >= 500 && minK <= 30000)
      out.minColorTempKelvin = Math.round(minK);
    const maxK = asFiniteNumber(attributes.max_color_temp_kelvin);
    if (maxK !== undefined && maxK >= 500 && maxK <= 30000)
      out.maxColorTempKelvin = Math.round(maxK);
    if (
      Array.isArray(attributes.rgb_color) &&
      attributes.rgb_color.length === 3 &&
      attributes.rgb_color.every(
        (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 255,
      )
    ) {
      out.rgbColor = [
        Math.round(attributes.rgb_color[0] as number),
        Math.round(attributes.rgb_color[1] as number),
        Math.round(attributes.rgb_color[2] as number),
      ];
    }
  } else if (domain === "fan") {
    const pct = asFiniteNumber(attributes.percentage);
    if (pct !== undefined) out.percentage = Math.max(0, Math.min(100, Math.round(pct)));
    if (typeof attributes.oscillating === "boolean") out.oscillating = attributes.oscillating;
    const dir = sanitizeUntrustedLabel(attributes.direction, 40);
    if (dir) out.direction = dir;
    const preset = sanitizeUntrustedLabel(attributes.preset_mode, 80);
    if (preset) out.presetMode = preset;
    const presets = asStringList(attributes.preset_modes, 30, 80);
    if (presets) out.presetModes = presets;
  } else if (domain === "climate") {
    const temp = asFiniteNumber(attributes.temperature);
    if (temp !== undefined) out.temperature = temp;
    const curTemp = asFiniteNumber(attributes.current_temperature);
    if (curTemp !== undefined) out.currentTemperature = curTemp;
    const low = asFiniteNumber(attributes.target_temp_low);
    if (low !== undefined) out.targetTempLow = low;
    const high = asFiniteNumber(attributes.target_temp_high);
    if (high !== undefined) out.targetTempHigh = high;
    const minT = asFiniteNumber(attributes.min_temp);
    if (minT !== undefined) out.minTemp = minT;
    const maxT = asFiniteNumber(attributes.max_temp);
    if (maxT !== undefined) out.maxTemp = maxT;
    const hum = asFiniteNumber(attributes.humidity);
    if (hum !== undefined) out.humidity = hum;
    const curHum = asFiniteNumber(attributes.current_humidity);
    if (curHum !== undefined) out.currentHumidity = curHum;
    const hvacModes = asStringList(attributes.hvac_modes, 16, 40);
    if (hvacModes) out.hvacModes = hvacModes;
    const preset = sanitizeUntrustedLabel(attributes.preset_mode, 80);
    if (preset) out.presetMode = preset;
    const presets = asStringList(attributes.preset_modes, 30, 80);
    if (presets) out.presetModes = presets;
    const fan = sanitizeUntrustedLabel(attributes.fan_mode, 80);
    if (fan) out.fanMode = fan;
    const fans = asStringList(attributes.fan_modes, 30, 80);
    if (fans) out.fanModes = fans;
    const swing = sanitizeUntrustedLabel(attributes.swing_mode, 80);
    if (swing) out.swingMode = swing;
    const swings = asStringList(attributes.swing_modes, 30, 80);
    if (swings) out.swingModes = swings;
  } else if (domain === "cover") {
    const pos = asFiniteNumber(attributes.current_position);
    if (pos !== undefined) out.position = Math.max(0, Math.min(100, Math.round(pos)));
    const tilt = asFiniteNumber(attributes.current_tilt_position);
    if (tilt !== undefined) out.tiltPosition = Math.max(0, Math.min(100, Math.round(tilt)));
  } else if (domain === "media_player") {
    const vol = asFiniteNumber(attributes.volume_level);
    if (vol !== undefined) out.volumePct = Math.max(0, Math.min(100, Math.round(vol * 100)));
    if (typeof attributes.is_volume_muted === "boolean") out.muted = attributes.is_volume_muted;
    const src = sanitizeUntrustedLabel(attributes.source, 120);
    if (src) out.source = src;
    const sources = asStringList(attributes.source_list, 40, 120);
    if (sources) out.sourceList = sources;
    const sm = sanitizeUntrustedLabel(attributes.sound_mode, 120);
    if (sm) out.soundMode = sm;
    const sms = asStringList(attributes.sound_mode_list, 40, 120);
    if (sms) out.soundModeList = sms;
  } else if (domain === "vacuum") {
    const fs = sanitizeUntrustedLabel(attributes.fan_speed, 80);
    if (fs) out.fanSpeed = fs;
    const fsl = asStringList(attributes.fan_speed_list, 30, 80);
    if (fsl) out.fanSpeedList = fsl;
    const bat = asFiniteNumber(attributes.battery_level);
    if (bat !== undefined && bat >= 0 && bat <= 100) out.batteryLevel = Math.round(bat);
  } else if (domain === "scene") {
    const members = extractSceneMembers(attributes);
    if (members) out.sceneMembers = members.slice(0, MAX_LISTED_SCENE_MEMBERS);
  }
  return Object.keys(out).length ? out : undefined;
}

export function toSmartHomeDeviceSummary(
  raw: RawHaState,
  areaName?: string,
): SmartHomeDeviceSummary | undefined {
  const domain = extractAllowedDomain(raw.entity_id);
  if (!domain || raw.entity_id.length > SMART_HOME_MAX_ENTITY_ID_LENGTH) return undefined;
  const attributes =
    raw.attributes && typeof raw.attributes === "object" && !Array.isArray(raw.attributes)
      ? raw.attributes
      : {};
  const friendlyName =
    sanitizeUntrustedLabel(attributes.friendly_name, 160) ||
    sanitizeUntrustedLabel(raw.entity_id, 160);
  const area = areaName ? sanitizeUntrustedLabel(areaName, 100) || undefined : undefined;
  const deviceClass = sanitizeUntrustedLabel(attributes.device_class, 64) || undefined;
  const summaryAttrs = summarizeEntityAttributes(domain, attributes);
  return {
    entityId: raw.entity_id,
    domain,
    friendlyName,
    ...(area ? { area } : {}),
    state: sanitizeUntrustedLabel(raw.state, 100) || "unknown",
    ...(deviceClass ? { deviceClass } : {}),
    supports: describeEntitySupports(domain, attributes),
    ...(summaryAttrs ? { attributes: summaryAttrs } : {}),
    ...(typeof raw.last_changed === "string"
      ? { lastChanged: sanitizeUntrustedLabel(raw.last_changed, 64) }
      : {}),
  };
}

/** Translates a toggle request into an explicit turn_on or turn_off using freshly read state. */
export function resolveToggleAction(
  domain: SmartHomeDomain,
  currentState: string,
): "turn_on" | "turn_off" {
  if (
    domain !== "light" &&
    domain !== "switch" &&
    domain !== "fan" &&
    domain !== "media_player" &&
    domain !== "input_boolean"
  ) {
    throw new Error(`Action "toggle" is not supported for domain "${domain}".`);
  }
  const normalized = currentState.trim().toLowerCase();
  if (!normalized || normalized === "unknown" || normalized === "unavailable") {
    throw new Error(
      `Cannot toggle ${domain} while its state is "${normalized || "unknown"}"; specify turn_on or turn_off explicitly.`,
    );
  }
  if (normalized === "off") return "turn_on";
  return "turn_off";
}

export type AllowedServiceCall = {
  domain: SmartHomeDomain;
  service: string;
  serviceData: Record<string, unknown>;
  resolvedAction: SmartHomeControlAction;
  /** Returns true when `after` confirms the requested change took effect. */
  verifyState: (before: RawHaState, after: RawHaState) => boolean;
};

const ALL_PARAM_KEYS = [
  "brightnessPct",
  "colorTempKelvin",
  "rgbColor",
  "transitionSeconds",
  "percentage",
  "oscillating",
  "direction",
  "presetMode",
  "hvacMode",
  "temperature",
  "targetTempLow",
  "targetTempHigh",
  "humidity",
  "fanMode",
  "swingMode",
  "position",
  "tiltPosition",
  "volumePct",
  "muted",
  "source",
  "soundMode",
  "fanSpeed",
] as const satisfies readonly (keyof SmartHomeControlArgs)[];

function assertOnlyParams(
  args: SmartHomeControlArgs,
  allowed: readonly (keyof SmartHomeControlArgs)[],
) {
  const allowedSet = new Set<string>(allowed);
  for (const key of ALL_PARAM_KEYS) {
    if (args[key] !== undefined && !allowedSet.has(key)) {
      throw new Error(`Parameter "${key}" is not allowed for action "${args.action}".`);
    }
  }
}

function assertInReportedList(value: string, reported: unknown, label: string): void {
  if (!Array.isArray(reported) || reported.length === 0) return;
  const strings = reported.filter((item): item is string => typeof item === "string");
  if (strings.length > 0 && !strings.includes(value)) {
    const allowed = strings
      .slice(0, 12)
      .map((item) => JSON.stringify(sanitizeUntrustedLabel(item, 60)));
    throw new Error(
      `Unsupported ${label} ${JSON.stringify(sanitizeUntrustedLabel(value, 60))}. Allowed device values (untrusted data): ${allowed.join(", ")}.`,
    );
  }
}

function assertNumericRange(value: number, min: number, max: number, label: string): void {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label} must be between ${min} and ${max}.`);
  }
}

function stateChangedOrUpdated(before: RawHaState, after: RawHaState): boolean {
  return (
    after.state !== before.state ||
    (after.last_updated !== undefined && after.last_updated !== before.last_updated) ||
    (after.last_changed !== undefined && after.last_changed !== before.last_changed)
  );
}

/**
 * Maps a validated tool call onto a strictly allowlisted Home Assistant domain/service/payload.
 * Never allows raw service names or unvalidated fields.
 */
export function buildAllowedServiceCall(
  entity: RawHaState,
  args: SmartHomeControlArgs,
): AllowedServiceCall {
  const domain = extractAllowedDomain(entity.entity_id);
  if (!domain) {
    throw new Error(`Entity "${entity.entity_id}" is outside the allowed smart home domains.`);
  }
  const attrs =
    entity.attributes && typeof entity.attributes === "object" && !Array.isArray(entity.attributes)
      ? entity.attributes
      : {};
  const resolvedAction: SmartHomeControlAction =
    args.action === "toggle" ? resolveToggleAction(domain, entity.state) : args.action;

  const baseData: Record<string, unknown> = { entity_id: entity.entity_id };

  switch (domain) {
    case "light": {
      if (resolvedAction === "turn_on") {
        assertOnlyParams(args, [
          "brightnessPct",
          "colorTempKelvin",
          "rgbColor",
          "transitionSeconds",
        ]);
        if (args.brightnessPct !== undefined) {
          assertNumericRange(args.brightnessPct, 0, 100, "brightnessPct");
          baseData.brightness_pct = args.brightnessPct;
        }
        if (args.colorTempKelvin !== undefined) {
          const minK = asFiniteNumber(attrs.min_color_temp_kelvin) ?? 1000;
          const maxK = asFiniteNumber(attrs.max_color_temp_kelvin) ?? 20000;
          assertNumericRange(args.colorTempKelvin, minK, maxK, "colorTempKelvin");
          baseData.color_temp_kelvin = args.colorTempKelvin;
        }
        if (args.rgbColor !== undefined) {
          baseData.rgb_color = [...args.rgbColor];
        }
        if (args.transitionSeconds !== undefined) {
          assertNumericRange(args.transitionSeconds, 0, 300, "transitionSeconds");
          baseData.transition = args.transitionSeconds;
        }
        return {
          domain,
          service: "turn_on",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => {
            if (args.brightnessPct === 0) return after.state === "off";
            if (after.state !== "on") return false;
            if (args.brightnessPct !== undefined) {
              const observed = asFiniteNumber(after.attributes.brightness);
              if (observed !== undefined) {
                const observedPct = Math.round((observed / 255) * 100);
                if (Math.abs(observedPct - args.brightnessPct) > 4) return false;
              }
            }
            if (args.colorTempKelvin !== undefined) {
              const observedK = asFiniteNumber(after.attributes.color_temp_kelvin);
              if (observedK !== undefined && Math.abs(observedK - args.colorTempKelvin) > 200) {
                return false;
              }
            }
            return true;
          },
        };
      }
      if (resolvedAction === "turn_off") {
        assertOnlyParams(args, ["transitionSeconds"]);
        if (args.transitionSeconds !== undefined) {
          assertNumericRange(args.transitionSeconds, 0, 300, "transitionSeconds");
          baseData.transition = args.transitionSeconds;
        }
        return {
          domain,
          service: "turn_off",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.state === "off",
        };
      }
      throw new Error(`Action "${args.action}" is not allowed for light entities.`);
    }

    case "switch":
    case "input_boolean": {
      if (resolvedAction === "turn_on" || resolvedAction === "turn_off") {
        assertOnlyParams(args, []);
        const expected = resolvedAction === "turn_on" ? "on" : "off";
        return {
          domain,
          service: resolvedAction,
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.state === expected,
        };
      }
      throw new Error(`Action "${args.action}" is not allowed for ${domain} entities.`);
    }

    case "fan": {
      if (resolvedAction === "turn_on") {
        assertOnlyParams(args, ["percentage", "presetMode"]);
        if (args.percentage !== undefined) {
          assertNumericRange(args.percentage, 0, 100, "percentage");
          baseData.percentage = args.percentage;
        }
        if (args.presetMode !== undefined) {
          assertInReportedList(args.presetMode, attrs.preset_modes, "presetMode");
          baseData.preset_mode = args.presetMode;
        }
        return {
          domain,
          service: "turn_on",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.state === "on",
        };
      }
      if (resolvedAction === "turn_off") {
        assertOnlyParams(args, []);
        return {
          domain,
          service: "turn_off",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.state === "off",
        };
      }
      if (resolvedAction === "set_percentage") {
        assertOnlyParams(args, ["percentage"]);
        if (args.percentage === undefined)
          throw new Error("fan set_percentage requires percentage (0..100).");
        assertNumericRange(args.percentage, 0, 100, "percentage");
        baseData.percentage = args.percentage;
        return {
          domain,
          service: "set_percentage",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => {
            if (args.percentage === 0)
              return after.state === "off" || after.attributes.percentage === 0;
            const observed = asFiniteNumber(after.attributes.percentage);
            return observed !== undefined
              ? Math.abs(observed - args.percentage!) <= 5
              : after.state === "on";
          },
        };
      }
      if (resolvedAction === "set_preset_mode") {
        assertOnlyParams(args, ["presetMode"]);
        if (!args.presetMode) throw new Error("fan set_preset_mode requires presetMode.");
        assertInReportedList(args.presetMode, attrs.preset_modes, "presetMode");
        baseData.preset_mode = args.presetMode;
        return {
          domain,
          service: "set_preset_mode",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.attributes.preset_mode === args.presetMode,
        };
      }
      if (resolvedAction === "oscillate") {
        assertOnlyParams(args, ["oscillating"]);
        if (args.oscillating === undefined)
          throw new Error("fan oscillate requires oscillating boolean.");
        baseData.oscillating = args.oscillating;
        return {
          domain,
          service: "oscillate",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.attributes.oscillating === args.oscillating,
        };
      }
      if (resolvedAction === "set_direction") {
        assertOnlyParams(args, ["direction"]);
        if (!args.direction)
          throw new Error("fan set_direction requires direction (forward or reverse).");
        baseData.direction = args.direction;
        return {
          domain,
          service: "set_direction",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.attributes.direction === args.direction,
        };
      }
      throw new Error(`Action "${args.action}" is not allowed for fan entities.`);
    }

    case "climate": {
      if (resolvedAction === "turn_on" || resolvedAction === "turn_off") {
        assertOnlyParams(args, []);
        return {
          domain,
          service: resolvedAction,
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) =>
            resolvedAction === "turn_off"
              ? after.state === "off"
              : after.state !== "off" && after.state !== "unavailable",
        };
      }
      if (resolvedAction === "set_hvac_mode") {
        assertOnlyParams(args, ["hvacMode"]);
        if (!args.hvacMode) throw new Error("climate set_hvac_mode requires hvacMode.");
        assertInReportedList(args.hvacMode, attrs.hvac_modes, "hvacMode");
        baseData.hvac_mode = args.hvacMode;
        return {
          domain,
          service: "set_hvac_mode",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.state === args.hvacMode,
        };
      }
      if (resolvedAction === "set_temperature") {
        assertOnlyParams(args, ["temperature", "targetTempLow", "targetTempHigh", "hvacMode"]);
        const hasSingle = args.temperature !== undefined;
        const hasRange = args.targetTempLow !== undefined || args.targetTempHigh !== undefined;
        if (!hasSingle && !hasRange) {
          throw new Error(
            "climate set_temperature requires temperature or targetTempLow/targetTempHigh.",
          );
        }
        if (hasSingle && hasRange) {
          throw new Error("Specify either temperature or targetTempLow/targetTempHigh, not both.");
        }
        const minTemp = asFiniteNumber(attrs.min_temp) ?? 5;
        const maxTemp = asFiniteNumber(attrs.max_temp) ?? 45;
        if (hasSingle) {
          assertNumericRange(args.temperature!, minTemp, maxTemp, "temperature");
          baseData.temperature = args.temperature;
        } else {
          if (args.targetTempLow === undefined || args.targetTempHigh === undefined) {
            throw new Error("Both targetTempLow and targetTempHigh are required for range mode.");
          }
          assertNumericRange(args.targetTempLow, minTemp, maxTemp, "targetTempLow");
          assertNumericRange(args.targetTempHigh, minTemp, maxTemp, "targetTempHigh");
          if (args.targetTempLow >= args.targetTempHigh) {
            throw new Error("targetTempLow must be lower than targetTempHigh.");
          }
          baseData.target_temp_low = args.targetTempLow;
          baseData.target_temp_high = args.targetTempHigh;
        }
        if (args.hvacMode !== undefined) {
          assertInReportedList(args.hvacMode, attrs.hvac_modes, "hvacMode");
          baseData.hvac_mode = args.hvacMode;
        }
        return {
          domain,
          service: "set_temperature",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => {
            if (args.hvacMode && after.state !== args.hvacMode) return false;
            if (args.temperature !== undefined) {
              const observed = asFiniteNumber(after.attributes.temperature);
              return observed !== undefined && Math.abs(observed - args.temperature) <= 0.5;
            }
            const low = asFiniteNumber(after.attributes.target_temp_low);
            const high = asFiniteNumber(after.attributes.target_temp_high);
            return (
              low !== undefined &&
              high !== undefined &&
              Math.abs(low - args.targetTempLow!) <= 0.5 &&
              Math.abs(high - args.targetTempHigh!) <= 0.5
            );
          },
        };
      }
      if (resolvedAction === "set_humidity") {
        assertOnlyParams(args, ["humidity"]);
        if (args.humidity === undefined)
          throw new Error("climate set_humidity requires humidity (0..100).");
        const minHum = asFiniteNumber(attrs.min_humidity) ?? 0;
        const maxHum = asFiniteNumber(attrs.max_humidity) ?? 100;
        assertNumericRange(args.humidity, minHum, maxHum, "humidity");
        baseData.humidity = args.humidity;
        return {
          domain,
          service: "set_humidity",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => {
            const observed = asFiniteNumber(after.attributes.humidity);
            return observed !== undefined && Math.abs(observed - args.humidity!) <= 2;
          },
        };
      }
      if (resolvedAction === "set_preset_mode") {
        assertOnlyParams(args, ["presetMode"]);
        if (!args.presetMode) throw new Error("climate set_preset_mode requires presetMode.");
        assertInReportedList(args.presetMode, attrs.preset_modes, "presetMode");
        baseData.preset_mode = args.presetMode;
        return {
          domain,
          service: "set_preset_mode",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.attributes.preset_mode === args.presetMode,
        };
      }
      if (resolvedAction === "set_fan_mode") {
        assertOnlyParams(args, ["fanMode"]);
        if (!args.fanMode) throw new Error("climate set_fan_mode requires fanMode.");
        assertInReportedList(args.fanMode, attrs.fan_modes, "fanMode");
        baseData.fan_mode = args.fanMode;
        return {
          domain,
          service: "set_fan_mode",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.attributes.fan_mode === args.fanMode,
        };
      }
      if (resolvedAction === "set_swing_mode") {
        assertOnlyParams(args, ["swingMode"]);
        if (!args.swingMode) throw new Error("climate set_swing_mode requires swingMode.");
        assertInReportedList(args.swingMode, attrs.swing_modes, "swingMode");
        baseData.swing_mode = args.swingMode;
        return {
          domain,
          service: "set_swing_mode",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.attributes.swing_mode === args.swingMode,
        };
      }
      throw new Error(`Action "${args.action}" is not allowed for climate entities.`);
    }

    case "cover": {
      if (resolvedAction === "open") {
        assertOnlyParams(args, []);
        return {
          domain,
          service: "open_cover",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.state === "open" || after.state === "opening",
        };
      }
      if (resolvedAction === "close") {
        assertOnlyParams(args, []);
        return {
          domain,
          service: "close_cover",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.state === "closed" || after.state === "closing",
        };
      }
      if (resolvedAction === "stop") {
        assertOnlyParams(args, []);
        return {
          domain,
          service: "stop_cover",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.state !== "opening" && after.state !== "closing",
        };
      }
      if (resolvedAction === "set_position") {
        assertOnlyParams(args, ["position"]);
        if (args.position === undefined)
          throw new Error("cover set_position requires position (0..100).");
        assertNumericRange(args.position, 0, 100, "position");
        baseData.position = args.position;
        return {
          domain,
          service: "set_cover_position",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => {
            const observed = asFiniteNumber(after.attributes.current_position);
            if (observed !== undefined) return Math.abs(observed - args.position!) <= 4;
            if (args.position === 0) return after.state === "closed";
            if (args.position === 100) return after.state === "open";
            return false;
          },
        };
      }
      if (
        resolvedAction === "open_tilt" ||
        resolvedAction === "close_tilt" ||
        resolvedAction === "stop_tilt"
      ) {
        assertOnlyParams(args, []);
        const serviceMap = {
          open_tilt: "open_cover_tilt",
          close_tilt: "close_cover_tilt",
          stop_tilt: "stop_cover_tilt",
        } as const;
        return {
          domain,
          service: serviceMap[resolvedAction],
          serviceData: baseData,
          resolvedAction,
          verifyState: stateChangedOrUpdated,
        };
      }
      if (resolvedAction === "set_tilt_position") {
        assertOnlyParams(args, ["tiltPosition"]);
        if (args.tiltPosition === undefined) {
          throw new Error("cover set_tilt_position requires tiltPosition (0..100).");
        }
        assertNumericRange(args.tiltPosition, 0, 100, "tiltPosition");
        baseData.tilt_position = args.tiltPosition;
        return {
          domain,
          service: "set_cover_tilt_position",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => {
            const observed = asFiniteNumber(after.attributes.current_tilt_position);
            return observed !== undefined && Math.abs(observed - args.tiltPosition!) <= 4;
          },
        };
      }
      throw new Error(`Action "${args.action}" is not allowed for cover entities.`);
    }

    case "media_player": {
      if (resolvedAction === "turn_on" || resolvedAction === "turn_off") {
        assertOnlyParams(args, []);
        return {
          domain,
          service: resolvedAction,
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) =>
            resolvedAction === "turn_off"
              ? after.state === "off"
              : after.state !== "off" && after.state !== "unavailable",
        };
      }
      if (resolvedAction === "play") {
        assertOnlyParams(args, []);
        return {
          domain,
          service: "media_play",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.state === "playing",
        };
      }
      if (resolvedAction === "pause") {
        assertOnlyParams(args, []);
        return {
          domain,
          service: "media_pause",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.state === "paused",
        };
      }
      if (resolvedAction === "stop") {
        assertOnlyParams(args, []);
        return {
          domain,
          service: "media_stop",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) =>
            after.state === "idle" || after.state === "off" || after.state === "standby",
        };
      }
      if (resolvedAction === "next_track" || resolvedAction === "previous_track") {
        assertOnlyParams(args, []);
        return {
          domain,
          service: resolvedAction === "next_track" ? "media_next_track" : "media_previous_track",
          serviceData: baseData,
          resolvedAction,
          verifyState: stateChangedOrUpdated,
        };
      }
      if (resolvedAction === "volume_set") {
        assertOnlyParams(args, ["volumePct"]);
        if (args.volumePct === undefined) {
          throw new Error("media_player volume_set requires volumePct (0..100).");
        }
        assertNumericRange(args.volumePct, 0, 100, "volumePct");
        const level = Number((args.volumePct / 100).toFixed(2));
        baseData.volume_level = level;
        return {
          domain,
          service: "volume_set",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => {
            const observed = asFiniteNumber(after.attributes.volume_level);
            return observed !== undefined && Math.abs(observed - level) <= 0.03;
          },
        };
      }
      if (resolvedAction === "volume_mute") {
        assertOnlyParams(args, ["muted"]);
        if (args.muted === undefined) {
          throw new Error("media_player volume_mute requires muted boolean.");
        }
        baseData.is_volume_muted = args.muted;
        return {
          domain,
          service: "volume_mute",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.attributes.is_volume_muted === args.muted,
        };
      }
      if (resolvedAction === "volume_up" || resolvedAction === "volume_down") {
        assertOnlyParams(args, []);
        return {
          domain,
          service: resolvedAction,
          serviceData: baseData,
          resolvedAction,
          verifyState: (before, after) => {
            const prevVol = asFiniteNumber(before.attributes.volume_level);
            const nextVol = asFiniteNumber(after.attributes.volume_level);
            if (prevVol !== undefined && nextVol !== undefined && prevVol !== nextVol) return true;
            return stateChangedOrUpdated(before, after);
          },
        };
      }
      if (resolvedAction === "select_source") {
        assertOnlyParams(args, ["source"]);
        if (!args.source) throw new Error("media_player select_source requires source.");
        assertInReportedList(args.source, attrs.source_list, "source");
        baseData.source = args.source;
        return {
          domain,
          service: "select_source",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.attributes.source === args.source,
        };
      }
      if (resolvedAction === "select_sound_mode") {
        assertOnlyParams(args, ["soundMode"]);
        if (!args.soundMode) throw new Error("media_player select_sound_mode requires soundMode.");
        assertInReportedList(args.soundMode, attrs.sound_mode_list, "soundMode");
        baseData.sound_mode = args.soundMode;
        return {
          domain,
          service: "select_sound_mode",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.attributes.sound_mode === args.soundMode,
        };
      }
      throw new Error(`Action "${args.action}" is not allowed for media_player entities.`);
    }

    case "scene": {
      if (resolvedAction === "turn_on" || resolvedAction === "activate") {
        assertOnlyParams(args, ["transitionSeconds"]);
        if (args.transitionSeconds !== undefined) {
          assertNumericRange(args.transitionSeconds, 0, 300, "transitionSeconds");
          baseData.transition = args.transitionSeconds;
        }
        return {
          domain,
          service: "turn_on",
          serviceData: baseData,
          resolvedAction: "turn_on",
          verifyState: stateChangedOrUpdated,
        };
      }
      throw new Error(`Action "${args.action}" is not allowed for scene entities.`);
    }

    case "script": {
      if (resolvedAction === "run" || resolvedAction === "turn_on") {
        assertOnlyParams(args, []);
        return {
          domain,
          service: "turn_on",
          serviceData: baseData,
          resolvedAction: "run",
          verifyState: (before, after) =>
            after.state === "on" ||
            after.attributes.last_triggered !== before.attributes.last_triggered ||
            stateChangedOrUpdated(before, after),
        };
      }
      throw new Error(`Action "${args.action}" is not allowed for script entities.`);
    }

    case "vacuum": {
      if (
        resolvedAction === "start" ||
        resolvedAction === "pause" ||
        resolvedAction === "stop" ||
        resolvedAction === "return_to_base" ||
        resolvedAction === "locate"
      ) {
        assertOnlyParams(args, []);
        return {
          domain,
          service: resolvedAction,
          serviceData: baseData,
          resolvedAction,
          verifyState: (before, after) => {
            if (resolvedAction === "start") return after.state === "cleaning";
            if (resolvedAction === "pause") return after.state === "paused";
            if (resolvedAction === "stop")
              return after.state === "idle" || after.state === "docked";
            if (resolvedAction === "return_to_base") {
              return after.state === "returning" || after.state === "docked";
            }
            return stateChangedOrUpdated(before, after);
          },
        };
      }
      if (resolvedAction === "set_fan_speed") {
        assertOnlyParams(args, ["fanSpeed"]);
        if (!args.fanSpeed) throw new Error("vacuum set_fan_speed requires fanSpeed.");
        assertInReportedList(args.fanSpeed, attrs.fan_speed_list, "fanSpeed");
        baseData.fan_speed = args.fanSpeed;
        return {
          domain,
          service: "set_fan_speed",
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => after.attributes.fan_speed === args.fanSpeed,
        };
      }
      throw new Error(`Action "${args.action}" is not allowed for vacuum entities.`);
    }

    case "lock": {
      if (resolvedAction === "lock" || resolvedAction === "unlock" || resolvedAction === "open") {
        assertOnlyParams(args, []);
        return {
          domain,
          service: resolvedAction,
          serviceData: baseData,
          resolvedAction,
          verifyState: (_before, after) => {
            if (resolvedAction === "lock") return after.state === "locked";
            if (resolvedAction === "unlock") return after.state === "unlocked";
            return after.state === "open" || after.state === "unlocked";
          },
        };
      }
      throw new Error(`Action "${args.action}" is not allowed for lock entities.`);
    }

    case "alarm_control_panel": {
      const alarmMap: Partial<
        Record<SmartHomeControlAction, { service: string; expected: string }>
      > = {
        arm_home: { service: "alarm_arm_home", expected: "armed_home" },
        arm_away: { service: "alarm_arm_away", expected: "armed_away" },
        arm_night: { service: "alarm_arm_night", expected: "armed_night" },
        arm_vacation: { service: "alarm_arm_vacation", expected: "armed_vacation" },
        disarm: { service: "alarm_disarm", expected: "disarmed" },
      };
      const mapped = alarmMap[resolvedAction];
      if (!mapped) {
        throw new Error(`Action "${args.action}" is not allowed for alarm_control_panel entities.`);
      }
      assertOnlyParams(args, []);
      return {
        domain,
        service: mapped.service,
        serviceData: baseData,
        resolvedAction,
        verifyState: (_before, after) => after.state === mapped.expected,
      };
    }
  }
}
