import { t, useT } from "../../../shared/i18n";
import type { DropdownMenuAction, DropdownMenuItem } from "../../../shared/ui/DropdownMenu";
import {
  DEFAULT_SESSION_SIDEBAR_FILTERS,
  GLOBAL_SESSION_GROUPINGS,
  hasActiveSessionFilters,
  type GlobalSessionListView,
  type SessionSidebarFilters,
  type SessionTimeFilter,
} from "../model/sessionFilters";
import { HARNESS_TITLE, type HarnessId } from "../model/session";
import { HarnessIcon } from "./HarnessIcon";
import { ArrowDown, Calendar, CircleDot, FolderTree } from "../../../shared/ui/icons";
import { useAssistantIdentity } from "../../assistant/model/assistantClient";
import {
  type SessionListDisplay,
  updateSessionListDisplay,
  useSessionListDisplay,
} from "../model/sessionListDisplay";
import { OPEN_SESSION_IMPORT_EVENT } from "../import/importModel";

/**
 * One section of the session list's View menu: the rows (shown as a flyout) and the handler for
 * a picked row id, which returns false when the id belongs to another section.
 */
export type SessionMenuSection = {
  items: DropdownMenuItem[];
  pick: (id: string) => boolean;
};

type FilterOptions = {
  harnesses: HarnessId[];
  filters: SessionSidebarFilters;
  onChange: (filters: SessionSidebarFilters) => void;
  local?: boolean;
  /** Offers the Settled row; only this computer's Host keeps settled records. */
  settled?: boolean;
  allowedTimeFilters?: readonly SessionTimeFilter[];
  defaultFilters?: SessionSidebarFilters;
};

const TIME_OPTIONS: { id: SessionTimeFilter; label: string }[] = [
  {
    id: "all",
    get label() {
      return t("All time");
    },
  },
  {
    id: "today",
    get label() {
      return t("Today");
    },
  },
  {
    id: "7d",
    get label() {
      return t("Last 7 days");
    },
  },
  {
    id: "30d",
    get label() {
      return t("Last 30 days");
    },
  },
];

/** Filter rows for the View menu's "Filter sessions" flyout; every toggle keeps the menu open. */
export function useSessionFilterItems({
  harnesses,
  filters,
  onChange,
  local = true,
  settled = false,
  allowedTimeFilters,
  defaultFilters = DEFAULT_SESSION_SIDEBAR_FILTERS,
}: FilterOptions): SessionMenuSection {
  const t = useT();
  const hiddenHarnesses = new Set(filters.hiddenHarnesses);

  const toggleHarness = (harness: HarnessId) => {
    const next = new Set(hiddenHarnesses);
    if (next.has(harness)) next.delete(harness);
    else next.add(harness);
    onChange({ ...filters, hiddenHarnesses: [...next] });
  };

  const setTime = (time: SessionTimeFilter) => {
    onChange({ ...filters, time });
  };

  const toggleStatus = (key: keyof SessionSidebarFilters["status"]) => {
    onChange({
      ...filters,
      status: { ...filters.status, [key]: !filters.status[key] },
    });
  };

  const toggleArchived = () => {
    onChange({ ...filters, showArchived: !filters.showArchived });
  };

  const managedName = useManagedFilterLabel(local);
  const check = (
    id: string,
    label: string,
    checked: boolean,
    extra?: Partial<DropdownMenuAction>,
  ) =>
    ({
      kind: "item",
      id,
      label,
      checked,
      closeOnSelect: false,
      ...extra,
    }) satisfies DropdownMenuAction;
  const radio = (id: string, label: string, checked: boolean) =>
    check(id, label, checked, { selectionRole: "radio" });
  const actions: Record<string, () => void> = {};
  const toggle = (item: DropdownMenuAction, run: () => void): DropdownMenuAction => {
    actions[item.id] = run;
    return item;
  };
  const timeOptions = TIME_OPTIONS.filter(
    (option) => !allowedTimeFilters || allowedTimeFilters.includes(option.id),
  );
  const items: DropdownMenuItem[] = [
    {
      kind: "group",
      id: "show",
      label: t("Show"),
      items: [
        toggle(check("archived", t("Archived"), filters.showArchived), toggleArchived),
        ...(settled
          ? [
              toggle(check("settled", t("Settled"), filters.showSettled), () =>
                onChange({ ...filters, showSettled: !filters.showSettled }),
              ),
            ]
          : []),
        toggle(check("managed", managedName, filters.assistantManaged), () =>
          onChange({ ...filters, assistantManaged: !filters.assistantManaged }),
        ),
        toggle(check("background", t("Show background sessions"), filters.showBackground), () =>
          onChange({ ...filters, showBackground: !filters.showBackground }),
        ),
      ],
    },
    {
      kind: "group",
      id: "status",
      label: t("Status"),
      items: [
        toggle(check("working", t("Working"), filters.status.working), () =>
          toggleStatus("working"),
        ),
        toggle(check("needsApproval", t("Needs approval"), filters.status.needsApproval), () =>
          toggleStatus("needsApproval"),
        ),
        toggle(check("done", t("Done"), filters.status.done), () => toggleStatus("done")),
      ],
    },
    {
      kind: "group",
      id: "time",
      label: t("Time"),
      items: timeOptions.map((option) =>
        toggle(radio(`time:${option.id}`, option.label, filters.time === option.id), () =>
          setTime(option.id),
        ),
      ),
    },
    ...(harnesses.length > 1 || harnesses.some((harness) => hiddenHarnesses.has(harness))
      ? [
          {
            kind: "group" as const,
            id: "provider",
            label: t("Provider"),
            items: harnesses.map((harness) =>
              toggle(
                check(`harness:${harness}`, HARNESS_TITLE[harness], !hiddenHarnesses.has(harness), {
                  icon: <HarnessIcon harness={harness} />,
                }),
                () => toggleHarness(harness),
              ),
            ),
          },
        ]
      : []),
  ];
  if (hasActiveSessionFilters(filters, defaultFilters.time)) {
    items.push(
      { kind: "sep" },
      toggle({ kind: "item", id: "clear", label: t("Clear filters"), closeOnSelect: false }, () =>
        onChange(defaultFilters),
      ),
    );
  }

  return {
    items,
    pick: (id) => {
      const run = actions[id];
      run?.();
      return Boolean(run);
    },
  };
}

