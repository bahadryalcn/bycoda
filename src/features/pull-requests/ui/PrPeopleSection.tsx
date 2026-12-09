import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type CSSProperties, type ReactNode } from "react";
import { labelColor } from "../../../shared/lib/colorUtils";
import { useT, type t as appT } from "../../../shared/i18n";
import {
  PULL_REQUEST_CONFIRM,
  type PullRequestDetail,
} from "../../../shared/model/host-contracts/pull-requests";
import { Badge, StatusGlyph, type BadgeTone } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { MessageSquare, Plus } from "../../../shared/ui/icons";
import { SearchableSelect, type SearchableSelectOption } from "../../../shared/ui/SearchableSelect";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { pullRequestErrorMessage } from "../model/prErrors";
import { pullRequestRefKey, pullRequestRequest } from "../model/pullRequestClient";
import { PULL_REQUEST_QUERY_ROOT, pullRequestKeys } from "../model/pullRequestQueries";

type Translate = typeof appT;
type Field = "reviewers" | "labels";
type Reviewer = PullRequestDetail["reviewers"][number];
type Label = PullRequestDetail["labels"][number];

type Chip = { id: string; label: string; icon?: ReactNode; tone: BadgeTone; state?: string };

/** The changes one picker selection makes: GitHub takes additions and removals separately. */
export function metadataChanges(
  current: readonly string[],
  next: readonly string[],
): { add: string[]; remove: string[] } {
  return {
    add: next.filter((value) => !current.includes(value)),
    remove: current.filter((value) => !next.includes(value)),
  };
}

function reviewerChip(reviewer: Reviewer, t: Translate): Chip {
  switch (reviewer.state) {
    case "approved":
      return {
        id: reviewer.login,
        label: reviewer.login,
        tone: "success",
        icon: <StatusGlyph status="done" />,
        state: t("Approved"),
      };
    case "changes-requested":
      return {
        id: reviewer.login,
        label: reviewer.login,
        tone: "danger",
        icon: <StatusGlyph status="failed" />,
        state: t("Changes requested"),
      };
    case "commented":
      return {
        id: reviewer.login,
        label: reviewer.login,
        tone: "neutral",
        icon: <MessageSquare strokeWidth={1.75} />,
        state: t("Commented"),
      };
    case "requested":
      return {
        id: reviewer.login,
        label: reviewer.login,
        tone: "neutral",
        icon: <StatusGlyph status="queued" />,
        state: t("Review requested"),
      };
    case "dismissed":
      return { id: reviewer.login, label: reviewer.login, tone: "neutral", state: t("Dismissed") };
  }
}

function colorDot(color: string): ReactNode {
  const value = labelColor(color);
  if (!value) return undefined;
  return (
    <span
      aria-hidden
      {...surfaceAttributes({ radius: "pill", variant: "user-color" }, "size-1.5 shrink-0")}
      style={{ "--surface-user-color": value } as CSSProperties}
    />
  );
}

function labelChip(label: Label): Chip {
  return { id: label.name, label: label.name, tone: "neutral", icon: colorDot(label.color) };
}

/**
 * Reviewers and labels as chips, each row with a `＋` picker of the repository's candidates.
 * Requested reviewers and labels can be removed; a reviewer who already reviewed stays, and
 * choosing them again requests a new review. Candidates load when a picker is first reached.
 */
export function PrPeopleSection({ cwd, detail }: { cwd: string; detail: PullRequestDetail }) {
  const t = useT();
  const editable = detail.viewer.canUpdate;
  return (
    <div
      className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1.5"
      data-pr-people
    >
      <MetadataRow
        cwd={cwd}
        detail={detail}
        field="reviewers"
        title={t("Reviewers")}
        addLabel={t("Add reviewer")}
        chips={detail.reviewers.map((reviewer) => reviewerChip(reviewer, t))}
        selected={detail.reviewers
          .filter((reviewer) => reviewer.state === "requested")
          .map((reviewer) => reviewer.login)}
        editable={editable && detail.capabilities.reviewers}
      />
      <MetadataRow
        cwd={cwd}
        detail={detail}
        field="labels"
        title={t("Labels")}
        addLabel={t("Add label")}
        chips={detail.labels.map(labelChip)}
        selected={detail.labels.map((label) => label.name)}
        editable={editable && detail.capabilities.labels}
      />
    </div>
  );
}

