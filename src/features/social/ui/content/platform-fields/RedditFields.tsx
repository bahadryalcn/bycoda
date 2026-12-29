import { t } from "../../../../../shared/i18n";
import { FieldGroup } from "../../../../../shared/ui/FieldGroup";
import { TextField } from "../../../../../shared/ui/TextField";
import { AnswerField, MoreOptions } from "./OptionParts";
import type { PlatformFieldProps } from "./PlatformFields";
import { REDDIT_TITLE_LIMIT } from "../../../../../integrations/social/adapters/reddit-rules";

/** Reddit: exactly one subreddit per post. Each subreddit has its own rules. */
export function RedditFields({ account, value, disabled, onChange }: PlatformFieldProps) {
  const options = value.reddit ?? { subreddit: "", flair: "" };
  return (
    <FieldGroup legend={t("Reddit")} hideLegend disabled={disabled}>
      <AnswerField field="title">
        <TextField
          label={t("Title")}
          required
          maxLength={REDDIT_TITLE_LIMIT}
          value={options.title ?? ""}
          onChange={(event) =>
            onChange({ ...value, reddit: { ...options, title: event.target.value } })
          }
        />
      </AnswerField>
      <AnswerField field="community">
        <TextField
          label={account.connection === "browser" ? t("Community or profile") : t("Subreddit")}
          required
          value={
            account.connection === "browser"
              ? options.subreddit.replace(/^u_/i, "u/")
              : options.subreddit
          }
          onChange={(event) =>
            onChange({
              ...value,
              reddit: {
                ...options,
                subreddit: event.target.value.replace(/^r\//i, "").replace(/^u\//i, "u_"),
              },
            })
          }
        />
      </AnswerField>
      <MoreOptions used={!!options.flair}>
        <TextField
          label={t("Flair (optional)")}
          value={options.flair}
          onChange={(event) =>
            onChange({ ...value, reddit: { ...options, flair: event.target.value } })
          }
        />
      </MoreOptions>
    </FieldGroup>
  );
}
