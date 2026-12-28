import type { CSSProperties } from "react";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { providerAccountColorValue, type ProviderAccount } from "../model/providerAccounts";
import type { HarnessId } from "../../sessions";

/** Small dot in the account's colour, so accounts read apart at a glance. */
export function AccountColorDot({
  account,
  className = "size-2",
}: {
  /** `color` is a palette id, or the palette's CSS value from a Host catalog. */
  account: Pick<ProviderAccount, "id"> & { provider: HarnessId; color?: string };
  className?: string;
}) {
  return (
    <span
      {...surfaceAttributes({ radius: "pill", variant: "user-color" }, `shrink-0 ${className}`)}
      style={{ "--surface-user-color": providerAccountColorValue(account) } as CSSProperties}
      data-account-color={account.color ?? "auto"}
      aria-hidden
    />
  );
}