function MetadataRow({
  cwd,
  detail,
  field,
  title,
  addLabel,
  chips,
  selected,
  editable,
}: {
  cwd: string;
  detail: PullRequestDetail;
  field: Field;
  title: string;
  addLabel: string;
  chips: Chip[];
  /** The values the picker shows as chosen; removing one of them is offered on its chip. */
  selected: string[];
  editable: boolean;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const { ref } = detail;
  const [wanted, setWanted] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const candidates = useQuery({
    queryKey: [PULL_REQUEST_QUERY_ROOT, cwd, "candidates", pullRequestRefKey(ref), field] as const,
    queryFn: async (): Promise<SearchableSelectOption[]> => {
      if (field === "reviewers") {
        const result = await pullRequestRequest(cwd, "pullRequests.reviewers", {
          ref,
          op: "candidates",
        });
        return (result.candidates ?? []).map((candidate) => ({
          value: candidate.login,
          label: candidate.login,
          ...(candidate.kind === "team" ? { description: t("Team") } : {}),
        }));
      }
      const result = await pullRequestRequest(cwd, "pullRequests.labels", {
        ref,
        op: "candidates",
      });
      return (result.candidates ?? []).map((label) => ({
        value: label.name,
        label: label.name,
        icon: colorDot(label.color),
      }));
    },
    enabled: wanted && editable,
    staleTime: 5 * 60_000,
  });

  const change = async (next: string[]) => {
    const { add, remove } = metadataChanges(selected, next);
    if (pending || (add.length === 0 && remove.length === 0)) return;
    setPending(true);
    setError(null);
    const detailKey = pullRequestKeys.part(cwd, "detail", ref);
    try {
      for (const [op, values] of [
        ["add", add],
        ["remove", remove],
      ] as const) {
        if (values.length === 0) continue;
        if (field === "reviewers") {
          const result = await pullRequestRequest(cwd, "pullRequests.reviewers", {
            ref,
            op,
            values,
            confirm: PULL_REQUEST_CONFIRM.reviewers,
          });
          queryClient.setQueryData<PullRequestDetail>(detailKey, (current) =>
            current ? { ...current, reviewers: result.reviewers } : current,
          );
        } else {
          const result = await pullRequestRequest(cwd, "pullRequests.labels", {
            ref,
            op,
            values,
            confirm: PULL_REQUEST_CONFIRM.labels,
          });
          queryClient.setQueryData<PullRequestDetail>(detailKey, (current) =>
            current ? { ...current, labels: result.labels } : current,
          );
        }
      }
    } catch (cause) {
      setError(pullRequestErrorMessage(cause, t));
    } finally {
      setPending(false);
    }
  };

  // The chosen values stay pickable (and removable) even before the candidates arrive.
  const loaded = candidates.data ?? [];
  const options = [
    ...chips
      .filter((chip) => selected.includes(chip.id) && !loaded.some((o) => o.value === chip.id))
      .map((chip) => ({ value: chip.id, label: chip.label, icon: chip.icon })),
    ...loaded,
  ];

  return (
    <>
      <Text as="div" size="caption" tone="secondary" className="flex min-h-6 items-center">
        {title}
      </Text>
      <div className="flex min-w-0 flex-col gap-1" data-pr-metadata={field}>
        <div className="flex min-h-6 min-w-0 flex-wrap items-center gap-1">
          {chips.length === 0 ? (
            <Text size="caption" tone="secondary">
              {t("None")}
            </Text>
          ) : (
            chips.map((chip) => {
              const removable = editable && !pending && selected.includes(chip.id);
              return (
                <Badge
                  key={chip.id}
                  size="xs"
                  tone={chip.tone}
                  icon={chip.icon}
                  className="max-w-full"
                  {...(removable
                    ? {
                        onRemove: () => void change(selected.filter((value) => value !== chip.id)),
                        removeLabel: t("Remove {p0}", { p0: chip.label }),
                      }
                    : {})}
                >
                  <Text size="inherit" tone="inherit" truncate className="min-w-0">
                    {chip.label}
                  </Text>
                  {chip.state ? <span className="sr-only">, {chip.state}</span> : null}
                </Badge>
              );
            })
          )}
          {editable ? (
            <SearchableSelect
              multiple
              hideLabel
              label={addLabel}
              value={selected}
              options={options}
              disabled={pending}
              loading={candidates.isFetching}
              error={candidates.error ? pullRequestErrorMessage(candidates.error, t) : undefined}
              onRetry={() => void candidates.refetch()}
              searchPlaceholder={field === "reviewers" ? t("Search people") : t("Search labels")}
              noOptionsLabel={field === "reviewers" ? t("No reviewers to add") : t("No labels")}
              align="start"
              onChange={(next) => void change(next)}
              triggerProps={{ "aria-label": addLabel }}
              renderTrigger={({ props }) => (
                <Button
                  {...props}
                  variant="ghost"
                  size="sm"
                  iconOnly
                  label={addLabel}
                  loading={pending}
                  onPointerEnter={(event) => {
                    setWanted(true);
                    props.onPointerEnter(event);
                  }}
                  onFocus={(event) => {
                    setWanted(true);
                    props.onFocus(event);
                  }}
                  onClick={(event) => {
                    setWanted(true);
                    props.onClick(event);
                  }}
                >
                  <Plus className="icon-xs" strokeWidth={1.75} />
                </Button>
              )}
            />
          ) : null}
        </div>
        {error ? (
          <InlineError details={error}>{t("Could not update the pull request.")}</InlineError>
        ) : null}
      </div>
    </>
  );
}
