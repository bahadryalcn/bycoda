import { formatNumber, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { Plus } from "../../../../shared/ui/icons";
import { NumberField } from "../../../../shared/ui/NumberField";
import { Select } from "../../../../shared/ui/Select";
import { Switch } from "../../../../shared/ui/Switch";
import { TextareaField } from "../../../../shared/ui/TextareaField";
import { TextField } from "../../../../shared/ui/TextField";
import type { OutreachChannel } from "../../model/outreach";
import { SOCIAL_PLATFORM_NAMES } from "../../model/social";
import { channelLabel } from "../audience/audienceModel";
import { PlatformIcon } from "../common/PlatformIcon";
import { FieldPair } from "./RuleDialog";
import {
  MAX_DELAY_HOURS,
  MAX_OTHER_VERSIONS,
  type SeriesSender,
  type SeriesStepDraft,
} from "./seriesSteps";

/** One message of a series: who sends it, when, and the text. */
export function SeriesStepFields({
  index,
  step,
  senders,
  saving,
  onChange,
  onRemove,
}: {
  index: number;
  step: SeriesStepDraft;
  senders: readonly SeriesSender[];
  saving: boolean;
  onChange: (step: SeriesStepDraft) => void;
  /** Absent for the only message. */
  onRemove?: () => void;
}) {
  const sender = senders.find((item) => item.id === step.accountId);
  // A saved message can hold a way its account no longer has; it is named, and cannot be chosen.
  const lost = !!sender && !sender.channels.includes(step.channel);
  const change = (patch: Partial<SeriesStepDraft>) => onChange({ ...step, ...patch });
  return (
    <FieldGroup
      legend={t("Message {p0} (step)", { p0: formatNumber(index + 1) })}
      variant="card"
      disabled={saving}
    >
      <div className="flex min-w-0 flex-col gap-(--space-3)">
        <FieldPair>
          <Select
            label={t("Send from")}
            value={step.accountId}
            disabled={saving}
            options={[
              ...(sender ? [] : [{ value: step.accountId, label: t("Choose an account") }]),
              ...senders.map((item) => ({
                value: item.id,
                label: t("{p0} ({p1})", {
                  p0: item.name,
                  p1: item.platform ? SOCIAL_PLATFORM_NAMES[item.platform] : t("Email"),
                }),
                icon: item.platform ? <PlatformIcon platform={item.platform} /> : undefined,
                disabled: !!item.issue,
                disabledReason: item.issue,
              })),
            ]}
            onValueChange={(accountId) => {
              const next = senders.find((item) => item.id === accountId);
              if (!next) return;
              change({
                accountId,
                channel: next.channels.includes(step.channel) ? step.channel : next.channels[0],
              });
            }}
          />
          {sender && (lost || sender.channels.length > 1) ? (
            <Select
              label={t("As")}
              value={step.channel}
              disabled={saving}
              options={[
                ...(lost
                  ? [
                      {
                        value: step.channel,
                        label: channelLabel(step.channel),
                        disabled: true,
                        disabledReason: t("{p0} cannot send it this way.", { p0: sender.name }),
                      },
                    ]
                  : []),
                ...sender.channels.map((channel) => ({
                  value: channel,
                  label: channelLabel(channel),
                })),
              ]}
              onValueChange={(channel) => change({ channel: channel as OutreachChannel })}
            />
          ) : null}
          <NumberField
            label={
              index
                ? t("Hours after the message before")
                : t("Hours after the person joins the list")
            }
            min={0}
            max={MAX_DELAY_HOURS}
            value={step.delayHours}
            disabled={saving}
            onChange={(event) => change({ delayHours: event.target.value })}
          />
        </FieldPair>
        {step.channel === "email" ? (
          <TextField
            label={t("Subject")}
            value={step.subject}
            maxLength={300}
            disabled={saving}
            onChange={(event) => change({ subject: event.target.value })}
          />
        ) : null}
        <TextareaField
          label={t("Text")}
          description={t("{p0} becomes the person's name.", { p0: "{name}" })}
          value={step.text}
          minRows={3}
          maxRows={8}
          maxLength={3500}
          disabled={saving}
          onChange={(event) => change({ text: event.target.value })}
        />
        {step.variants.map((variant, position) => (
          <div key={variant.id} className="flex min-w-0 items-end gap-(--space-2)">
            <div className="min-w-0 flex-1">
              <TextareaField
                label={t("Version {p0}", { p0: formatNumber(position + 2) })}
                value={variant.text}
                minRows={2}
                maxRows={8}
                maxLength={3500}
                disabled={saving}
                onChange={(event) =>
                  change({
                    variants: step.variants.map((item) =>
                      item.id === variant.id ? { ...item, text: event.target.value } : item,
                    ),
                  })
                }
              />
            </div>
            <Button
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={() =>
                change({ variants: step.variants.filter((item) => item.id !== variant.id) })
              }
            >
              {t("Remove")}
            </Button>
          </div>
        ))}
        <div className="flex min-w-0 flex-wrap items-center gap-(--space-2)">
          <Switch
            label={t("AI adapts it to each person")}
            checked={step.personalize}
            disabled={saving}
            onCheckedChange={(personalize) => change({ personalize })}
          />
          <span className="ms-auto inline-flex flex-wrap items-center gap-(--space-1)">
            {step.variants.length < MAX_OTHER_VERSIONS ? (
              <Button
                variant="ghost"
                size="sm"
                startIcon={<Plus className="icon-sm" aria-hidden />}
                disabled={saving}
                onClick={() =>
                  change({ variants: [...step.variants, { id: crypto.randomUUID(), text: "" }] })
                }
              >
                {t("Add another version")}
              </Button>
            ) : null}
            {onRemove ? (
              <Button variant="ghost" size="sm" tone="danger" disabled={saving} onClick={onRemove}>
                {t("Remove message")}
              </Button>
            ) : null}
          </span>
        </div>
      </div>
    </FieldGroup>
  );
}
