import type { RefObject } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { DropdownMenu, type DropdownMenuItem } from "../../../shared/ui/DropdownMenu";
import { Settings } from "../../../shared/ui/icons";
import {
  messagingProviderLabel,
  toggleListValue,
  type MessageFilters,
} from "../model/messageThreads";
import type { MessagingAccount, MessagingProvider } from "../model/messagingTypes";
import { MessagingProviderMark } from "./MessagingProviderMark";

const MANAGE_ID = "manage";

/** Account filter of one service; checkbox rows keep the menu open while toggling. */
export function MessagesFilterMenu({
  anchor,
  accounts,
  provider,
  filters,
  onChange,
  onManageAccounts,
  onClose,
}: {
  anchor: RefObject<HTMLElement | null>;
  accounts: readonly MessagingAccount[];
  provider?: MessagingProvider;
  filters: MessageFilters;
  onChange: (filters: MessageFilters) => void;
  onManageAccounts: () => void;
  onClose: () => void;
}) {
  useLocale();
  const isSlack = provider === "slack";
  const items: DropdownMenuItem[] = [];
  if (accounts.length > 1)
    items.push({
      kind: "group",
      id: "accounts",
      label: isSlack ? t("Workspaces") : t("Accounts"),
      items: accounts.map((account) => ({
        kind: "item",
        id: `account:${account.id}`,
        label: account.label || account.identity || messagingProviderLabel(account.provider),
        description:
          account.label && account.identity !== account.label ? account.identity : undefined,
        icon: (
          <MessagingProviderMark provider={account.provider} className="block icon-sm shrink-0" />
        ),
        checked: !filters.hiddenAccountIds.includes(account.id),
        selectionRole: "checkbox",
      })),
    });
  if (items.length > 0) items.push({ kind: "sep" });
  items.push({
    kind: "item",
    id: MANAGE_ID,
    label: isSlack ? t("Manage Slack workspaces") : t("Manage messaging accounts"),
    icon: <Settings className="icon-sm" strokeWidth={1.5} />,
  });

  return (
    <DropdownMenu
      anchor={anchor}
      returnFocusRef={anchor}
      label={t("Filter messages")}
      size="md"
      items={items}
      onClose={onClose}
      onPick={(id) => {
        // Plain rows close the menu before onPick; checkbox rows stay open.
        if (id === MANAGE_ID) onManageAccounts();
        else if (id.startsWith("account:")) {
          const accountId = id.slice("account:".length);
          onChange({
            ...filters,
            hiddenAccountIds: toggleListValue(filters.hiddenAccountIds, accountId),
          });
        }
      }}
    />
  );
}
