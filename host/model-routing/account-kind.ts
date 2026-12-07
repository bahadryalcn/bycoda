import type { ModelRoutingScope } from "../../src/shared/model/host-contracts/model-routing";
import type { ProviderAccountStyles } from "../providers/provider-account-styles";
import { isProfileProvider, type HostProviderAccountCatalog } from "../providers/provider-accounts";

/**
 * The Personal/Work scope of an account; undefined when the account is explicitly Shared
 * (usable in both Personal and Work projects) or unknown. Legacy accounts default to Personal.
 */
export function providerAccountKind(
  accounts: HostProviderAccountCatalog,
  harness: string,
  providerAccountId: string | undefined,
  styles?: ProviderAccountStyles,
): ModelRoutingScope | undefined {
  if (isProfileProvider(harness)) {
    const account = accounts[harness]?.find((item) => item.id === (providerAccountId ?? "default"));
    if (!account) return undefined;
    const kind = account.kind ?? "personal";
    return kind === "shared" ? undefined : kind;
  }
  if (harness === "opencode" || harness === "antigravity") {
    const kind = styles?.[harness]?.default?.kind ?? "personal";
    return kind === "shared" ? undefined : kind;
  }
  return undefined;
}
