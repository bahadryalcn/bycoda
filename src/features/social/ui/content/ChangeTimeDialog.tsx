import { useId, useState } from "react";
import { formatDate, t } from "../../../../shared/i18n";
import { useMinuteNow } from "../../../../shared/hooks/useMinuteNow";
import { Button } from "../../../../shared/ui/Button";
import {
  DateTimePicker,
  isLocalDateTimeValue,
  parseLocalDateTime,
  toLocalDateTime,
} from "../../../../shared/ui/DateTimePicker";
import { Text } from "../../../../shared/ui/Text";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../../shared/ui/Modal";

export type ChangeTimeDialogProps = {
  /** The post, shown above the title. */
  name: string;
  targets: { name: string; at: number }[];
  /** Current time; absent when the owner has to choose one. */
  at?: number;
  proposedAt?: number;
  /** Why the owner is asked, for example a drop on a time that has passed. */
  reason?: string;
  onSubmit: (at: number) => void;
  onClose: () => void;
};

/** Asks for the new time of one planned post. The caller owns the move and its result. */
export function ChangeTimeDialog({
  name,
  at,
  proposedAt,
  reason,
  targets,
  onSubmit,
  onClose,
}: ChangeTimeDialogProps) {
  const now = useMinuteNow();
  const [value, setValue] = useState(() =>
    at === undefined ? "" : toLocalDateTime(new Date(proposedAt ?? at)),
  );
  const chosen = parseLocalDateTime(value)?.getTime();
  const past = chosen !== undefined && chosen <= now;
  const unchanged = at !== undefined && value === toLocalDateTime(new Date(at));
  const hint = useId();
  const blocked =
    unchanged && reason
      ? reason
      : past
        ? t("Pick a time in the future.")
        : !isLocalDateTimeValue(value, "datetime") || unchanged
          ? t("Choose another time.")
          : undefined;
  return (
    <Modal
      size="sm"
      title={t("Change time")}
      context={name}
      initialFocus='button[aria-haspopup="dialog"]'
      onClose={onClose}
      footer={
        <ModalActions>
          <Button variant="ghost" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={!!blocked}
            aria-describedby={blocked ? hint : undefined}
            onClick={() => {
              if (chosen === undefined || blocked) return;
              onSubmit(chosen);
              onClose();
            }}
          >
            {t("Change time")}
          </Button>
        </ModalActions>
      }
    >
      <div className="flex min-w-0 flex-col gap-3">
        {targets.map((target, index) => (
          <Text key={index} size="secondary" wrap="anywhere">
            {target.name} ·{" "}
            {target.at
              ? formatDate(target.at, {
                  day: "numeric",
                  month: "short",
                  hour: "2-digit",
                  minute: "2-digit",
                })
              : t("Unscheduled")}
          </Text>
        ))}
        {new Set(targets.map((target) => target.at)).size > 1 ? (
          <InlineMessage tone="warning" live="off">
            {t("These accounts will move to the same time.")}
          </InlineMessage>
        ) : null}
        <DateTimePicker
          label={t("Publish time (local)")}
          required
          min={toLocalDateTime(new Date(now + 60_000))}
          value={value}
          onChange={setValue}
        />
        {blocked ? (
          <Text id={hint} size="caption" tone="secondary">
            {blocked}
          </Text>
        ) : null}
      </div>
    </Modal>
  );
}
