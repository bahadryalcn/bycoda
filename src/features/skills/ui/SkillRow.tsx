import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { useId, type ReactNode } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { ActionHost, InlineMoreAction } from "../../../shared/ui/ActionHost";
import { OverflowTooltip, Tooltip } from "../../../shared/ui/Tooltip";
import { Check, CloudUpload, EyeOff, Pencil, TriangleAlert } from "../../../shared/ui/icons";
import type { SkillEntry, SkillMachine, SkillPresence } from "../model/skillLibrary";
import { SkillSourceMark } from "./SkillSourceMark";
import { skillSourceLabel } from "./skillSourceLabel";
import styles from "./SkillsPage.module.css";

/** One column per machine: this computer first, then each connected machine. */
export type SkillMachineCell = {
  machine: SkillMachine | null;
  name: string;
  off?: boolean | null;
  state: SkillPresence;
};

/** Column headings aligned with the machine cells of every row. */
export function SkillMachineColumns({ names }: { names: string[] }): ReactNode {
  useLocale();
  return (
    <Text
      as="div"
      size="caption"
      tone="secondary"
      leading="inherit"
      {...surfaceAttributes(
        { variant: "canvas", frame: "pane", edge: "block-end" },
        styles.columns,
      )}
      aria-hidden="true"
    >
      <span className={styles.columnsName}>{t("Skill")}</span>
      {names.map((name) => (
        <OverflowTooltip key={name} label={name}>
          <Text as="span" size="inherit" tone="inherit" truncate className={styles.cell}>
            {name}
          </Text>
        </OverflowTooltip>
      ))}
      <span className={styles.toggleSlot} />
      <span className={styles.menuSlot} />
    </Text>
  );
}

