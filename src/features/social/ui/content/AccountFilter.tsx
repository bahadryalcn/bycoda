import { t } from "../../../../shared/i18n";
import { Select } from "../../../../shared/ui/Select";
import type { SocialAccount } from "../../model/social";
import { PlatformMark } from "../common/PlatformIcon";

/** One account or all of them. The calendar and the list share the choice. */
export function AccountFilter({
  accounts,
  value,
  onChange,
}: {
  accounts: SocialAccount[];
  value: string;
  onChange: (accountId: string) => void;
}) {
  return (
    <div className="content-list-filter">
      <Select
        fieldVariant="compact"
        label={t("Account")}
        hideLabel
        value={value}
        options={[
          { value: "", label: t("All accounts") },
          ...accounts.map((account) => ({
            value: account.id,
            label: account.name,
            icon: <PlatformMark platform={account.platform} size="xs" />,
          })),
        ]}
        onValueChange={onChange}
      />
    </div>
  );
}
