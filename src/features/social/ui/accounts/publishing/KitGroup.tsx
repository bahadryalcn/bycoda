import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { t } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { InlineError } from "../../../../../shared/ui/InlineError";
import { Plus } from "../../../../../shared/ui/icons";
import { Group, SettingsFeedback } from "../../../../../shared/ui/settings";
import { kitErrorText } from "../../content/useContentKit";

/** One list of publishing records: its rows, and one place for loading, empty and failed reads. */
export function KitGroup<T>({
  id,
  title,
  description,
  descriptionVisible,
  info,
  addLabel,
  onAdd,
  disabledReason,
  query,
  failureTitle,
  empty,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  descriptionVisible?: boolean;
  info?: string;
  addLabel: string;
  onAdd: () => void;
  /** Why records cannot be changed now; undefined while they can. */
  disabledReason?: string;
  query: UseQueryResult<T[]>;
  failureTitle: string;
  empty: string;
  children: (item: T) => ReactNode;
}) {
  const feedback = query.isError ? (
    <InlineError
      details={kitErrorText(query.error)}
      retry={{ onRetry: () => void query.refetch(), pending: query.isFetching }}
    >
      {failureTitle}
    </InlineError>
  ) : query.isPending ? (
    <SettingsFeedback state="loading">{t("Loading…")}</SettingsFeedback>
  ) : query.data.length ? null : (
    <SettingsFeedback state="empty" presentation="inset">
      {empty}
    </SettingsFeedback>
  );
  return (
    <Group
      id={id}
      title={title}
      description={description}
      descriptionVisible={descriptionVisible}
      info={info}
      action={
        <Button
          variant="secondary"
          size="sm"
          startIcon={<Plus className="icon-sm" aria-hidden />}
          disabled={!!disabledReason}
          disabledReason={disabledReason}
          onClick={onAdd}
        >
          {addLabel}
        </Button>
      }
      feedback={feedback}
    >
      {query.data?.map(children)}
    </Group>
  );
}
