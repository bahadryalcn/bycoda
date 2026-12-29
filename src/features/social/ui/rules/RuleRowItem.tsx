import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import type { DropdownMenuItem } from "../../../../shared/ui/DropdownMenu";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Switch } from "../../../../shared/ui/Switch";
import { Text } from "../../../../shared/ui/Text";
import { Timestamp } from "../../../../shared/ui/Timestamp";
import { MoreActions } from "../accounts/MoreActions";
import type { RuleFix, RuleRow } from "./ruleRows";

/** What the button beside a reason says. It is named after what it does. */
export function ruleFixLabel(fix: RuleFix): string {
  switch (fix.kind) {
    case "edit":
      return t("Edit rule");
    case "check":
      return t("Check now");
    case "find-people":
      return t("Find people");
    case "model":
      return t("Choose a model");
    case "account":
      return t("Open account");
    case "resume":
      return t("Resume");
    case "access":
      return t("Allow it");
    case "access-view":
      return t("Change access");
    case "let-send":
      return t("Let it send");
  }
}

export type RuleRowItemProps = {
  row: RuleRow;
  /** Names of the accounts it uses; absent for a rule that covers every account. */
  accountNames: readonly string[];
  /** Why nothing can be changed now. */
  disabledReason?: string;
  pending: boolean;
  /** The last change that failed on this row. */
  failure?: { title: string; details?: string };
  onOpen: () => void;
  onSetOn: (on: boolean) => void;
  onFix: (fix: RuleFix) => void;
  onEdit: () => void;
  onCheck?: () => void;
  onDelete: () => void;
};

/**
 * One rule: what it does, where, its last result, and one switch. A rule that is on but does
 * nothing says why, with the one button that solves it.
 */
export function RuleRowItem({
  row,
  accountNames,
  disabledReason,
  pending,
  failure,
  onOpen,
  onSetOn,
  onFix,
  onEdit,
  onCheck,
  onDelete,
}: RuleRowItemProps) {
  const locked = !!disabledReason || pending;
  const { reason, result } = row;
  const facts = [
    row.sentence,
    accountNames.length ? accountNames.join(", ") : row.fixed ? t("All accounts") : undefined,
    row.mode,
  ].filter(Boolean);
  const items: DropdownMenuItem[] = [
    ...(row.fixed || (row.kind === "collect" && reason?.fix?.kind === "find-people")
      ? []
      : [
          {
            kind: "item" as const,
            id: "edit",
            label: row.kind === "repeat" ? t("Open") : t("Edit"),
            disabled: !!disabledReason,
          },
        ]),
    ...(onCheck
      ? [{ kind: "item" as const, id: "check", label: t("Check now"), disabled: locked }]
      : []),
    ...(row.fixed
      ? []
      : [
          { kind: "sep" as const },
          {
            kind: "item" as const,
            id: "delete",
            label: t("Delete"),
            danger: true,
            disabled: locked,
          },
        ]),
  ];
  return (
    <li className="flex min-w-0 flex-col" data-rule={row.key}>
      <div className="flex min-w-0 items-center gap-(--space-2) pe-(--space-3)">
        <Button
          variant="item"
          padding={{ inline: "md", block: "sm" }}
          className="min-w-0 flex-1 text-start"
          onClick={onOpen}
        >
          <span className="flex min-w-0 flex-1 flex-col gap-(--space-1)">
            <Text as="span" size="secondary" weight="medium" truncate>
              {row.name}
            </Text>
            <Text as="span" size="caption" tone="muted" truncate>
              {facts.join(" · ")}
              {result ? (
                <>
                  {facts.length ? " · " : null}
                  {result.text}
                  {result.at ? (
                    <>
                      {" "}
                      <Timestamp value={result.at} format="relative" size="caption" tone="muted" />
                    </>
                  ) : null}
                </>
              ) : null}
            </Text>
          </span>
        </Button>
        <Switch
          compact
          aria-label={row.name}
          checked={row.enabled}
          disabled={locked}
          onCheckedChange={onSetOn}
        />
        {items.length ? (
          <MoreActions
            label={t("Actions for {p0}", { p0: row.name })}
            items={items}
            onPick={(id) => {
              if (id === "edit") onEdit();
              else if (id === "check") onCheck?.();
              else onDelete();
            }}
          />
        ) : (
          // Keeps the switches of all rows in one column.
          <span className="w-(--ui-control-height-sm) shrink-0" aria-hidden />
        )}
      </div>
      {reason ? (
        <div className="flex min-w-0 flex-wrap items-center gap-(--space-2) px-(--space-3) pb-(--space-2)">
          <Text as="p" size="caption" tone="warning" className="min-w-0">
            {reason.text}
          </Text>
          {reason.fix ? (
            <Button
              variant="secondary"
              size="sm"
              loading={pending}
              disabled={!!disabledReason}
              disabledReason={disabledReason}
              aria-label={`${ruleFixLabel(reason.fix)}: ${row.name}`}
              onClick={() => onFix(reason.fix!)}
            >
              {ruleFixLabel(reason.fix)}
            </Button>
          ) : null}
        </div>
      ) : null}
      {failure ? (
        <div className="px-(--space-3) pb-(--space-2)">
          <InlineError details={failure.details}>{failure.title}</InlineError>
        </div>
      ) : null}
    </li>
  );
}
