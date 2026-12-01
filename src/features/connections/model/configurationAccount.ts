/** The provider and account of a conversation's configuration; `null` is the default account. */
export type AccountConfiguration = { harness: string; providerAccountId?: string | null };

/**
 * The account a configuration runs on. With none chosen, a conversation that stays on its saved
 * provider keeps that account. Anything else is created without an account, so the Host uses
 * `default`, whichever account is marked as the provider's default for new choices.
 */
export function configurationAccountId(
  current: AccountConfiguration,
  saved: AccountConfiguration | undefined,
): string {
  if (current.providerAccountId !== undefined) return current.providerAccountId ?? "default";
  return (current.harness === saved?.harness && saved.providerAccountId) || "default";
}
