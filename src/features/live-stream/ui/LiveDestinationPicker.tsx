import { useId } from "react";
import { useT } from "../../../shared/i18n";
import {
  LIVE_STREAM_MAX_ACCOUNTS,
  type LiveStreamLiveAccount,
} from "../../../shared/model/host-contracts/live-stream";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { FieldGroup } from "../../../shared/ui/FieldGroup";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { Text } from "../../../shared/ui/Text";
import { CONFIGURED_OBS, groupAccounts, platformNames } from "../model/liveDestinations";

/** Choose several Social accounts, grouped by canvas, or the OBS server configured by hand. */
export function LiveDestinationPicker({
  accounts,
  selected,
  disabledReason,
  includeManual = true,
  onToggle,
}: {
  accounts: readonly LiveStreamLiveAccount[];
  selected: readonly string[];
  disabledReason?: string;
  /** Show the manual OBS option inline (when no connected accounts exist). */
  includeManual?: boolean;
  onToggle: (key: string) => void;
}) {
  const t = useT();
  const disabled = Boolean(disabledReason);
  const limitId = useId();
  const groups = groupAccounts(accounts);
  const atLimit =
    accounts.filter((entry) => selected.includes(entry.accountId)).length >=
    LIVE_STREAM_MAX_ACCOUNTS;
  const rows = (list: LiveStreamLiveAccount[]) =>
    list.map((entry) => (
      <Checkbox
        key={entry.accountId}
        size="body"
        label={`${platformNames[entry.platform]}, ${entry.label}`}
        checked={selected.includes(entry.accountId)}
        disabled={disabled || (atLimit && !selected.includes(entry.accountId))}
        aria-describedby={atLimit ? limitId : undefined}
        disabledReason={disabledReason}
        onChange={() => onToggle(entry.accountId)}
      />
    ));
  return (
    <FieldGroup legend={t("Stream to")} disabled={disabled}>
      {groups.horizontal.length > 0 ? (
        <FieldGroup
          legend={t("Horizontal")}
          description={t("Sent from the main OBS canvas.")}
          descriptionVisible
          gap="sm"
        >
          {rows(groups.horizontal)}
        </FieldGroup>
      ) : null}
      {groups.vertical.length > 0 ? (
        <FieldGroup
          legend={t("Vertical")}
          description={t("Sent from the Aitum Vertical canvas.")}
          descriptionVisible
          gap="sm"
        >
          {rows(groups.vertical)}
        </FieldGroup>
      ) : null}
      {atLimit ? (
        <InlineMessage id={limitId}>
          {t("You can stream to up to {p0} accounts.", { p0: LIVE_STREAM_MAX_ACCOUNTS })}
        </InlineMessage>
      ) : null}
      {includeManual ? (
        <FieldGroup legend={t("Manual")} gap="sm">
          <Checkbox
            size="body"
            label={t("Configured OBS server")}
            checked={selected.includes(CONFIGURED_OBS)}
            disabled={disabled}
            disabledReason={disabledReason}
            onChange={() => onToggle(CONFIGURED_OBS)}
          />
          <Text size="caption" tone="secondary">
            {t("Uses the server and key already set in OBS. Cannot be combined with accounts.")}
          </Text>
        </FieldGroup>
      ) : null}
    </FieldGroup>
  );
}
