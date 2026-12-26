import { t } from "../../../shared/i18n";
import { SubTabs } from "../../../shared/ui/SubTabs";
import type { InboxTriage, inboxTriage } from "../model/inboxTriage";

export function InboxTriageTabs({
  groups,
  unreadReady,
  value,
  onChange,
}: {
  unreadReady: boolean;
  groups: ReturnType<typeof inboxTriage>;
  value: InboxTriage;
  onChange: (value: InboxTriage) => void;
}) {
  return (
    <SubTabs<InboxTriage>
      label={t("Quick filters")}
      value={value}
      onValueChange={onChange}
      scroll="auto"
      className="mx-2"
      items={[
        { value: "all", label: t("All") },
        {
          value: "unread",
          label: t("Unread"),
          count: unreadReady ? groups.unread.length || undefined : undefined,
        },
        { value: "assigned", label: t("Assigned"), count: groups.assigned.length || undefined },
        { value: "open", label: t("Open"), count: groups.open.length || undefined },
      ]}
    />
  );
}