/** One library row: name over its description, draft mark, group picker, a cell per machine, the on/off switch and the actions menu. */
export function SkillRow({
  entry,
  selected,
  modified,
  off,
  busy,
  cells,
  previewId,
  previewOpen,
  disabled,
  actionsOpen,
  nameRef,
  onOpen,
  onActions,
  onDragStart,
  copy,
  group,
  toggle,
  reachWarning,
}: {
  entry: SkillEntry;
  selected: boolean;
  modified: boolean;
  off: boolean | null;
  busy: boolean;
  cells: SkillMachineCell[] | null;
  previewId: string;
  previewOpen: boolean;
  disabled: boolean;
  actionsOpen: boolean;
  nameRef: (button: HTMLButtonElement | null) => void;
  onOpen: () => void;
  onActions: (anchor: HTMLElement) => void;
  onDragStart?: React.DragEventHandler<HTMLDivElement>;
  /** A missing cell offers a copy only when the skill can be transferred. */
  copy: {
    transferable: boolean;
    blocked: string | null;
    loading: boolean;
    disabled: boolean;
    onCopy: (target: SkillMachine | null) => void;
  };
  /** Inline group membership picker. */
  group?: ReactNode;
  /** Inline on/off switch; without one (preference unknown) an off mark stands in. */
  toggle?: ReactNode;
  /** Why the skill is on and an agent still does not get it. */
  reachWarning?: string | null;
}): ReactNode {
  useLocale();
  const { skill } = entry.primary;
  const statusId = useId();
  // The draft and off marks are visual only; fold them into the name so assistive technology announces them.
  const accessibleName = [
    entry.name,
    modified ? t("Draft") : null,
    off ? t("Off") : null,
    reachWarning,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <ActionHost
      className={styles.row}
      selected={selected}
      draggable={!!onDragStart}
      onDragStart={onDragStart}
      onContextMenu={(event) => {
        event.preventDefault();
        onActions(event.currentTarget);
      }}
      data-off={off || undefined}
      aria-busy={busy}
    >
      <Tooltip label={skill.description || entry.name} when="overflow" asChild>
        <Button
          data-action-primary=""
          variant="item"
          controlHeight="auto"
          padding={{ block: "sm" }}
          selected={selected}
          className={styles.name}
          aria-label={accessibleName}
          ref={nameRef}
          aria-controls={previewOpen ? previewId : undefined}
          aria-expanded={selected}
          tooltip=""
          disabled={disabled}
          disabledReason={t("Wait until the skill is saved.")}
          onKeyDown={(event) => {
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
              event.preventDefault();
              onActions(event.currentTarget);
            }
          }}
          onClick={onOpen}
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-1.5">
              <Text
                as="span"
                size="secondary"
                weight="medium"
                tone={off ? "secondary" : "primary"}
                truncate
                data-skill-name=""
              >
                {entry.name}
              </Text>
              {/* The shared folder is the ordinary source; only a provider's own skill is marked. */}
              {skill.source === "agents" ? null : (
                <SkillSourceMark source={skill.source} label={skillSourceLabel(skill.source)} />
              )}
            </span>
            {skill.description ? (
              <Text as="span" size="caption" tone="secondary" truncate>
                {skill.description}
              </Text>
            ) : null}
          </span>
        </Button>
      </Tooltip>
      {/* Marks are icons with a reason, not text tags; the name button's label announces both. */}
      {modified ? (
        <Tooltip label={t("Draft")} asChild>
          <Text as="span" size="inherit" tone="secondary" className="flex-none" aria-hidden="true">
            <Pencil className="icon-xs" strokeWidth={1.5} />
          </Text>
        </Tooltip>
      ) : null}
      {off && !toggle ? (
        <Tooltip label={t("Off")} asChild>
          <Text as="span" size="inherit" tone="secondary" className="flex-none" aria-hidden="true">
            <EyeOff className="icon-xs" strokeWidth={1.5} />
          </Text>
        </Tooltip>
      ) : null}
      {reachWarning ? (
        <Tooltip label={reachWarning} asChild>
          <Text as="span" size="inherit" tone="secondary" className="flex-none" aria-hidden="true">
            <TriangleAlert className="icon-xs" strokeWidth={1.5} />
          </Text>
        </Tooltip>
      ) : null}
      {group}
      {cells?.map((cell, index) => {
        const key = cell.machine?.environmentId ?? "local";
        if (cell.state === "missing" && copy.transferable) {
          const label = t("Copy {p0} to {p1}", { p0: entry.name, p1: cell.name });
          return (
            <span key={key} data-no-drag="" className={styles.cell}>
              <Button
                variant="ghost"
                iconOnly
                size="sm"
                label={label}
                loading={copy.loading}
                disabled={copy.disabled || !!copy.blocked}
                disabledReason={copy.blocked ?? undefined}
                onClick={() => copy.onCopy(cell.machine)}
              >
                <CloudUpload className="icon-sm" strokeWidth={1.5} aria-hidden="true" />
              </Button>
            </span>
          );
        }
        const label =
          cell.state === "present"
            ? t("On {p0}", { p0: cell.name })
            : cell.state === "missing"
              ? t("Missing on {p0}", { p0: cell.name })
              : t("Checking {p0}", { p0: cell.name });
        const stateLabel =
          cell.state === "present"
            ? cell.off === null
              ? t("Policy unknown")
              : cell.off
                ? t("Off")
                : t("Enabled")
            : cell.state === "missing"
              ? t("Missing")
              : t("Checking");
        return (
          <Tooltip key={key} label={cell.name} details={[stateLabel]} asChild>
            <Text
              as="span"
              size="inherit"
              tone={cell.state === "missing" || cell.state === "unknown" ? "secondary" : "inherit"}
              key={key}
              className={styles.cell}
              data-state={cell.state}
              role="img"
              aria-label={label}
              aria-describedby={statusId + index}
            >
              <Text hidden id={statusId + index}>
                {stateLabel}
              </Text>
              {cell.state === "present" ? (
                cell.off === null ? (
                  "?"
                ) : cell.off ? (
                  <EyeOff className="icon-sm" aria-hidden="true" />
                ) : (
                  <Check className="icon-sm" strokeWidth={1.5} aria-hidden="true" />
                )
              ) : (
                "–"
              )}
            </Text>
          </Tooltip>
        );
      })}
      <span data-no-drag="" className={styles.toggleSlot}>
        {toggle}
      </span>
      <span className={styles.menuSlot}>
        <InlineMoreAction
          data-no-drag=""
          label={t("Actions for {p0}", { p0: entry.name })}
          expanded={actionsOpen}
          onOpen={onActions}
        />
      </span>
    </ActionHost>
  );
}
