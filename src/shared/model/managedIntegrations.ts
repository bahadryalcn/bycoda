/** Stable MCP names for connections whose credentials stay in the desktop. */
export const messagingServices = ["email", "slack", "discord", "teams"] as const;
export const managedPrefix = "bycoda:";
export function integrationServer(provider: string) {
  return managedPrefix + provider;
}
