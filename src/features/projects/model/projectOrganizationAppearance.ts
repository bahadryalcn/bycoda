import { isHexColor } from "../../../shared/lib/colorUtils";
import { projectKey } from "../../../shared/lib/paths";
import { ModelRoutingScopeSchema } from "../../../shared/model/host-contracts/model-routing";
import {
  loadSessionAppearance,
  saveSessionAppearance,
  sessionAppearanceKey,
  SESSION_APPEARANCE_KEY,
  type SessionAppearance,
} from "../../sessions/public/sessionAppearance";
import {
  CHAT_BACKGROUND_OPACITY_MAX,
  CHAT_BACKGROUND_OPACITY_MIN,
  loadChatBackgroundEmptyOpacity,
  loadChatBackgroundScope,
  loadChatBackgroundSessionOpacity,
  NEW_THREAD_BACKGROUND_EFFECTS,
  type NewThreadBackgroundEffect,
} from "../../settings/public/appearance";
import { rememberBackground } from "../../settings/public/backgroundHistoryModel";
import {
  loadRailBackgrounds,
  loadTabGroupColors,
  loadTabGroupCustomColors,
  loadTabGroupLogos,
  loadTabGroupMascots,
  notifyTabGroupLogosChanged,
  saveRailBackgrounds,
  saveTabGroupColor,
  saveTabGroupCustomColor,
  saveTabGroupMascot,
  TAB_GROUP_COLORS,
  type RailBackground,
} from "../../workspace/public/tabGroups";
import { validateChatBackgroundMedia } from "../runtime/backgroundMedia";
import { saveChatBackgroundFrom } from "./chatBackground";
import {
  clearProjectChatBackgroundSetting,
  loadProjectChatBackgroundSettings,
  saveProjectChatBackgroundSettings,
} from "./projectChatBackground";
import { loadProjectGroups, type ProjectGroup, type updateProjectGroup } from "./projectGroups";
import { projectKind, setProjectKind } from "./projectKinds";
import {
  clearProjectLogo,
  importLogoFile,
  removeLogoFiles,
  setProjectLogoFrom,
} from "./projectLogos";
import { normalizeProjectMascotName, PROJECT_MASCOTS } from "./projectMascots";

export const appearanceKeys = [
  "bycoda.projectKinds",
  "bycoda:tab-group:colors",
  "bycoda:tab-group:custom-colors",
  "bycoda:tab-group:rail-backgrounds",
  "bycoda:tab-group:logos",
  "bycoda:tab-group:mascots",
  "bycoda:project-chat-backgrounds",
  SESSION_APPEARANCE_KEY,
];

export const appearanceOptions = {
  icons: PROJECT_MASCOTS.map(({ name, label }) => ({ id: name, label })),
  colors: TAB_GROUP_COLORS.map((color, index) => ({ index, color })),
  backgroundEffects: NEW_THREAD_BACKGROUND_EFFECTS,
  backgroundOpacity: { min: CHAT_BACKGROUND_OPACITY_MIN, max: CHAT_BACKGROUND_OPACITY_MAX },
  backgroundScope: ["empty", "all"] as const,
};

export type OrganizationColor = number | string | null;
export function organizationColor(value: unknown): OrganizationColor {
  if (value === null) return null;
  if (typeof value === "string" && isHexColor(value)) return value.toLowerCase();
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value < TAB_GROUP_COLORS.length
  )
    return value;
  throw new Error("Use a palette index, a six-digit HEX color, or null to reset");
}

export function projectAppearance(cwd: string) {
  const key = projectKey(cwd);
  return {
    color: loadTabGroupCustomColors()[key] ?? loadTabGroupColors()[key] ?? null,
    tag: projectKind(cwd) ?? null,
    icon: loadTabGroupMascots()[key] ?? null,
    customLogo: Boolean(loadTabGroupLogos()[key]),
    railBackground: loadRailBackgrounds(key),
    chatBackground: backgroundMetadata(key),
  };
}

