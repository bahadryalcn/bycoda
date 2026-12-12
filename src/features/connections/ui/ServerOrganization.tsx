import type { MouseEvent } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Folder, FolderPlus, Plus } from "../../../shared/ui/icons";
import type { ServerRecord } from "../model/serverInventory";
import type { ServerOrganizeKind } from "./ServerQuickOrganize";

/**
 * Group and tags of the inspected server as two chips; each opens its one-click picker. The
 * favorite star sits in the details header. Metadata stays attached to the canonical server ID.
 */
export function ServerOrganization({
  server,
  organizing,
  onOrganize,
}: {
  server: ServerRecord;
  organizing?: ServerOrganizeKind;
  onOrganize: (kind: ServerOrganizeKind, anchor: HTMLButtonElement) => void;
}) {
  useLocale();
  const group = server.metadata.group ?? "";
  const tags = server.metadata.tags;
  const trigger = (kind: ServerOrganizeKind) => ({
    variant: "chip" as const,
    size: "sm" as const,
    "aria-haspopup": "dialog" as const,
    expanded: organizing === kind,
    "data-server-organize-trigger": kind,
    truncate: true,
    className: "min-w-0 max-w-full",
    onClick: (event: MouseEvent<HTMLButtonElement>) => onOrganize(kind, event.currentTarget),
  });
  return (
    <div className="mbe-3 flex min-w-0 flex-wrap items-center gap-1">
      <Button
        {...trigger("group")}
        aria-label={group ? `${t("Move to group")}: ${group}` : t("Move to group")}
        startIcon={
          group ? (
            <Folder aria-hidden className="icon-xs" strokeWidth={1.5} />
          ) : (
            <FolderPlus aria-hidden className="icon-xs" strokeWidth={1.5} />
          )
        }
      >
        {group || t("Not in a group")}
      </Button>
      <Button
        {...trigger("tags")}
        aria-label={tags.length ? `${t("Tags")}: ${tags.join(", ")}` : t("Add a tag")}
        startIcon={
          tags.length ? undefined : <Plus aria-hidden className="icon-xs" strokeWidth={1.5} />
        }
      >
        {tags.length ? tags.join(", ") : t("Add a tag")}
      </Button>
    </div>
  );
}
