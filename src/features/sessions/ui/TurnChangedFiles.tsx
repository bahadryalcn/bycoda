import { useState } from "react";
import { useT } from "../../../shared/i18n";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { DiffStat } from "../../../shared/ui/DiffStat";

import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { Text } from "../../../shared/ui/Text";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import type { TurnChangedFile } from "../model/turnChangedFiles";

/** Rows shown before the "Show more files" control; a longer list scrolls once expanded. */
const COLLAPSED_FILES = 6;

export function TurnChangedFiles({
  files,
  onOpen,
}: {
  files: TurnChangedFile[];
  onOpen?: (path: string) => void;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const visibleFiles = expanded ? files : files.slice(0, COLLAPSED_FILES);
  const hiddenFileCount = files.length - visibleFiles.length;
  const additions = files.reduce((sum, file) => sum + (file.counts?.additions ?? 0), 0);
  const deletions = files.reduce((sum, file) => sum + (file.counts?.deletions ?? 0), 0);
  // The diff view lists every changed file, so the first one that opens is the way in.
  const firstPath = files.find((file) => file.openPath)?.openPath;
  return (
    <div
      data-turn-changed-files
      {...surfaceAttributes(
        { frame: "card", edge: "all", radius: "card" },
        "my-2 min-w-0 max-w-full p-1",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 px-2 py-1">
        <Text as="span" size="body" weight="medium" className="font-sans">
          {files.length === 1
            ? t("{p0} file changed", { p0: files.length })
            : t("{p0} files changed", { p0: files.length })}
        </Text>
        {additions || deletions ? (
          <DiffStat additions={additions} deletions={deletions} size="caption" />
        ) : null}
        {firstPath && onOpen ? (
          <Button
            variant="ghost"
            size="sm"
            type="button"
            aria-label={t("Review changes")}
            className="ms-auto"
            onClick={() => onOpen(firstPath)}
          >
            {t("Review")}
          </Button>
        ) : null}
      </div>
      <ScrollArea
        as="ul"
        aria-label={t("Changed files")}
        className={`m-0 grid min-w-0 max-w-full list-none gap-0.5 p-0 ${expanded ? "max-h-64" : ""}`}
      >
        {visibleFiles.map(({ key, path, openPath, counts, status }) => {
          const deleted = status === "deleted";
          const nameAt = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;
          const content = (
            <>
              <Tooltip label={path} wide>
                <span
                  className={`flex min-w-0 flex-1 text-start font-mono${deleted ? " line-through opacity-70" : ""}`}
                >
                  {/* The folders give way first, so the file's own name stays readable. */}
                  <Text size="inherit" tone="muted" truncate className="min-w-0 shrink-1000">
                    {path.slice(0, nameAt)}
                  </Text>
                  <Text size="inherit" tone="primary" truncate className="min-w-0">
                    {path.slice(nameAt)}
                  </Text>
                </span>
              </Tooltip>
              {status === "added" || deleted ? (
                <Badge
                  size="xs"
                  appearance="subtle"
                  tone={deleted ? "danger" : "success"}
                  data-status={status}
                  className="shrink-0"
                >
                  {deleted ? t("Deleted") : t("Added")}
                </Badge>
              ) : null}
              {counts ? <DiffStat {...counts} showZero className="shrink-0" /> : null}
            </>
          );
          return (
            <Text as="li" key={key} size="secondary" tone="secondary" className="min-w-0">
              {openPath && onOpen ? (
                <Button
                  className="min-w-0 justify-start gap-2"
                  variant="item"
                  size="sm"
                  padding={{ inline: "sm" }}
                  fullWidth
                  motion="none"
                  type="button"
                  onClick={() => onOpen(openPath)}
                >
                  {content}
                </Button>
              ) : (
                <span className="flex min-w-0 items-center gap-2 px-2 py-1">{content}</span>
              )}
            </Text>
          );
        })}
      </ScrollArea>
      {files.length > COLLAPSED_FILES ? (
        // Lengthens or shortens the list in place; it opens no row, so it is a plain action.
        <Button
          fullWidth
          variant="item"
          size="sm"
          padding={{ inline: "sm" }}
          type="button"
          onClick={() => setExpanded((open) => !open)}
          className="w-full text-start"
        >
          <span>
            {expanded
              ? t("Show fewer files")
              : hiddenFileCount === 1
                ? t("Show {p0} more file", { p0: hiddenFileCount })
                : t("Show {p0} more files", { p0: hiddenFileCount })}
          </span>
        </Button>
      ) : null}
    </div>
  );
}
