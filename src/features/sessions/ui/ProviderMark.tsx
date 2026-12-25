import { HarnessIcon } from "../../../shared/ui/identity/HarnessIcon";
import type { HarnessId } from "../model/session";
import { ModelAccountNumber, type ModelAccountIdentity } from "./ModelAccountIdentity";

/**
 * A provider's logo with the number of the account it runs on, when the provider has several. The
 * number stands beside a `row` logo, which it would cover, and on the lower corner of a `header` one.
 * Decorative: the enclosing control or a tooltip names the provider and account.
 */
export function ProviderMark({
  harness,
  account,
  size = "row",
}: {
  harness: HarnessId;
  account?: ModelAccountIdentity;
  size?: "row" | "header";
}) {
  return (
    <span
      className="relative inline-flex shrink-0 items-center gap-1"
      data-provider-mark={size}
      aria-hidden="true"
    >
      <HarnessIcon harness={harness} size={size} />
      <ModelAccountNumber
        compact
        account={account}
        className={size === "header" ? "absolute -end-1.5 -bottom-1" : undefined}
      />
    </span>
  );
}
