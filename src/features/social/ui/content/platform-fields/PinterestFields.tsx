import { t } from "../../../../../shared/i18n";
import { FieldGroup } from "../../../../../shared/ui/FieldGroup";
import { InlineError, InlineMessage } from "../../../../../shared/ui/InlineError";
import { LoadingText } from "../../../../../shared/ui/LoadingText";
import { Select } from "../../../../../shared/ui/Select";
import { TextField } from "../../../../../shared/ui/TextField";
import { PINTEREST_TITLE_LIMIT } from "../../../../../integrations/social/adapters/pinterest";
import { AnswerField, MoreOptions } from "./OptionParts";
import type { PlatformFieldProps } from "./PlatformFields";

/** Pinterest: every Pin goes to one board, chosen from the boards the account really has. */
export function PinterestFields({ value, boards, disabled, onChange }: PlatformFieldProps) {
  const options = value.pinterest ?? { boardId: "" };
  const known = boards?.boards ?? [];
  // A saved board stays selected while the list loads, or when it is past the end of the list.
  const listed =
    !options.boardId || known.some((board) => board.id === options.boardId)
      ? known
      : [
          { id: options.boardId, name: options.boardName ?? options.boardId, secret: false },
          ...known,
        ];
  const change = (next: Partial<typeof options>) =>
    onChange({ ...value, pinterest: { ...options, ...next } });
  return (
    <FieldGroup legend={t("Pinterest")} hideLegend disabled={disabled}>
      <AnswerField field="board">
        <Select
          label={t("Board")}
          value={options.boardId}
          disabled={disabled || !listed.length}
          options={[
            { value: "", label: t("Choose a board"), disabled: true },
            ...listed.map((board) => ({
              value: board.id,
              label: board.secret ? t("{p0} (secret)", { p0: board.name }) : board.name,
            })),
          ]}
          onValueChange={(boardId) =>
            change({ boardId, boardName: listed.find((board) => board.id === boardId)?.name })
          }
        />
      </AnswerField>
      {boards?.loading && !known.length ? (
        <LoadingText delay={false}>{t("Loading your Pinterest boards…")}</LoadingText>
      ) : null}
      {boards?.error ? (
        <InlineError
          details={boards.error}
          retry={{ onRetry: boards.reload, pending: boards.loading }}
        >
          {t("Pinterest boards could not be loaded.")}
        </InlineError>
      ) : null}
      {boards && !boards.loading && !boards.error && !known.length ? (
        <InlineMessage tone="warning" live="off">
          {t("This account has no boards. Create one on Pinterest first.")}
        </InlineMessage>
      ) : null}
      {boards?.partial ? (
        <InlineMessage tone="info" live="off">
          {t("Only the first {p0} boards are listed.", { p0: known.length })}
        </InlineMessage>
      ) : null}
      <MoreOptions used={!!options.title}>
        <TextField
          label={t("Title (optional)")}
          maxLength={PINTEREST_TITLE_LIMIT}
          value={options.title ?? ""}
          onChange={(event) => change({ title: event.target.value })}
        />
      </MoreOptions>
    </FieldGroup>
  );
}
