import { useSyncExternalStore } from "react";

/** Optional Source Control sections the owner can hide from the panel's context menu. */
export type GitPanelSection = "stashes" | "pullRequest" | "graph";
export type GitPanelSections = Readonly<Record<GitPanelSection, boolean>>;

const ALL_SHOWN: GitPanelSections = { stashes: true, pullRequest: true, graph: true };
/** The pull request and the graph are read at a glance; stashes only when needed. */
const DEFAULT_OPEN: GitPanelSections = { stashes: false, pullRequest: true, graph: true };

/** Missing, malformed or unknown values keep a section's default. */
export function parseGitPanelSections(
  raw: string | null,
  defaults: GitPanelSections = ALL_SHOWN,
): GitPanelSections {
  let value: unknown = null;
  try {
    value = raw ? JSON.parse(raw) : null;
  } catch {
    value = null;
  }
  const saved = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const read = (section: GitPanelSection) => {
    const choice = saved[section];
    return typeof choice === "boolean" ? choice : defaults[section];
  };
  return { stashes: read("stashes"), pullRequest: read("pullRequest"), graph: read("graph") };
}

/** One saved yes/no per section, shared by every open Source Control panel. */
function sectionChoices(key: string, defaults: GitPanelSections) {
  const listeners = new Set<() => void>();
  let cached: GitPanelSections | null = null;
  const load = (): GitPanelSections => {
    if (cached) return cached;
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(key);
    } catch {
      /* storage unavailable: defaults apply */
    }
    cached = parseGitPanelSections(raw, defaults);
    return cached;
  };
  const save = (section: GitPanelSection, value: boolean) => {
    cached = { ...load(), [section]: value };
    try {
      localStorage.setItem(key, JSON.stringify(cached));
    } catch {
      /* storage unavailable: the choice lasts for this window only */
    }
    for (const listener of listeners) listener();
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  return { load, save, subscribe };
}

const shown = sectionChoices("bycoda.gitPanelSections", ALL_SHOWN);
const open = sectionChoices("bycoda.gitPanelSectionsOpen", DEFAULT_OPEN);

export const saveGitPanelSection = shown.save;
export const saveGitPanelSectionOpen = open.save;

/** Which sections the panel lists at all. */
export function useGitPanelSections(): GitPanelSections {
  return useSyncExternalStore(shown.subscribe, shown.load, shown.load);
}

/** Which listed sections are expanded. */
export function useGitPanelSectionsOpen(): GitPanelSections {
  return useSyncExternalStore(open.subscribe, open.load, open.load);
}
