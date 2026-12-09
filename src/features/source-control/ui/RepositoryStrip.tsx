import type { ReactNode } from "react";
import { t, useLocale } from "../../../shared/i18n/git";
import { Button } from "../../../shared/ui/Button";
import { SegmentedControl, type Segment } from "../../../shared/ui/SegmentedControl";
import { CornerDownRight, RefreshCw } from "../../../shared/ui/icons";
import { CheckoutIdentity, CheckoutStatus } from "./CheckoutIdentity";
import styles from "./WorkspaceSourceControl.module.css";

export type RepositoryFilter = "active" | "all" | "agents";

export type RepositoryStripItem = {
  path: string;
  title: string;
  detail?: string;
  tooltip: string;
  kind: "main" | "worktree" | "agent" | "submodule" | "repository";
  nested?: boolean;
  dirty?: boolean | null;
  changes?: number;
  ahead?: number;
  behind?: number;
  pointer?: ReactNode;
};

/**
 * Compact upper selector strip for Master-Detail source control.
 * Lists worktrees, submodules and workspace repositories as single-line rows without
 * mounting hidden panels or repeating folder names; selecting a row focuses the single
 * GitChangesPanel below.
 */
export function RepositoryStrip({
  items,
  selectedPath,
  onSelect,
  filter,
  onFilterChange,
  filterOptions,
  onRefresh,
  enabled,
}: {
  items: readonly RepositoryStripItem[];
  selectedPath: string;
  onSelect: (path: string) => void;
  filter?: RepositoryFilter;
  onFilterChange?: (value: RepositoryFilter) => void;
  filterOptions?: Segment[];
  onRefresh?: () => void;
  enabled: boolean;
}) {
  useLocale();
  const showFilter = Boolean(filterOptions && filterOptions.length > 1 && filter && onFilterChange);
  return (
    <div className={`flex min-h-0 shrink-0 flex-col ${styles.strip}`}>
      {showFilter ? (
        <div className="flex shrink-0 items-center gap-1.5 px-1.5 pt-1 pb-0.5">
          <div className="min-w-0 flex-1">
            <SegmentedControl
              size="sm"
              label={t("Repositories")}
              value={filter!}
              onValueChange={(next) => onFilterChange!(next as RepositoryFilter)}
              options={filterOptions!}
            />
          </div>
          {onRefresh ? (
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              motion="none"
              className="ms-auto shrink-0"
              label={t("Refresh source control")}
              disabled={!enabled}
              disabledReason={
                enabled ? undefined : t("Source control is not active for this view.")
              }
              onClick={onRefresh}
            >
              <RefreshCw className="icon-sm" />
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="flex min-h-0 flex-col gap-0.5 overflow-y-auto px-1 py-1" role="list">
        {items.map((item) => {
          const selected = item.path === selectedPath;
          return (
            <div
              key={item.path}
              role="listitem"
              data-git-repository={item.path}
              data-nested={item.nested ? "true" : undefined}
              className={`flex min-w-0 items-center gap-0.5${item.nested ? " ps-3" : ""}`}
            >
              <Button
                variant="item"
                size="sm"
                motion="none"
                fullWidth
                align="start"
                selected={selected}
                aria-current={selected ? "true" : undefined}
                tooltip={item.tooltip}
                className="min-w-0 flex-1"
                trailing={
                  <CheckoutStatus
                    changes={item.changes}
                    dirty={item.dirty}
                    ahead={item.ahead}
                    behind={item.behind}
                  />
                }
                onClick={() => onSelect(item.path)}
              >
                {item.kind === "submodule" ? (
                  <CornerDownRight aria-hidden className="icon-xs shrink-0" tone="secondary" />
                ) : null}
                <CheckoutIdentity
                  icon={item.kind !== "submodule"}
                  repository={item.kind === "main" || item.kind === "repository"}
                  agent={item.kind === "agent"}
                  title={item.title}
                  detail={item.detail}
                />
              </Button>
              {item.pointer}
            </div>
          );
        })}
      </div>
    </div>
  );
}
