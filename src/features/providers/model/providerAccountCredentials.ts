import { hostCommand } from "../../../platform/tauri/hostCommand";
import type { ProviderAccountProvider } from "./providerAccounts";

/** Remove a named profile's credentials on the Host before its UI metadata. */
export async function removeProviderAccountCredentials(
  provider: ProviderAccountProvider,
  accountId: string,
): Promise<void> {
  await hostCommand("account.credentials.remove", { provider, accountId });
}

/** Clear a re-login without deleting the existing profile's settings or history. */
export async function signOutProviderAccountCredentials(
  provider: ProviderAccountProvider,
  accountId: string,
): Promise<void> {
  await hostCommand("account.credentials.remove", {
    provider,
    accountId,
    credentialsOnly: true,
  });
}
