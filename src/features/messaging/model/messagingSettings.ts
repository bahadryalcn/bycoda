import type { MessagingProvider } from "./messagingTypes";

/**
 * Asks the app shell to open Settings > Integrations on the messaging accounts.
 * The shell owns the settings surface; features only request it, like the MCP settings event.
 */
export const OPEN_MESSAGING_SETTINGS_EVENT = "bycoda:open-messaging-settings";

/** `provider` names the service whose account card opens. */
export function openMessagingSettings(provider: MessagingProvider): void {
  window.dispatchEvent(new CustomEvent(OPEN_MESSAGING_SETTINGS_EVENT, { detail: provider }));
}
