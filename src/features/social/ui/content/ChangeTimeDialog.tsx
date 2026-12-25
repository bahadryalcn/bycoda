import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { useMinuteNow } from "../../../../shared/hooks/useMinuteNow";
import { Button } from "../../../../shared/ui/Button";
import {
  DateTimePicker,
  isLocalDateTimeValue,
  parseLocalDateTime,
  toLocalDateTime,
} from "../../../../shared/ui/DateTimePicker";
import { Modal, ModalActions } from "../../../../shared/ui/Modal";

export type ChangeTimeDialogProps = {
  /** The post, shown above the title. */
  name: string;
  /** Current time; absent when the owner has to choose one. */
  at?: number;
  /** Why the owner is asked, for example a drop on a time that has passed. */
  reason?: string;
  onSubmit: (at: number) => void;
  onClose: () => void;
};

/** Asks for the new time of one planned post. The caller owns the move and its result. */
export function ChangeTimeDialog({ name, at, reason, onSubmit, onClose }: ChangeTimeDialogProps) {
  const now = useMinuteNow();
  const [value, setValue] = useState(() => (at === undefined ? "" : toLocalDateTime(new Date(at))));
  const chosen = parseLocalDateTime(value)?.getTime();
  const past = chosen !== undefined && chosen <= now;
  const unchanged = at !== undefined && value === toLocalDateTime(new Date(at));
  const blocked =
    !isLocalDateTimeValue(value, "datetime") || unchanged
      ? t("Choose another time.")
      : past
        ? t("Pick a time in the future.")
        : undefined;
  return (
    <Modal
      size="sm"
      title={t("Change time")}
      context={name}
      description={reason}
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
            disabledReason={blocked}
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
      <DateTimePicker
        label={t("Publish time")}
        required
        min={toLocalDateTime(new Date(now + 60_000))}
        value={value}
        error={past && !unchanged ? t("Pick a time in the future.") : undefined}
        onChange={setValue}
      />
    </Modal>
  );
}
