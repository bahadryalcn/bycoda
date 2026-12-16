import { isMessagingExperimentalEnabled } from "../../settings/public/experimentalFeatures";
import { isKnownMessagingProvider } from "./messageThreads";
import type { MessagingProvider } from "./messagingTypes";

import { messagingServices } from "../../../shared/model/managedIntegrations";
export const ALL_MESSAGING_PROVIDERS: readonly MessagingProvider[] = messagingServices;

/** Messaging providers currently turned on in Settings → Experimentals. */
export const enabledMessagingProviders = (): MessagingProvider[] =>
  ALL_MESSAGING_PROVIDERS.filter((provider) => isMessagingExperimentalEnabled(provider));

export const isMessagingProviderEnabled = (provider: string): boolean =>
  isKnownMessagingProvider(provider) && isMessagingExperimentalEnabled(provider);

/** A known messaging provider that is not enabled right now; other ids are not messaging. */
export const isPausedMessagingProvider = (id: string): boolean =>
  isKnownMessagingProvider(id) && !isMessagingProviderEnabled(id);