function backgroundMetadata(key: string) {
  const background = loadProjectChatBackgroundSettings(key);
  if (!background) return null;
  const { emptyOpacity, sessionOpacity, scope, effect } = background;
  return { emptyOpacity, sessionOpacity, scope, effect };
}

export function sessionAppearance(id: string) {
  const stored = loadSessionAppearance(id);
  const chatBackground = backgroundMetadata(sessionAppearanceKey(id));
  if (!stored && !chatBackground) return undefined;
  const { color, tag, icon, logo, background } = stored ?? {};
  return {
    color,
    tag,
    icon,
    customLogo: Boolean(logo),
    railBackground: background,
    chatBackground,
  };
}

export function groupAppearance(group: ProjectGroup) {
  const railBackground = loadRailBackgrounds(group.id);
  return {
    ...(group.customColor !== undefined || group.colorIndex !== undefined
      ? { color: group.customColor ?? group.colorIndex }
      : {}),
    ...(group.kind && { tag: group.kind }),
    ...(group.mascot && { icon: group.mascot }),
    ...(Object.keys(railBackground).length > 0 && { railBackground }),
  };
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const assetPath = (value: unknown) => {
  if (typeof value !== "string" || !value || value.length > 4096 || /[\0\\:]/.test(value))
    throw new Error("Use a file path relative to the project working directory");
  if (value.split("/").some((part) => !part || part === "." || part === ".."))
    throw new Error("Use a file path relative to the project working directory");
  return value;
};

type PreparedChange = {
  save: (writers: { updateGroup: typeof updateProjectGroup }) => void | Promise<void>;
  verify: () => boolean;
};

export function prepareAppearanceChange(
  change: Record<string, unknown>,
  context: { projectCwd: string; workingCwd: string },
  group: (id: unknown) => ProjectGroup,
  session: (id: unknown) => string,
  exact: (value: Record<string, unknown>, keys: string[]) => void,
  assertCurrent: () => Promise<void>,
): PreparedChange {
  const key = projectKey(context.projectCwd);
  switch (change.kind) {
    case "projectColor":
    case "groupColor": {
      const groupId = change.kind === "groupColor" ? group(change.groupId).id : null;
      exact(change, groupId ? ["kind", "groupId", "color"] : ["kind", "color"]);
      const color = organizationColor(change.color);
      if (groupId) {
        return groupUpdate(groupId, (row) => ({
          ...row,
          colorIndex: typeof color === "number" ? color : undefined,
          customColor: typeof color === "string" ? color : undefined,
        }));
      }
      return {
        save: () => {
          if (typeof color === "string") saveTabGroupCustomColor(key, color);
          else saveTabGroupColor(key, color);
        },
        verify: () => projectAppearance(context.projectCwd).color === color,
      };
    }
    case "projectTag":
    case "groupTag": {
      const groupId = change.kind === "groupTag" ? group(change.groupId).id : null;
      exact(change, groupId ? ["kind", "groupId", "tag"] : ["kind", "tag"]);
      const parsedTag = change.tag === null ? null : ModelRoutingScopeSchema.safeParse(change.tag);
      if (parsedTag !== null && !parsedTag.success)
        throw new Error("Use personal, work, or null for tag");
      const tag = parsedTag === null ? undefined : parsedTag.data;
      if (groupId) return groupUpdate(groupId, (row) => ({ ...row, kind: tag }));
      return {
        save: () => {
          if (!setProjectKind(context.projectCwd, tag))
            throw new Error("Could not save project tag");
        },
        verify: () => projectKind(context.projectCwd) === tag,
      };
    }
    case "projectIcon":
    case "groupIcon": {
      const groupId = change.kind === "groupIcon" ? group(change.groupId).id : null;
      exact(change, groupId ? ["kind", "groupId", "icon"] : ["kind", "icon"]);
      const icon = typeof change.icon === "string" ? normalizeProjectMascotName(change.icon) : null;
      if (!icon && change.icon !== null) throw new Error("Unknown project icon");
      if (groupId) return groupUpdate(groupId, (row) => ({ ...row, mascot: icon ?? undefined }));
      return {
        save: () => saveTabGroupMascot(key, icon),
        verify: () => (loadTabGroupMascots()[key] ?? null) === icon,
      };
    }
    case "railBackground": {
      const target = change.target === "group" ? group(change.groupId).id : key;
      exact(
        change,
        change.target === "group"
          ? ["kind", "target", "groupId", "part", "value"]
          : ["kind", "target", "part", "value"],
      );
      const { part, value } = change;
      if (
        !["project", "group"].includes(String(change.target)) ||
        (part !== "header" && part !== "body")
      )
        throw new Error("Invalid rail background target");
      const background = railBackgroundValue(value, exact);
      return {
        save: () =>
          saveRailBackgrounds(target, { ...loadRailBackgrounds(target), [part]: background }),
        verify: () => sameValue(loadRailBackgrounds(target)[part], background),
      };
    }
    case "projectLogo": {
      exact(change, ["kind", "path"]);
      const path = change.path === null ? null : assetPath(change.path);
      let saved: string | null = null;
      return {
        save: async () => {
          if (path === null) await clearProjectLogo(key);
          else saved = await setProjectLogoFrom(key, path, context.workingCwd);
        },
        verify: () => (loadTabGroupLogos()[key] ?? null) === saved,
      };
    }
    case "sessionColor": {
      exact(change, ["kind", "sessionId", "color"]);
      return sessionUpdate(
        session(change.sessionId),
        "color",
        organizationColor(change.color) ?? undefined,
      );
    }
    case "sessionIcon": {
      exact(change, ["kind", "sessionId", "icon"]);
      const icon = typeof change.icon === "string" ? normalizeProjectMascotName(change.icon) : null;
      if (!icon && change.icon !== null) throw new Error("Unknown session icon");
      return sessionUpdate(session(change.sessionId), "icon", icon ?? undefined);
    }
    case "sessionTag": {
      exact(change, ["kind", "sessionId", "tag"]);
      const parsedTag = change.tag === null ? null : ModelRoutingScopeSchema.safeParse(change.tag);
      if (parsedTag !== null && !parsedTag.success)
        throw new Error("Use personal, work, or null for tag");
      const tag = parsedTag === null ? undefined : parsedTag.data;
      return sessionUpdate(session(change.sessionId), "tag", tag);
    }
    case "sessionRowBackground": {
      exact(change, ["kind", "sessionId", "value"]);
      return sessionUpdate(
        session(change.sessionId),
        "background",
        railBackgroundValue(change.value, exact),
      );
    }
    case "sessionLogo": {
      exact(change, ["kind", "sessionId", "path"]);
      const id = session(change.sessionId);
      const path = change.path === null ? null : assetPath(change.path);
      let stored: string | undefined;
      return {
        save: async () => {
          if (path === null) await removeLogoFiles(sessionAppearanceKey(id));
          else stored = await importLogoFile(sessionAppearanceKey(id), path, context.workingCwd);
          await assertCurrent();
          saveSessionAppearance(id, { ...loadSessionAppearance(id), logo: stored });
          notifyTabGroupLogosChanged();
        },
        verify: () => loadSessionAppearance(id)?.logo === stored,
      };
    }
    case "projectChatBackground":
    case "sessionChatBackground": {
      const fields =
        change.kind === "sessionChatBackground" ? ["kind", "sessionId", "path"] : ["kind", "path"];
      const target =
        change.kind === "sessionChatBackground"
          ? sessionAppearanceKey(session(change.sessionId))
          : key;
      exact(change, [...fields, "emptyOpacity", "sessionOpacity", "scope", "effect"]);
      const previous = loadProjectChatBackgroundSettings(target);
      if (change.path === null) {
        exact(change, fields);
        return {
          save: () => {
            if (target === key) rememberBackground([previous?.path ?? null], key);
            clearProjectChatBackgroundSetting(target);
          },
          verify: () => loadProjectChatBackgroundSettings(target) === null,
        };
      }
      const source = change.path === undefined ? undefined : assetPath(change.path);
      if (!source && !previous) throw new Error("Choose a project background image first");
      const scope = change.scope ?? previous?.scope ?? loadChatBackgroundScope();
      if (scope !== "empty" && scope !== "all") throw new Error("Invalid background scope");
      const effect = change.effect ?? previous?.effect ?? "none";
      if (!NEW_THREAD_BACKGROUND_EFFECTS.includes(effect as NewThreadBackgroundEffect))
        throw new Error("Invalid background effect");
      const opacity = (value: unknown, fallback: number) => {
        if (value === undefined) return fallback;
        if (
          typeof value !== "number" ||
          !Number.isFinite(value) ||
          value < CHAT_BACKGROUND_OPACITY_MIN ||
          value > CHAT_BACKGROUND_OPACITY_MAX
        )
          throw new Error("Invalid background opacity");
        return value;
      };
      const settings = {
        path: previous?.path ?? "",
        emptyOpacity: opacity(
          change.emptyOpacity,
          previous?.emptyOpacity ?? loadChatBackgroundEmptyOpacity(),
        ),
        sessionOpacity: opacity(
          change.sessionOpacity,
          previous?.sessionOpacity ?? loadChatBackgroundSessionOpacity(),
        ),
        scope,
        effect: effect as NewThreadBackgroundEffect,
      } satisfies NonNullable<typeof previous>;
      return {
        save: async () => {
          if (source) {
            settings.path = await saveChatBackgroundFrom(source, context.workingCwd);
            await validateChatBackgroundMedia(settings.path);
            await assertCurrent();
            if (!sameValue(loadProjectChatBackgroundSettings(target), previous))
              throw new Error("Project background changed while importing the asset");
            if (target === key) rememberBackground([settings.path, previous?.path ?? null], key);
          }
          saveProjectChatBackgroundSettings(target, settings, Boolean(source));
        },
        verify: () => sameValue(loadProjectChatBackgroundSettings(target), settings),
      };
    }
    default:
      throw new Error("Unsupported organization change");
  }
}

export function railBackgroundValue(
  value: unknown,
  exact: (value: Record<string, unknown>, keys: string[]) => void,
): RailBackground | undefined {
  if (value === null) return undefined;
  if (typeof value !== "object" || !value || Array.isArray(value))
    throw new Error("Provide a color and opacity for the row background");
  const fields = value as Record<string, unknown>;
  exact(fields, ["color", "opacity"]);
  const { color, opacity } = fields;
  if (
    typeof color !== "string" ||
    !isHexColor(color) ||
    typeof opacity !== "number" ||
    !Number.isFinite(opacity) ||
    opacity < 0 ||
    opacity > 100
  )
    throw new Error("Provide a HEX color and opacity from 0 to 100");
  return { color: color.toLowerCase(), opacity };
}

function sessionUpdate<K extends keyof SessionAppearance>(
  id: string,
  field: K,
  value: SessionAppearance[K],
): PreparedChange {
  return {
    save: () => saveSessionAppearance(id, { ...loadSessionAppearance(id), [field]: value }),
    verify: () => sameValue(loadSessionAppearance(id)?.[field], value),
  };
}

function groupUpdate(id: string, update: (row: ProjectGroup) => ProjectGroup): PreparedChange {
  let expected: ProjectGroup | undefined;
  return {
    save: ({ updateGroup }) => {
      if (!updateGroup(id, (row) => (expected = update(row))))
        throw new Error("Could not save project group");
    },
    verify: () => {
      const saved = loadProjectGroups().find((row) => row.id === id);
      return !!saved && !!expected && sameValue(groupAppearance(saved), groupAppearance(expected));
    },
  };
}
