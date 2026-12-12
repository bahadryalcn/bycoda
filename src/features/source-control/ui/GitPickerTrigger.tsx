import { Skeleton } from "../../../shared/ui/Skeleton";
import { Button } from "../../../shared/ui/Button";
import { t, useLocale } from "../../../shared/i18n/git";
import { useNativePopoverHost } from "../../../shared/ui/Popover";
import type { ComponentPropsWithoutRef } from "react";
import { FolderTree, GitBranch } from "../../../shared/ui/icons";
import { MiddleTruncate } from "../../../shared/ui/MiddleTruncate";

type Props = Omit<ComponentPropsWithoutRef<"button">, "children" | "className"> & {
  label: string;
  loading?: boolean;
  worktree?: boolean;
  compact?: boolean;
  /** Why the trigger is disabled; it keeps the button focusable and says what to do. */
  disabledReason?: string;
};

/** Keep working-copy and branch modes visually identical in the composer. */
export function GitPickerTrigger({
  label,
  loading = false,
  worktree = false,
  compact,
  ...props
}: Props) {
  useLocale();
  const host = useNativePopoverHost();
  if (host) return null;
  const Icon = worktree ? FolderTree : GitBranch;
  const isExpanded = props["aria-expanded"] === true || props["aria-expanded"] === "true";
  return (
    <Button
      size="sm"
      variant="chip"
      motion="none"
      type="button"
      expanded={props.disabled ? undefined : isExpanded}
      {...props}
      className="min-w-0 max-w-64"
    >
      <Icon className="icon-sm shrink-0" strokeWidth={1.5} />
      <span data-branch-label className="relative flex min-w-0 flex-1">
        {loading ? (
          <>
            {/* Reserve the same line box while the current branch loads. */}
            <span className="invisible">{t("main")}</span>
            <Skeleton label={t("Loading…")} lines={1} className="absolute inset-0" />
          </>
        ) : (
          <MiddleTruncate mode="text" tail={compact ? 0 : undefined}>
            {label}
          </MiddleTruncate>
        )}
      </span>
    </Button>
  );
}