/** Layout rows for the View menu's "Layout" flyout: grouping, sort, density, fields and import. */
export function useSessionLayoutItems({
  canImport = false,
  organization,
}: {
  canImport?: boolean;
  organization?: { view: GlobalSessionListView; onChange: (view: GlobalSessionListView) => void };
}): SessionMenuSection {
  const t = useT();
  const display = useSessionListDisplay();
  const densities = [
    { id: "compact", label: t("Compact") },
    { id: "standard", label: t("Standard") },
    { id: "detailed", label: t("Detailed") },
  ] as const;
  const fields = [
    { id: "showModel" as const, label: t("Providers") },
    { id: "showBranch" as const, label: t("Show branch") },
  ];
  const grouping = [
    { id: "project", label: t("Project"), icon: <FolderTree className="icon-xs" /> },
    { id: "state", label: t("Status"), icon: <CircleDot className="icon-xs" /> },
    { id: "date", label: t("Date"), icon: <Calendar className="icon-xs" /> },
  ] as const;
  const sorts = [
    { id: "newest", label: t("Newest first") },
    { id: "oldest", label: t("Oldest first") },
  ] as const;
  const organizationItems: DropdownMenuItem[] = organization
    ? [
        {
          kind: "group",
          id: "grouping",
          label: t("Group by"),
          items: grouping.map(({ id, label, icon }) => ({
            kind: "item",
            id,
            label,
            icon,
            checked: organization.view.groupBy.includes(id),
            closeOnSelect: false,
          })),
        },
        {
          kind: "item",
          id: "sort",
          label: t("Sort"),
          icon: <ArrowDown className="icon-xs" />,
          submenu: sorts.map(({ id, label }) => ({
            kind: "item",
            id,
            label,
            checked: organization.view.sort === id,
            selectionRole: "radio",
            closeOnSelect: false,
          })),
        },
        { kind: "sep" },
      ]
    : [];
  const items: DropdownMenuItem[] = [
    ...organizationItems,
    ...densities.map(({ id, label }): DropdownMenuAction => ({
      kind: "item",
      id,
      label,
      checked: display.density === id,
      selectionRole: "radio",
      closeOnSelect: false,
    })),
    { kind: "sep" },
    ...(organization?.view.groupBy[0] === "state"
      ? [
          {
            kind: "item" as const,
            id: "stateHeaders",
            label: t("Section headers"),
            checked: !organization.view.hideStateHeaders,
            closeOnSelect: false,
          },
        ]
      : []),
    ...(organization && !organization.view.groupBy.length
      ? [
          {
            kind: "item" as const,
            id: "workingSection",
            label: t("Working section"),
            checked: !organization.view.inlineWorking,
            closeOnSelect: false,
          },
        ]
      : []),
    ...fields.map(({ id, label }): DropdownMenuAction => ({
      kind: "item",
      id,
      label,
      checked: display[id],
      closeOnSelect: false,
    })),
    ...(canImport
      ? [
          { kind: "sep" as const },
          { kind: "item" as const, id: "import", label: t("Import history"), closeOnSelect: true },
        ]
      : []),
  ];
  const handlePick = (id: string) => {
    if (organization) {
      const group = grouping.find((option) => option.id === id);
      const sort = sorts.find((option) => option.id === id);
      if (group) {
        const picked = organization.view.groupBy;
        organization.onChange({
          ...organization.view,
          groupBy: GLOBAL_SESSION_GROUPINGS.filter(
            (id) => picked.includes(id) !== (id === group.id),
          ),
        });
        return true;
      }
      if (sort) {
        organization.onChange({ ...organization.view, sort: sort.id });
        return true;
      }
      if (id === "stateHeaders") {
        organization.onChange({
          ...organization.view,
          hideStateHeaders: !organization.view.hideStateHeaders,
        });
        return true;
      }
      if (id === "workingSection") {
        organization.onChange({
          ...organization.view,
          inlineWorking: !organization.view.inlineWorking,
        });
        return true;
      }
    }
    if (canImport && id === "import") {
      window.dispatchEvent(new Event(OPEN_SESSION_IMPORT_EVENT));
      return true;
    }
    const density = densities.find((option) => option.id === id)?.id;
    const field = fields.find((option) => option.id === id)?.id;
    const change: Partial<SessionListDisplay> | undefined = density
      ? { density }
      : field
        ? { [field]: !display[field] }
        : undefined;
    if (!change) return false;
    updateSessionListDisplay(change);
    return true;
  };
  return { items, pick: handlePick };
}

/** The managed-sessions row names the assistant when it is local and has a name. */
function useManagedFilterLabel(local: boolean) {
  const t = useT();
  const { name } = useAssistantIdentity();
  return local && name ? t("Managed by {p0}", { p0: name }) : t("Managed sessions");
}
