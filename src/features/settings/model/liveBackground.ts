import {
  acceptAppearanceStorageChange,
  readAppearanceValue,
  writeAppearanceValue,
} from "./appearancePersistence";
import { useSyncExternalStore } from "react";
import { createWindowStore } from "../../../shared/lib/store";
import { clamp } from "../../../shared/lib/numbers";
import { t } from "../../../shared/i18n";
import { APPEARANCE_CHOICES, APPEARANCE_RANGES } from "./themeRanges";

export const LIVE_BACKGROUND_KEY = "bycoda.liveBackground.v1";
export const LIVE_BACKGROUND_INTENSITY_KEY = "bycoda.liveBackgroundIntensity.v1";
export const LIVE_BACKGROUND_CHANGE_EVENT = "bycoda:livebackgroundchange";

export type LiveBackground = (typeof APPEARANCE_CHOICES.liveScene)[number];

export const LIVE_BACKGROUNDS: readonly LiveBackground[] = APPEARANCE_CHOICES.liveScene;

/** New installations stay still until the owner chooses a scene. */
export const LIVE_BACKGROUND_DEFAULT: LiveBackground = "none";
// Keep the old stored ID reversible; reads resolve it into the new collection.
const LEGACY_LIVE_BACKGROUND_DEFAULT = "gradient-ascii";
const LEGACY_SCENES: Readonly<Record<string, LiveBackground>> = {
  "world-tree": "neural-tree",
  "gradient-ascii": "latent-face",
  orb: "latent-face",
  "micro-slats": "thought-weaver",
  "web-threads": "thought-weaver",
  scanner: "thought-weaver",
  lightfall: "thought-weaver",
  prism: "thought-weaver",
  "side-rays": "thought-weaver",
  "light-rays": "thought-weaver",
  "pixel-blast": "thought-weaver",
  hyperspeed: "thought-weaver",
  "letter-glitch": "thought-weaver",
};

export const LIVE_BACKGROUND_INTENSITY_MIN = APPEARANCE_RANGES.liveIntensity.min;
export const LIVE_BACKGROUND_INTENSITY_MAX = APPEARANCE_RANGES.liveIntensity.max;
export const LIVE_BACKGROUND_INTENSITY_DEFAULT = 0.35;

export function liveBackgroundLabel(value: LiveBackground): string {
  switch (value) {
    case "none":
      return t("None");
    case "threads":
      return "Threads";
    case "silk":
      return "Silk";
    case "dark-veil":
      return "Dark Veil";
    case "soft-aurora":
      return "Soft Aurora";
    case "floating-lines":
      return "Floating Lines";
    case "neural-tree":
      return t("Neural tree");
    case "latent-face":
      return t("Latent face");
    case "code-visage":
      return t("Code visage");
    case "serene-face":
      return t("Serene face");
    case "thought-weaver":
      return t("Thought weaver");
    case "ascii-mask":
      return t("ASCII mask");
    case "dot-grid":
      return t("Dot grid");
    case "code-rain":
      return t("Code rain");
    case "trace":
      return "Trace";
    case "contour":
      return "Contour";
    case "flux":
      return "Flux";
    case "orbit":
      return "Orbit";
    case "hive":
      return "Hive";
    case "helix":
      return "Helix";
    case "starmap":
      return "Starmap";
    case "spectrum":
      return "Spectrum";
    case "ripples":
      return "Ripples";
    case "bloom":
      return "Bloom";
    case "cubes":
      return "Cubes";
    case "meteor":
      return "Meteor";
    case "tide":
      return "Tide";
    case "eclipse":
      return "Eclipse";
  }
}

export function liveBackgroundDescription(value: LiveBackground): string {
  switch (value) {
    case "none":
      return t("No animated layer behind chat panes.");
    case "threads":
      return t("Fine flowing lines that gently wake while the AI replies.");
    case "silk":
      return t("Soft satin folds that flow quietly behind the conversation.");
    case "dark-veil":
      return t("A quiet veil of light that responds to AI activity.");
    case "soft-aurora":
      return t("Soft aurora light that flows with the conversation.");
    case "floating-lines":
      return t("Fine floating ribbons that follow the AI’s activity.");
    case "neural-tree":
      return t("A quiet neural tree. Light follows its branches while the AI replies.");
    case "latent-face":
      return t("A silhouette of falling code that appears only while the AI replies.");
    case "code-visage":
      return t("A dark figure in front of falling code that appears only while the AI replies.");
    case "serene-face":
      return t("A calm, softly lit face that surfaces from the dark while the AI replies.");
    case "thought-weaver":
      return t("A small digital loom weaves delicate threads while the AI replies.");
    case "ascii-mask":
      return t("A faint mask surfaces from an ASCII gradient while the AI replies.");
    case "dot-grid":
      return t("A grid of dots that ripples outward while the AI replies.");
    case "code-rain":
      return t("Flickering characters drift down behind the conversation.");
    case "trace":
      return t("Light travels along circuit traces.");
    case "contour":
      return t("Contour lines slowly expand and contract.");
    case "flux":
      return t("Tiny needles turn with the current.");
    case "orbit":
      return t("Lights glide along elliptical orbits.");
    case "hive":
      return t("Clusters of hexagons light up as the AI replies.");
    case "helix":
      return t("A double helix of dots turns slowly.");
    case "starmap":
      return t("Stars drift along fine connecting lines.");
    case "spectrum":
      return t("Bars rise and fall with each reply.");
    case "ripples":
      return t("Expanding rings fade like ripples on water.");
    case "bloom":
      return t("Overlapping petals slowly unfold.");
    case "cubes":
      return t("Isometric cubes rise in waves.");
    case "meteor":
      return t("Shooting stars leave fading trails.");
    case "tide":
      return t("Layers of waves roll across the corners.");
    case "eclipse":
      return t("Light moves around the rim of a dark moon.");
  }
}

