import { Text } from "../../../shared/ui/Text";
import { LiveText } from "../../../shared/ui/LiveText";
import { useState } from "react";
import { revealPath } from "../../../platform/tauri/fs";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";

export type MoveRecoveryItem = {
  label?: string;
  recoveryPath: string;
  receiptPath: string;
  warning?: string | null;
};

export type CopyNotice = string | MoveRecoveryItem | readonly MoveRecoveryItem[];

export function MoveRecoveryNotice({ notice }: { notice: CopyNotice }) {
  const t = useT();
  const [errors, setErrors] = useState<Record<string, string>>({});
  if (typeof notice === "string")
    return (
      <Text as="p" size="caption" tone="secondary" className="px-2 py-1">
        <LiveText text={notice} />
      </Text>
    );
  const items: readonly MoveRecoveryItem[] = Array.isArray(notice)
    ? notice
    : [notice as MoveRecoveryItem];
  if (items.length === 0) return null;

  const reveal = (item: MoveRecoveryItem) => {
    setErrors((current) => {
      if (!(item.recoveryPath in current)) return current;
      const next = { ...current };
      delete next[item.recoveryPath];
      return next;
    });
    return revealPath(item.recoveryPath);
  };

  // The recovery and receipt paths stay out of the sidebar: each "Show" reveals its copy itself.
  return (
    <Text as="div" size="caption" tone="secondary" className="px-2 py-1">
      <p role="status">{t("Moved. Recovery copy kept")}</p>
      {items.map((item, index) => {
        const error = errors[item.recoveryPath];
        return (
          <div key={`${item.recoveryPath}-${index}`} className="flex flex-wrap items-center gap-1">
            {items.length > 1 && item.label ? <span>{item.label}</span> : null}
            <Button
              variant="link"
              aria-label={items.length > 1 && item.label ? `${t("Show")} ${item.label}` : undefined}
              onClick={() =>
                void reveal(item).catch((reason) =>
                  setErrors((current) => ({ ...current, [item.recoveryPath]: String(reason) })),
                )
              }
            >
              {t("Show")}
            </Button>
            {item.warning ? <InlineError details={item.warning} /> : null}
            {error ? (
              <InlineError details={error}>{t("Couldn’t show the recovery copy")}</InlineError>
            ) : null}
          </div>
        );
      })}
    </Text>
  );
}
