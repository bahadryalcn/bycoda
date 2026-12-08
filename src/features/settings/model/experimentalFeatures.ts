import { useSyncExternalStore } from "react";
import { storedFlag } from "../../../shared/lib/storedSetting";

/**
 * Opt-in experimental features and integrations. Every feature starts disabled (`false`) and
 * hides its UI and provider reads until turned on in Settings → Experimentals. Turning a feature
 * off never deletes stored credentials, drafts or saved data.
 */
export const EXPERIMENTAL_FEATURE_IDS = [
  "social",
  "inbox-gitlab",
  "inbox-azuredevops",
  "inbox-linear",
  "messaging-email",
  "messaging-slack",
  "messaging-discord",
  "messaging-teams",
] as const;

export type ExperimentalFeatureId = (typeof EXPERIMENTAL_FEATURE_IDS)[number];

export type ExperimentalFeatureGroup = "features" | "inbox" | "messages";

export type ExperimentalFeatureRecord = Record<ExperimentalFeatureId, boolean>;

export const EXPERIMENTAL_FEATURE_DEFAULT = false;

export const EXPERIMENTAL_INBOX_PROVIDERS = {
  gitlab: "inbox-gitlab",
  azuredevops: "inbox-azuredevops",
  linear: "inbox-linear",
} as const satisfies Record<string, ExperimentalFeatureId>;

export const EXPERIMENTAL_MESSAGING_PROVIDERS = {
  email: "messaging-email",
  slack: "messaging-slack",
  discord: "messaging-discord",
  teams: "messaging-teams",
} as const satisfies Record<string, ExperimentalFeatureId>;

function experimentalSetting(id: ExperimentalFeatureId) {
  const setting = storedFlag(
    `bycoda.experimental.${id}.v1`,
    EXPERIMENTAL_FEATURE_DEFAULT,
    `bycoda:experimental-${id}-change`,
    true,
  );
  return {
    ...setting,
    load: (): boolean => setting.load() ?? EXPERIMENTAL_FEATURE_DEFAULT,
  };
}

export const experimentalFeatureSettings: Record<
  ExperimentalFeatureId,
  ReturnType<typeof experimentalSetting>
> = {
  social: experimentalSetting("social"),
  "inbox-gitlab": experimentalSetting("inbox-gitlab"),
  "inbox-azuredevops": experimentalSetting("inbox-azuredevops"),
  "inbox-linear": experimentalSetting("inbox-linear"),
  "messaging-email": experimentalSetting("messaging-email"),
  "messaging-slack": experimentalSetting("messaging-slack"),
  "messaging-discord": experimentalSetting("messaging-discord"),
  "messaging-teams": experimentalSetting("messaging-teams"),
};

export function isExperimentalFeatureEnabled(id: ExperimentalFeatureId): boolean {
  return experimentalFeatureSettings[id].load();
}

export function saveExperimentalFeature(id: ExperimentalFeatureId, enabled: boolean): boolean {
  return experimentalFeatureSettings[id].save(enabled);
}

export function subscribeExperimentalFeature(
  id: ExperimentalFeatureId,
  onChange: () => void,
): () => void {
  return experimentalFeatureSettings[id].subscribe(onChange);
}

export function subscribeExperimentalFeatures(onChange: () => void): () => void {
  const stops = EXPERIMENTAL_FEATURE_IDS.map((id) =>
    experimentalFeatureSettings[id].subscribe(onChange),
  );
  return () => {
    for (const stop of stops) stop();
  };
}

export function useExperimentalFeature(id: ExperimentalFeatureId): boolean {
  const setting = experimentalFeatureSettings[id];
  return useSyncExternalStore(setting.subscribe, setting.load, () => EXPERIMENTAL_FEATURE_DEFAULT);
}

export function useExperimentalFeatures(): ExperimentalFeatureRecord {
  return {
    social: useExperimentalFeature("social"),
    "inbox-gitlab": useExperimentalFeature("inbox-gitlab"),
    "inbox-azuredevops": useExperimentalFeature("inbox-azuredevops"),
    "inbox-linear": useExperimentalFeature("inbox-linear"),
    "messaging-email": useExperimentalFeature("messaging-email"),
    "messaging-slack": useExperimentalFeature("messaging-slack"),
    "messaging-discord": useExperimentalFeature("messaging-discord"),
    "messaging-teams": useExperimentalFeature("messaging-teams"),
  };
}

/** Stable Inbox providers (GitHub, Jira) are always enabled; experimental ones require opt-in. */
export function isInboxProviderEnabled(provider: string): boolean {
  const feature =
    EXPERIMENTAL_INBOX_PROVIDERS[provider as keyof typeof EXPERIMENTAL_INBOX_PROVIDERS];
  return feature ? isExperimentalFeatureEnabled(feature) : true;
}

/** Returns the experimental feature id gating an Inbox provider, or `null` for stable providers. */
export function experimentalFeatureForInboxProvider(
  provider: string,
): ExperimentalFeatureId | null {
  return (
    EXPERIMENTAL_INBOX_PROVIDERS[provider as keyof typeof EXPERIMENTAL_INBOX_PROVIDERS] ?? null
  );
}

/** Returns the experimental feature id gating a Messaging provider, or `null` if unknown. */
export function experimentalFeatureForMessagingProvider(
  provider: string,
): ExperimentalFeatureId | null {
  return (
    EXPERIMENTAL_MESSAGING_PROVIDERS[provider as keyof typeof EXPERIMENTAL_MESSAGING_PROVIDERS] ??
    null
  );
}

export function isMessagingExperimentalEnabled(provider: string): boolean {
  const feature = experimentalFeatureForMessagingProvider(provider);
  return feature ? isExperimentalFeatureEnabled(feature) : false;
}

export function isSocialExperimentalEnabled(): boolean {
  return isExperimentalFeatureEnabled("social");
}

export function experimentalSettingId(id: ExperimentalFeatureId): string {
  return `experimental-${id}`;
}