function isLiveBackground(value: unknown): value is LiveBackground {
  return typeof value === "string" && (LIVE_BACKGROUNDS as readonly string[]).includes(value);
}

/** Set by the first run of this check; a fresh install's later runs must not treat its own
 * onboarding or projects as proof of an older install. */
const LEGACY_DEFAULT_CHECKED_KEY = "bycoda.liveBackground.legacyDefaultChecked.v1";

/** Installs from before the still default keep the scene they have been seeing:
 * an earlier onboarding or project history marks one, and the old default is saved once. */
export function keepLegacyDefault() {
  try {
    if (localStorage.getItem(LEGACY_DEFAULT_CHECKED_KEY) !== null) return;
    localStorage.setItem(LEGACY_DEFAULT_CHECKED_KEY, "1");
    if (localStorage.getItem(LIVE_BACKGROUND_KEY) !== null) return;
    const earlier =
      localStorage.getItem("bycoda.onboarding.v1") !== null ||
      localStorage.getItem("bycoda.recentProjects") !== null;
    if (earlier) localStorage.setItem(LIVE_BACKGROUND_KEY, LEGACY_LIVE_BACKGROUND_DEFAULT);
  } catch {
    // Storage unavailable: the still default applies for this run.
  }
}
keepLegacyDefault();

export function loadLiveBackground(): LiveBackground {
  try {
    const raw = readAppearanceValue(LIVE_BACKGROUND_KEY);
    return isLiveBackground(raw)
      ? raw
      : raw !== null && Object.prototype.hasOwnProperty.call(LEGACY_SCENES, raw)
        ? LEGACY_SCENES[raw]
        : LIVE_BACKGROUND_DEFAULT;
  } catch {
    return LIVE_BACKGROUND_DEFAULT;
  }
}

export function loadLiveBackgroundIntensity(): number {
  try {
    const raw = readAppearanceValue(LIVE_BACKGROUND_INTENSITY_KEY);
    const parsed = raw == null ? NaN : Number(raw);
    return Number.isFinite(parsed)
      ? clamp(parsed, LIVE_BACKGROUND_INTENSITY_MIN, LIVE_BACKGROUND_INTENSITY_MAX)
      : LIVE_BACKGROUND_INTENSITY_DEFAULT;
  } catch {
    return LIVE_BACKGROUND_INTENSITY_DEFAULT;
  }
}

function write(key: string, value: string) {
  return writeAppearanceValue(key, value, "live-background", () => {
    if (typeof window !== "undefined")
      window.dispatchEvent(new Event(LIVE_BACKGROUND_CHANGE_EVENT));
  });
}

export function saveLiveBackground(value: LiveBackground) {
  write(LIVE_BACKGROUND_KEY, isLiveBackground(value) ? value : LIVE_BACKGROUND_DEFAULT);
}

export function saveLiveBackgroundIntensity(value: number) {
  write(
    LIVE_BACKGROUND_INTENSITY_KEY,
    String(clamp(value, LIVE_BACKGROUND_INTENSITY_MIN, LIVE_BACKGROUND_INTENSITY_MAX)),
  );
}

/** Other windows follow through storage events. */
export const subscribeLiveBackground = createWindowStore({
  event: LIVE_BACKGROUND_CHANGE_EVENT,
  storageKeys: [LIVE_BACKGROUND_KEY, LIVE_BACKGROUND_INTENSITY_KEY],
  onStorage: (event) => acceptAppearanceStorageChange(event.key),
  guardWindow: true,
}).subscribe;

export function useLiveBackground(): LiveBackground {
  return useSyncExternalStore(
    subscribeLiveBackground,
    loadLiveBackground,
    () => LIVE_BACKGROUND_DEFAULT,
  );
}

export function useLiveBackgroundIntensity(): number {
  return useSyncExternalStore(
    subscribeLiveBackground,
    loadLiveBackgroundIntensity,
    () => LIVE_BACKGROUND_INTENSITY_DEFAULT,
  );
}
