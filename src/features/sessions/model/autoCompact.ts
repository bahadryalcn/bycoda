import type { AgentModel, ModelSetting } from "./models";

/** 200K through 1M in 50K steps; smaller windows compact too often to be useful. */
export const AUTO_COMPACT_WINDOWS = Array.from({ length: 17 }, (_, index) => (index + 4) * 50_000);

/** A threshold does not buy a larger provider window. Preserve the preference for other sessions. */
export function sessionCompactSettings(session: {
  harness: string;
  context?: { window?: number };
  modelSettings: Record<string, string>;
}) {
  const { modelSettings, context } = session;
  const limit = context?.window;
  if (session.harness !== "codex" || !limit || !(Number(modelSettings.autoCompactWindow) > limit))
    return modelSettings;
  const ceiling = AUTO_COMPACT_WINDOWS.filter((tokens) => tokens <= limit).pop();
  return { ...modelSettings, autoCompactWindow: ceiling ? String(ceiling) : "default" };
}

export function withCodexWindow(model: AgentModel, contextWindow?: number): AgentModel {
  if (model.harness !== "codex" || !contextWindow || contextWindow === model.contextWindow)
    return model;
  return withAutoCompactSettings({
    ...model,
    contextWindow,
    settings: model.settings?.filter((setting) => setting.id !== "autoCompactWindow"),
  });
}

/**
 * The window the provider compacts at when the session leaves it at Default: the model's
 * context window, following the Claude Context choice when the model has one.
 */
export function defaultAutoCompactWindow(
  model: AgentModel,
  values: Record<string, string>,
): number | undefined {
  const context =
    values.context ?? model.settings?.find((setting) => setting.id === "context")?.value;
  if (context === "1m") return 1_000_000;
  if (context === "200k") return 200_000;
  return model.contextWindow;
}

/** Catalog owners call this only after verifying isolated native support. */
export function withAutoCompactToggle(model: AgentModel): AgentModel {
  if (model.settings?.some((setting) => setting.id === "autoCompact")) return model;
  return {
    ...model,
    settings: [
      ...(model.settings ?? []),
      {
        id: "autoCompact",
        label: "Auto-compact",
        kind: "select",
        value: "default",
        description:
          "Automatically compact when context fills up. On follows your provider settings. Manual compaction remains available.",
        options: [
          { value: "default", label: "Default" },
          { value: "on", label: "On" },
          { value: "off", label: "Off" },
        ],
      },
    ],
  };
}

/**
 * Providers whose adapter applies a window to one session only: Codex as a per-thread config
 * override, Antigravity as the launch environment of its own `agy acp` child.
 */
const NATIVE_WINDOW_HARNESSES: readonly string[] = ["codex", "antigravity"];

/**
 * Providers without a window of their own per session but with a compact command: the Host runs
 * that command before the next message once the conversation reaches the chosen window.
 */
const HOST_WINDOW_HARNESSES: readonly string[] = ["grok", "opencode", "pi", "omp"];

/** The window the Host itself must apply; undefined while the provider decides. */
export function hostCompactWindow(session: {
  harness: string;
  modelSettings?: Record<string, string>;
}): number | undefined {
  const { harness, modelSettings } = session;
  if (!HOST_WINDOW_HARNESSES.includes(harness) || modelSettings?.autoCompact === "off")
    return undefined;
  const window = Number(modelSettings?.autoCompactWindow);
  return window > 0 ? window : undefined;
}

/** Offer the window where the provider applies it to one session or the Host can. */
export function withAutoCompactSettings(model: AgentModel): AgentModel {
  if (![...NATIVE_WINDOW_HARNESSES, ...HOST_WINDOW_HARNESSES].includes(model.harness)) return model;
  const windows = AUTO_COMPACT_WINDOWS.filter(
    (tokens) => !model.contextWindow || tokens <= model.contextWindow,
  );
  // A model smaller than the 200K floor keeps its provider default with nothing to adjust.
  if (!windows.length) return model;
  const setting: ModelSetting = {
    id: "autoCompactWindow",
    label: "Auto-compact window",
    kind: "select",
    value: "default",
    description:
      "Automatically compact at this token count. Default follows your provider settings. The model's context window remains the limit.",
    options: [
      { value: "default", label: "Default" },
      ...windows.map((tokens) => ({
        value: String(tokens),
        label: tokens === 1_000_000 ? "1M" : `${tokens / 1000}K`,
      })),
    ],
  };
  if (model.settings?.some((extra) => extra.id === setting.id)) return model;
  return { ...model, settings: [...(model.settings ?? []), setting] };
}

/** Definition of a saved compaction setting while the catalog cannot describe the model. */
export function knownCompactSetting(id: string): ModelSetting | undefined {
  const base: AgentModel = { id: "", name: "", harness: "codex" };
  return [withAutoCompactToggle(base), withAutoCompactSettings(base)]
    .flatMap((model) => model.settings ?? [])
    .find((setting) => setting.id === id);
}
