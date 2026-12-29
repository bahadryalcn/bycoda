import { useRef, useState } from "react";
import { t } from "../../../../shared/i18n";
import { DropdownMenu, type DropdownMenuItem } from "../../../../shared/ui/DropdownMenu";
import { FilterTrigger } from "../../../../shared/ui/FilterTrigger";
import { TabStrip } from "../../../../shared/ui/Tabs";
import { Select } from "../../../../shared/ui/Select";
import { SearchInput } from "../../../../shared/ui/SearchInput";
import {
  INBOX_STATUSES,
  type InboxFilterState,
  type InboxStatus,
  type InboxKindTab,
} from "./inboxTypes";
import { statusText } from "./inboxModel";
import "./inbox.css";

export type InboxAccountOption = { value: string; label: string };

const STATUS_PREFIX = "status:";
const ACCOUNT_PREFIX = "account:";

/**
 * One toolbar row: search, a filter popover (status and account) and trailing controls.
 * Changing any filter resets the list to its first page.
 */
export function InboxFilters({
  value,
  accounts,
  onChange,
  kind,
  setKind,
  grouped,
  setGrouped,
}: {
  value: InboxFilterState;
  accounts: InboxAccountOption[];
  onChange(next: InboxFilterState): void;
  kind: InboxKindTab;
  setKind: (kind: InboxKindTab) => void;
  grouped: boolean;
  setGrouped: (value: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const mentions = kind === "mention";
  const canGroup = !mentions && kind !== "message";
  const activeCount =
    Number(canGroup && grouped) +
    (!mentions && value.status !== "all" ? 1 : 0) +
    (value.accountId !== "" ? 1 : 0);

  const items: DropdownMenuItem[] = [
    {
      kind: "group",
      id: "status",
      label: t("Status"),
      items: [
        { value: "all", label: t("All") },
        ...INBOX_STATUSES.map((status: InboxStatus) => ({
          value: status,
          label: statusText(status),
        })),
      ].map((option) => ({
        kind: "item" as const,
        id: `${STATUS_PREFIX}${option.value}`,
        label: option.label,
        checked: value.status === option.value,
        selectionRole: "radio" as const,
      })),
    },
    { kind: "sep" },
    {
      kind: "group",
      id: "account",
      label: t("Account"),
      items: [{ value: "", label: t("All accounts") }, ...accounts].map((option) => ({
        kind: "item" as const,
        id: `${ACCOUNT_PREFIX}${option.value}`,
        label: option.label,
        checked: value.accountId === option.value,
        selectionRole: "radio" as const,
      })),
    },
  ];

  if (mentions) items.splice(0, 2);
  if (canGroup)
    items.push(
      { kind: "sep" },
      {
        kind: "item",
        id: "group",
        label: t("By post"),
        selectionRole: "checkbox",
        checked: grouped,
      },
    );
  const pick = (id: string) => {
    setOpen(false);
    if (id === "group") setGrouped(!grouped);
    else if (id.startsWith(STATUS_PREFIX))
      onChange({ ...value, status: id.slice(STATUS_PREFIX.length) as InboxFilterState["status"] });
    else if (id.startsWith(ACCOUNT_PREFIX))
      onChange({ ...value, accountId: id.slice(ACCOUNT_PREFIX.length) });
  };

  const types = [
    { value: "all", label: t("All") },
    { value: "comment", label: t("Comments") },
    { value: "message", label: t("Messages") },
    { value: "mention", label: t("Mentions") },
  ] as const;
  return (
    <>
      <div className="inbox-type-tabs">
        <TabStrip
          label={t("Conversation type")}
          value={kind}
          onValueChange={setKind}
          items={[...types]}
        />
      </div>
      <div className="inbox-type-picker">
        <Select
          hideLabel
          label={t("Conversation type")}
          value={kind}
          onValueChange={(next) => setKind(next as InboxKindTab)}
          options={[...types]}
        />
      </div>
      <SearchInput
        containerClassName="inbox-search"
        aria-label={mentions ? t("Search mentions") : t("Search conversations")}
        appearance="field"
        type="search"
        value={value.query}
        placeholder={mentions ? t("Search mentions") : t("Name, message or tag")}
        onChange={(event) => onChange({ ...value, query: event.target.value })}
      />
      <FilterTrigger
        ref={trigger}
        label={t("Filter conversations")}
        activeCount={activeCount}
        onReset={() => {
          if (canGroup) setGrouped(false);
          onChange({ ...value, status: mentions ? value.status : "all", accountId: "" });
        }}
        resetLabel={t("Clear filters")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      />
      {open ? (
        <DropdownMenu
          anchor={trigger}
          label={t("Filter conversations")}
          returnFocusRef={trigger}
          align="start"
          onClose={() => setOpen(false)}
          items={items}
          onPick={pick}
        />
      ) : null}
    </>
  );
}
