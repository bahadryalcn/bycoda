import { useEffect, useRef, useState } from "react";
import { t, useLocale } from "../../../shared/i18n/git";
import { useFormat } from "../../../shared/i18n";
import { pathKey } from "../../../shared/lib/paths";
import { popupSizeMinWidth } from "../../../shared/lib/popover";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { PickerList, usePickerList } from "../../../shared/ui/picker";
import { Popover } from "../../../shared/ui/Popover";
import { PopoverSearchHeader } from "../../../shared/ui/PopoverSearchHeader";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { ChevronDown, FolderGit2 } from "../../../shared/ui/icons";
import { CheckoutIdentity, CheckoutStatus } from "./CheckoutIdentity";

export type RepositorySwitchItem = {
  path: string;
  label: string;
  branch?: string;
  changes: number;
  ahead: number;
  behind: number;
  hasPointer?: boolean;
  /** True when the sidebar header already displays this repository's name. */
  omitActiveName?: boolean;
};

/** Threshold at which inline pills switch to a searchable repository popover. */
export const INLINE_REPOSITORY_LIMIT = 3;

/**
 * Compact searchable repository picker trigger for workspaces or checkouts with 4+ repositories.
 * Sits inline beside the active repository's BranchPicker on one header row.
 */
export function RepositoryPickerTrigger({
  items,
  selectedPath,
  onSelect,
}: {
  items: readonly RepositorySwitchItem[];
  selectedPath: string;
  onSelect: (path: string) => void;
}) {
  useLocale();
  const format = useFormat();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);

  const selected = items.find((item) => pathKey(item.path) === pathKey(selectedPath)) ?? items[0];

  const needle = query.trim().toLocaleLowerCase();
  const filtered = items.filter((item) =>
    `${item.label}\n${item.branch ?? ""}\n${item.path}`.toLocaleLowerCase().includes(needle),
  );
  const changed = (item: RepositorySwitchItem) => item.changes > 0 || item.hasPointer;
  const activeGroup = filtered.filter(changed);
  const otherGroup = filtered.filter((item) => !changed(item));
  const ordered = [...activeGroup, ...otherGroup];

  const close = () => {
    setOpen(false);
    setQuery("");
    setActiveKey(null);
  };

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- focuses the search input when the repository popover opens
  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    const frame = requestAnimationFrame(() => search.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const list = usePickerList({
    options: ordered.map((item) => {
      return {
        value: pathKey(item.path),
        title: <CheckoutIdentity icon={false} title={item.label} detail={item.branch} />,
        textValue: `${item.label} ${item.branch ?? ""} ${item.path}`,
        group:
          activeGroup.length > 0 && otherGroup.length > 0
            ? changed(item)
              ? t("Uncommitted changes")
              : t("Repositories")
            : undefined,
        icon: <FolderGit2 className="icon-sm shrink-0" tone="secondary" strokeWidth={1.5} />,
        trailing: (
          <span className="flex shrink-0 items-center gap-1">
            {item.hasPointer ? (
              <Badge size="xs" tone="warning" appearance="subtle">
                {t("Pointer changed")}
              </Badge>
            ) : null}
            <CheckoutStatus
              changes={item.changes > 0 ? item.changes : undefined}
              ahead={item.ahead}
              behind={item.behind}
            />
          </span>
        ),
      };
    }),
    value: selected ? pathKey(selected.path) : null,
    activeValue: activeKey ?? (selected ? pathKey(selected.path) : null),
    onActiveValueChange: (key) => setActiveKey(key ?? null),
    inputRef: search,
    onChange: (key) => {
      const picked = ordered.find((item) => pathKey(item.path) === key);
      if (picked) {
        onSelect(picked.path);
        close();
      }
    },
  });

  if (!selected) return null;

  return (
    <>
      <Button
        ref={anchor}
        variant="ghost"
        size="sm"
        motion="none"
        type="button"
        expanded={open}
        aria-haspopup="dialog"
        aria-label={`${t("Repository")}: ${selected.label}`}
        tooltip={selected.path}
        data-repository-picker=""
        className="max-w-36 shrink-0 gap-1"
        endIcon={
          <ChevronDown
            aria-hidden
            className="icon-xs shrink-0"
            tone="secondary"
            strokeWidth={1.5}
          />
        }
        onClick={() => (open ? close() : setOpen(true))}
      >
        <FolderGit2
          aria-hidden
          data-repository-icon=""
          className="icon-sm hidden"
          strokeWidth={1.5}
        />
        <Text
          data-repository-name=""
          size="caption"
          weight="medium"
          tone="primary"
          truncate
          className="min-w-0"
        >
          {selected.label}
        </Text>
      </Button>
      {open ? (
        <Popover
          anchor={anchor}
          side="bottom"
          align="start"
          minWidth={popupSizeMinWidth("lg")}
          maxHeight={420}
          kind="dialog"
          aria-label={t("Repositories")}
          onDismiss={close}
          className="flex flex-col overflow-hidden"
        >
          <PopoverSearchHeader
            {...list.searchProps}
            size="md"
            label={t("Repositories")}
            placeholder={t("Search repositories…")}
            trailing={
              <Badge size="xs" tone="neutral" appearance="subtle">
                {needle ? `${format.formatNumber(filtered.length)}/` : ""}
                {format.formatNumber(items.length)}
              </Badge>
            }
            value={query}
            onValueChange={(value) => {
              setQuery(value);
              setActiveKey(null);
            }}
            onSubmit={() => {
              if (list.activeIndex >= 0) list.commit();
            }}
          />
          <PickerList
            label={t("Repositories")}
            controller={list}
            emptyLabel={t("No matching repositories")}
            className="min-h-0 overflow-y-auto"
          />
        </Popover>
      ) : null}
    </>
  );
}

/**
 * Keep changes outside the selected repository directly reachable, even when just one
 * sibling accounts for the entire Changes tab count.
 */
export function DirtyRepositoryRail({
  items,
  selectedPath,
  onSelect,
}: {
  items: readonly RepositorySwitchItem[];
  selectedPath: string;
  onSelect: (path: string) => void;
}) {
  useLocale();
  const dirty = items.filter((item) => item.changes > 0 || item.hasPointer);
  if (
    items.length <= INLINE_REPOSITORY_LIMIT ||
    !dirty.some((item) => pathKey(item.path) !== pathKey(selectedPath))
  )
    return null;
  return (
    <div
      {...surfaceAttributes(
        { frame: "pane", edge: "bottom" },
        "flex shrink-0 items-center gap-1 overflow-x-auto px-1.5 py-0.5",
      )}
      data-dirty-repository-rail=""
    >
      <Text size="caption" tone="secondary" className="shrink-0 @max-[300px]/changes:hidden">
        {t("Changes")}
      </Text>
      {dirty.map((item) => {
        const active = pathKey(item.path) === pathKey(selectedPath);
        return (
          <Button
            key={item.path}
            variant="ghost"
            size="xs"
            motion="none"
            type="button"
            selected={active}
            aria-current={active ? "true" : undefined}
            tooltip={item.path}
            data-repository-switch={item.path}
            className="shrink-0 gap-1"
            onClick={() => onSelect(item.path)}
          >
            <Text
              size="caption"
              tone={active ? "primary" : "secondary"}
              weight={active ? "medium" : "regular"}
            >
              {item.label}
            </Text>
            {item.changes > 0 ? <CheckoutStatus changes={item.changes} /> : null}
          </Button>
        );
      })}
    </div>
  );
}
