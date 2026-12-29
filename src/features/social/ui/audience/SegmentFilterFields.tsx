import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { NumberField } from "../../../../shared/ui/NumberField";
import {
  SearchableSelect,
  type SearchableSelectOption,
} from "../../../../shared/ui/SearchableSelect";
import { TagInput } from "../../../../shared/ui/TagInput";
import { Text } from "../../../../shared/ui/Text";
import { TextField } from "../../../../shared/ui/TextField";
import { SOCIAL_PLATFORMS, SOCIAL_PLATFORM_NAMES, type SocialPlatform } from "../../model/social";
import type { AudienceFilter, InteractionKind, PersonStage } from "../../model/audience";
import { PlatformIcon } from "../common/PlatformIcon";
import {
  ALL_STAGES,
  filterSummary,
  interactionLabel,
  stageLabel,
  uniqueTags,
} from "./audienceModel";
import "./audience.css";

const SOURCE_KINDS: readonly InteractionKind[] = [
  "comment",
  "like",
  "share",
  "quote",
  "mention",
  "dm",
  "follower",
  "search",
  "reply",
  "import",
  "email",
];

/** Writes one filter field and drops it again when it is emptied, so an empty filter stays empty. */
export function withFilterField(filter: AudienceFilter, patch: AudienceFilter): AudienceFilter {
  const next: AudienceFilter = { ...filter, ...patch };
  for (const key of Object.keys(next) as (keyof AudienceFilter)[]) {
    const value = next[key];
    if (value === undefined || value === "" || (Array.isArray(value) && value.length === 0)) {
      delete next[key];
    }
  }
  return next;
}

/** How many of the optional conditions (tags, language, score, text) are set. */
function detailCount(filter: AudienceFilter, showQuery: boolean): number {
  return [
    filter.tags?.length,
    filter.language,
    filter.minScore !== undefined,
    showQuery ? filter.query : undefined,
  ].filter(Boolean).length;
}

/**
 * Conditions of a smart list or live table filter: compact multi-select pickers for platforms,
 * status and source first, and the less common conditions behind one "More options" disclosure.
 */
export function SegmentFilterFields({
  value,
  onChange,
  connectedPlatforms = [],
  showQuery = true,
  disabled,
}: {
  value: AudienceFilter;
  onChange: (filter: AudienceFilter) => void;
  /** Connected platforms appear first; other platforms sit behind a toggle when any are connected. */
  connectedPlatforms?: readonly SocialPlatform[];
  /** Hide the text-contains field inside the toolbar filter popover where Search is adjacent. */
  showQuery?: boolean;
  disabled?: boolean;
}) {
  const connected = new Set(connectedPlatforms);
  const selectedPlatforms = new Set(value.platforms ?? []);
  const hasConnectedScope = connected.size > 0 && connected.size < SOCIAL_PLATFORMS.length;
  const hasNonConnectedSelected = [...selectedPlatforms].some(
    (platform) => !connected.has(platform),
  );
  const [showAllPlatforms, setShowAllPlatforms] = useState(hasNonConnectedSelected);
  const summary = filterSummary(value);
  const extra = detailCount(value, showQuery);

  const visiblePlatforms =
    !hasConnectedScope || showAllPlatforms
      ? [
          ...SOCIAL_PLATFORMS.filter((platform) => connected.has(platform)),
          ...SOCIAL_PLATFORMS.filter((platform) => !connected.has(platform)),
        ]
      : SOCIAL_PLATFORMS.filter(
          (platform) => connected.has(platform) || selectedPlatforms.has(platform),
        );

  const platformOptions: SearchableSelectOption[] = visiblePlatforms.map((platform) => ({
    value: platform,
    label: SOCIAL_PLATFORM_NAMES[platform],
    icon: <PlatformIcon platform={platform} />,
    ...(hasConnectedScope && showAllPlatforms
      ? { group: connected.has(platform) ? t("Your accounts") : t("Other platforms") }
      : {}),
  }));

  const stageOptions: SearchableSelectOption[] = ALL_STAGES.map((stage) => ({
    value: stage,
    label: stageLabel(stage),
  }));

  const sourceOptions: SearchableSelectOption[] = SOURCE_KINDS.map((kind) => ({
    value: kind,
    label: interactionLabel(kind),
  }));

  return (
    <div className="audience-stack">
      {summary.length ? (
        <Text as="p" size="caption" tone="secondary" className="audience-muted">
          {t("People who match all of: {p0}.", { p0: summary.join("; ") })}
        </Text>
      ) : null}
      <div className="audience-pair">
        <SearchableSelect
          multiple
          label={t("Accounts on")}
          placeholder={t("Any account")}
          value={value.platforms ?? []}
          options={platformOptions}
          disabled={disabled}
          onChange={(platforms) =>
            onChange(withFilterField(value, { platforms: platforms as SocialPlatform[] }))
          }
          footer={
            hasConnectedScope ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowAllPlatforms((shown) => !shown)}
              >
                {showAllPlatforms ? t("Connected accounts only") : t("All platforms")}
              </Button>
            ) : undefined
          }
        />
        <SearchableSelect
          multiple
          label={t("Status")}
          placeholder={t("Any status")}
          value={value.stages ?? []}
          options={stageOptions}
          disabled={disabled}
          onChange={(stages) =>
            onChange(withFilterField(value, { stages: stages as PersonStage[] }))
          }
        />
      </div>
      <SearchableSelect
        multiple
        label={t("Came in through")}
        placeholder={t("Any source")}
        value={value.sources ?? []}
        options={sourceOptions}
        disabled={disabled}
        onChange={(sources) =>
          onChange(withFilterField(value, { sources: sources as InteractionKind[] }))
        }
      />
      <Disclosure summary={t("More options")} count={extra || undefined} defaultOpen={extra > 0}>
        <div className="audience-stack">
          <TagInput
            label={t("Has all of these tags")}
            placeholder={t("Add a tag")}
            value={value.tags ?? []}
            inputProps={{ disabled }}
            normalize={(values) => uniqueTags(values).slice(0, 40)}
            onValueChange={(tags) => onChange(withFilterField(value, { tags: uniqueTags(tags) }))}
          />
          <div className="audience-pair">
            <TextField
              label={t("Language")}
              placeholder={t("For example en or tr")}
              value={value.language ?? ""}
              disabled={disabled}
              onChange={(event) =>
                onChange(withFilterField(value, { language: event.target.value.trim() }))
              }
            />
            <NumberField
              label={t("Minimum interest score")}
              min={0}
              max={100}
              value={value.minScore === undefined ? "" : String(value.minScore)}
              disabled={disabled}
              onChange={(event) => {
                const parsed = event.target.value === "" ? undefined : Number(event.target.value);
                onChange(
                  withFilterField(value, {
                    minScore: parsed === undefined || Number.isNaN(parsed) ? undefined : parsed,
                  }),
                );
              }}
            />
          </div>
          {showQuery ? (
            <TextField
              label={t("Name or text contains")}
              value={value.query ?? ""}
              disabled={disabled}
              onChange={(event) => onChange(withFilterField(value, { query: event.target.value }))}
            />
          ) : null}
        </div>
      </Disclosure>
    </div>
  );
}
