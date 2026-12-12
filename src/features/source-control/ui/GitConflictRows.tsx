import { Tooltip } from "../../../shared/ui/Tooltip";
import { Text } from "../../../shared/ui/Text";
import { useState } from "react";
import { DropdownMenu, type DropdownMenuItem } from "../../../shared/ui/DropdownMenu";
import {
  Check,
  File,
  FileDiff,
  GitMerge,
  PanelLeft,
  PanelRight,
  Trash2,
} from "../../../shared/ui/icons";
import { ActionHost, InlineAction, InlineMoreAction } from "../../../shared/ui/ActionHost";
import { Button } from "../../../shared/ui/Button";
import { relativeDirname as dirname } from "../../../shared/lib/paths";
import { t, useLocale } from "../../../shared/i18n/git";
import { basename } from "../../../platform/tauri/fs";
import { FileTypeIcon } from "../../files/public/FileTypeIcon";
import {
  conflictCanCompare,
  conflictChoices,
  conflictHasFile,
  conflictKindInfo,
  type ConflictChoice,
  type ConflictRow,
} from "../model/conflictSection";

type Props = {
  rows: ConflictRow[];
  selected?: string;
  /** The panel's shared busy key: a file's relative path, or "conflicts" for a bulk action. */
  busy: string | null;
  /** Compare reads the stage versions, which an older host cannot give. */
  canCompare: boolean;
  pendingComparison?: string | null;
  onOpen: (row: ConflictRow, pin?: boolean) => void;
  onCompare: (row: ConflictRow) => void;
  onChoose: (row: ConflictRow, choice: ConflictChoice) => void;
  onMarkResolved: (row: ConflictRow) => void;
};

/**
 * The rows of the Merge Conflicts section: the file, what kind of conflict it
 * is, with secondary resolution actions in the shared keyboard-accessible menu.
 */
export function GitConflictRows({
  rows,
  selected,
  busy,
  canCompare,
  pendingComparison,
  onOpen,
  onCompare,
  onChoose,
  onMarkResolved,
}: Props) {
  useLocale();
  const [menu, setMenu] = useState<{ row: ConflictRow; anchor: HTMLElement } | null>(null);
  return (
    <>
      {rows.map((row) => {
        const name = basename(row.relative);
        const dir = dirname(row.relative);
        const info = conflictKindInfo(row.kind);
        const hasFile = conflictHasFile(row.kind);
        const working = busy === row.relative || busy === "conflicts";
        const disabled = busy !== null;
        return (
          <li key={row.relative} data-conflict={row.relative}>
            <ActionHost
              selected={selected === row.relative}
              controlHeight="compact"
              padding={{ inline: "md" }}
              className="w-full items-center gap-1"
            >
              <Button
                variant="item"
                motion="none"
                type="button"
                tooltip={
                  hasFile ? t("Open {p0} in the editor", { p0: row.relative }) : row.relative
                }
                disabled={!hasFile || disabled}
                disabledReason={
                  !hasFile
                    ? t("This file is not on disk.")
                    : disabled
                      ? t("Wait for the current operation to finish")
                      : undefined
                }
                onClick={() => onOpen(row)}
                onDoubleClick={() => onOpen(row, true)}
                align="start"
                className="min-w-0 flex-1"
              >
                <FileTypeIcon name={name} isDir={false} />
                <Text
                  size="inherit"
                  tone="inherit"
                  leading="none"
                  truncate
                  className="min-w-0 flex-1"
                >
                  <Text size="secondary" tone="inherit" weight="medium">
                    {name}
                  </Text>
                  {dir ? (
                    <Text size="caption" tone="muted" className="ms-1.5">
                      {dir}
                    </Text>
                  ) : null}
                </Text>
              </Button>
              {canCompare && conflictCanCompare(row.kind) ? (
                <InlineAction
                  label={t("Compare")}
                  loading={pendingComparison === row.relative}
                  reveal={pendingComparison === row.relative ? "always" : "interaction"}
                  tooltip={t("Compare the current and incoming versions with the base, read-only")}
                  disabled={!!busy}
                  onClick={() => onCompare(row)}
                >
                  <FileDiff className="icon-sm" strokeWidth={1.5} aria-hidden />
                </InlineAction>
              ) : null}
              <InlineMoreAction
                label={t("Resolve {p0}", { p0: row.relative })}
                reveal={working ? "always" : "interaction"}
                loading={working}
                disabled={disabled}
                expanded={menu?.row.relative === row.relative}
                onOpen={(anchor) => setMenu({ row, anchor })}
              />
              <Tooltip label={info.title} asChild>
                <Text
                  aria-label={info.label}
                  size="caption"
                  tone="danger"
                  weight="medium"
                  className="w-5 shrink-0 text-end font-mono"
                >
                  {info.letter}
                </Text>
              </Tooltip>
            </ActionHost>
          </li>
        );
      })}
      {menu ? (
        <DropdownMenu
          anchor={menu.anchor}
          label={t("Resolve {p0}", { p0: menu.row.relative })}
          items={[
            ...(conflictHasFile(menu.row.kind)
              ? [
                  {
                    kind: "item" as const,
                    id: "open",
                    label: t("Open"),
                    icon: <File className="icon-sm" strokeWidth={1.5} />,
                  },
                ]
              : []),
            ...conflictChoices(menu.row.kind).map((choice): DropdownMenuItem => ({
              kind: "item",
              id: choice.id,
              label: choice.label,
              icon:
                choice.id === "current" ? (
                  <PanelLeft className="icon-sm" strokeWidth={1.5} />
                ) : choice.id === "incoming" ? (
                  <PanelRight className="icon-sm" strokeWidth={1.5} />
                ) : choice.id === "both" ? (
                  <GitMerge className="icon-sm" strokeWidth={1.5} />
                ) : choice.id === "delete" ? (
                  <Trash2 className="icon-sm" strokeWidth={1.5} />
                ) : (
                  <Check className="icon-sm" strokeWidth={1.5} />
                ),
              danger: choice.id === "delete",
              title: choice.title,
              disabled: busy !== null,
            })),
            ...(conflictHasFile(menu.row.kind)
              ? [
                  { kind: "sep" as const },
                  {
                    kind: "item" as const,
                    id: "resolved",
                    label: t("Mark Resolved"),
                    icon: <Check className="icon-sm" strokeWidth={1.5} />,
                    title: t("Stage the file as it is now"),
                    disabled: busy !== null,
                  },
                ]
              : []),
          ]}
          onClose={() => setMenu(null)}
          onPick={(id) => {
            const row = menu.row;
            setMenu(null);
            if (busy !== null) return;
            if (id === "open") onOpen(row, true);
            else if (id === "resolved") onMarkResolved(row);
            else {
              const choice = conflictChoices(row.kind).find((choice) => choice.id === id);
              if (choice) onChoose(row, choice);
            }
          }}
        />
      ) : null}
    </>
  );
}
