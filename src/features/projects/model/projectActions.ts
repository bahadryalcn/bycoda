import { errorText } from "../../../shared/lib/errors";
import { pathKey } from "../../../shared/lib/paths";
import { canonicalShortcut } from "../../quick-composer/model/quickComposerShortcut";
import { validateKeybindingShortcut } from "../../settings/public/settings";

export const ACTION_ICONS = ["play", "terminal", "code", "globe", "wrench"] as const;
export type ProjectAction = {
  id: string;
  name: string;
  icon: (typeof ACTION_ICONS)[number];
  command: string;
  url: string;
  shortcut?: string;
  openUrlOnRun?: boolean;
  devServer?: boolean;
};
const KEY = "bycoda.projectActions.v1";
export const PROJECT_ACTIONS_CHANGED = "bycoda:project-actions-changed";

export function validActionUrl(value: string): boolean {
  if (!value.trim()) return true;
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/** The explicit port of an action's web address, used to identify its dev server. */
export function actionExpectedPort(url: string): number | undefined {
  try {
    const parsed = new URL(url.trim());
    if (["http:", "https:"].includes(parsed.protocol) && parsed.port) return Number(parsed.port);
  } catch {
    /* A URL is optional for managed commands. */
  }
  return undefined;
}

export type ProjectActionShortcutProblem =
  | { kind: "duplicate"; action: ProjectAction }
  | { kind: "invalid"; message: string };

export function projectActionShortcutProblem(
  shortcut: string,
  actions: ProjectAction[],
  id: string,
): ProjectActionShortcutProblem | null {
  if (!shortcut) return null;
  try {
    validateKeybindingShortcut(`project-action:${id}`, shortcut);
  } catch (error) {
    return { kind: "invalid", message: errorText(error) };
  }
  const other = actions.find(
    (action) =>
      action.id !== id && canonicalShortcut(action.shortcut ?? "") === canonicalShortcut(shortcut),
  );
  return other ? { kind: "duplicate", action: other } : null;
}

export function projectActionShortcutError(
  shortcut: string,
  actions: ProjectAction[],
  id: string,
): string {
  const problem = projectActionShortcutProblem(shortcut, actions, id);
  if (!problem) return "";
  return problem.kind === "duplicate"
    ? `Already used by “${problem.action.name}” in this project.`
    : problem.message;
}

function readStore(): Record<string, ProjectAction[]> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const out: Record<string, ProjectAction[]> = {};
    for (const [rawKey, actions] of Object.entries(value)) {
      if (!Array.isArray(actions)) continue;
      const key = pathKey(rawKey);
      if (!(key in out) || rawKey === key) out[key] = actions as ProjectAction[];
    }
    return out;
  } catch {
    return {};
  }
}

export function loadProjectActions(cwd: string): ProjectAction[] {
  const values = readStore()[pathKey(cwd)];
  return Array.isArray(values)
    ? values.filter(
        (action) =>
          action &&
          typeof action.id === "string" &&
          typeof action.name === "string" &&
          ACTION_ICONS.includes(action.icon) &&
          typeof action.command === "string" &&
          typeof action.url === "string" &&
          validActionUrl(action.url) &&
          (action.shortcut === undefined ||
            (typeof action.shortcut === "string" &&
              (!action.shortcut || canonicalShortcut(action.shortcut) !== null))) &&
          (action.openUrlOnRun === undefined || typeof action.openUrlOnRun === "boolean") &&
          (action.devServer === undefined || typeof action.devServer === "boolean"),
      )
    : [];
}

export function saveProjectActions(cwd: string, actions: ProjectAction[]): void {
  const store = readStore();
  store[pathKey(cwd)] = actions;
  localStorage.setItem(KEY, JSON.stringify(store));
  window.dispatchEvent(new Event(PROJECT_ACTIONS_CHANGED));
}
