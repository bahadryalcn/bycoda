import { projectDisplayNameFrom, useProjectLabels } from "../../../projects/public/projectNames";
import { useTabGroupLogos } from "../../../projects/public/useTabGroupLogos";
import { ProjectOptionIcon } from "../../../projects/public/ProjectOptionIcon";
import {
  resolveExplicitTabGroupColor,
  useTabGroupColors,
  useTabGroupCustomColors,
} from "../../../workspace/public/tabGroups";
import { formatNumber, t, useLocale } from "../../../../shared/i18n";
import { projectKey } from "../../../../shared/lib/paths";
import { HARNESS_TITLE } from "../../../../shared/model/harnessIdentity";
import type { AssistantJob } from "../../../../shared/model/host-contracts/assistant";
import { jobStatusLabel } from "../../../assistant/ui/room/assistantRoomHelpers";
import { Badge } from "../../../../shared/ui/Badge";
import { CollectionRow } from "../../../../shared/ui/CollectionRow";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { Progress } from "../../../../shared/ui/Progress";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { StatusText, type StatusTextTone } from "../../../../shared/ui/StatusText";
import { Timestamp } from "../../../../shared/ui/Timestamp";
import { Text } from "../../../../shared/ui/Text";
import {
  groupVoiceWork,
  isOlderVoiceWork,
  uniqueVoiceWork,
  voiceWorkSessionTitle,
} from "../../model/voiceWorkGroups";
import { voiceWorkKind, type VoiceWorkEntry } from "../../model/voiceWorkLedger";

/** Tone and label of an entry: dispatch outcome first, then the observed progress. */
export function voiceWorkStatus(
  entry: VoiceWorkEntry,
  jobs?: ReadonlyMap<string, AssistantJob>,
): [StatusTextTone, string] {
  if (entry.status === "running") return ["running", t("Starting")];
  if (entry.status === "failed") return ["failed", t("Failed")];
  if (entry.status === "uncertain") return ["needs-you", t("Unknown")];
  const job = linkedJobs(entry, jobs).sort((a, b) => jobPriority(b) - jobPriority(a))[0];
  if (job) {
    const tone = jobTones[job.status];
    return [tone, jobStatusLabel(job)];
  }
  if (entry.progress === "failed") return ["failed", t("Failed")];
  if (entry.progress === "waiting") return ["needs-you", t("Waiting on you")];
  if (entry.progress === "stalled") return ["needs-you", t("Stalled")];
  if (entry.progress === "working") return ["running", t("Working")];
  if (entry.progress === "finished") return ["done", t("Finished")];
  return ["idle", t("Started")];
}

const jobTones: Record<AssistantJob["status"], StatusTextTone> = {
  queued: "running",
  planning: "running",
  running: "running",
  stalled: "needs-you",
  waiting: "needs-you",
  paused: "needs-you",
  done: "done",
  failed: "failed",
  cancelled: "idle",
};

function jobPriority(job: AssistantJob) {
  const tone = jobTones[job.status];
  return tone === "needs-you" ? 3 : tone === "running" ? 2 : tone === "failed" ? 1 : 0;
}

function linkedJobs(entry: VoiceWorkEntry, jobs?: ReadonlyMap<string, AssistantJob>) {
  return entry.jobIds.flatMap((id) => {
    const job = jobs?.get(id);
    return job ? [job] : [];
  });
}

/** The row title: a fixed label for a created project (its header names it), else the session or job title, else what the owner asked. */
function entryTitle(entry: VoiceWorkEntry) {
  const kind = voiceWorkKind(entry);
  if (kind === "project") return { label: t("Project created") };
  if (entry.title) return voiceWorkSessionTitle(entry.title);
  if (entry.request) return { label: entry.request };
  return { label: kind === "job" ? t("Assistant task") : t("Voice request") };
}

/**
 * Work the voice assistant started, grouped by project, newest first: one row per piece of work
 * with its title, status and age. Reads and navigation never appear. A row with a session opens
 * it; finished work from more than six hours ago sits behind "Show older"; the section is absent
 * while the ledger is empty.
 */
export function VoiceWorkList({
  entries: records,
  jobs,
  onOpenSession,
  now = Date.now,
}: {
  entries: readonly VoiceWorkEntry[];
  jobs?: ReadonlyMap<string, AssistantJob>;
  /** Opens the entry's session; without it rows are not actionable. */
  onOpenSession?: (entry: VoiceWorkEntry) => void;
  /** Clock for the "older" cut, injectable for tests. */
  now?: () => number;
}) {
  useLocale();
  const labels = useProjectLabels();
  const logos = useTabGroupLogos();
  const colors = useTabGroupColors();
  const customColors = useTabGroupCustomColors();
  if (!records.length) return null;
  // Room rows have already been split by job after grouping repeated session calls.
  const entries = jobs ? records : uniqueVoiceWork(records);
  const at = now();
  const recent = entries.filter((entry) => !isOlderVoiceWork(entry, at));
  const older = entries.filter((entry) => isOlderVoiceWork(entry, at));
  // The harness badge only tells sessions apart when more than one harness is in the list.
  const harnesses = new Set(
    entries.flatMap((entry) =>
      entry.title ? (voiceWorkSessionTitle(entry.title).harness ?? []) : [],
    ),
  );
  const showHarness = harnesses.size > 1;

  const groups = (list: readonly VoiceWorkEntry[]) =>
    groupVoiceWork(list).map((group) => {
      const displayName = group.projectPath
        ? projectDisplayNameFrom(group.projectPath, labels)
        : "";
      const key = group.projectPath ? projectKey(group.projectPath) : "";
      return (
        <div key={group.key || "none"} data-voice-work-group={key} className="grid min-w-0 gap-0.5">
          {group.projectPath ? (
            <SectionLabel
              as="h4"
              icon={
                <ProjectOptionIcon
                  project={key}
                  seed={displayName}
                  logos={logos}
                  color={resolveExplicitTabGroupColor(key, colors, customColors)}
                />
              }
            >
              {displayName}
            </SectionLabel>
          ) : null}
          <ul className="grid min-w-0">
            {group.entries.map((entry) => {
              const [tone, label] = voiceWorkStatus(entry, jobs);
              const openable = entry.sessionIds.length > 0 && !!onOpenSession;
              const title = entryTitle(entry);
              const tracked = linkedJobs(entry, jobs);
              return (
                <li key={entry.id} className="grid min-w-0 gap-1 pb-1">
                  <CollectionRow
                    title={title.label}
                    secondary={
                      showHarness && title.harness ? (
                        <Badge size="xs">{HARNESS_TITLE[title.harness]}</Badge>
                      ) : undefined
                    }
                    trailing={
                      <span className="flex items-center gap-2">
                        {!tracked.length && <StatusText tone={tone}>{label}</StatusText>}
                        <Timestamp
                          value={entry.startedAt}
                          format="relative"
                          relativeStyle="narrow"
                          size="caption"
                          tone="secondary"
                        />
                      </span>
                    }
                    primary={{
                      disabled: !openable,
                      "data-voice-work-id": entry.id,
                      "aria-label": tracked.length ? `${title.label} · ${label}` : undefined,
                    }}
                    onOpen={openable ? () => onOpenSession?.(entry) : undefined}
                  />
                  {tracked.map(({ id, title, progress }) => {
                    const count = `${formatNumber(progress.done)} / ${formatNumber(progress.total)}`;
                    return (
                      <div key={id} className="grid min-w-0 gap-1 px-3 pb-1">
                        <div className="flex flex-wrap items-center justify-between gap-x-2">
                          <StatusText tone={tone}>{label}</StatusText>
                          {progress.total > 0 && (
                            <Text size="caption" tone="secondary" className="tabular-nums">
                              {count}
                            </Text>
                          )}
                        </div>
                        {progress.total > 0 && (
                          <Progress
                            compact
                            aria-label={title}
                            value={progress.done}
                            max={progress.total}
                            tone={
                              tone === "needs-you"
                                ? "warning"
                                : tone === "running"
                                  ? "accent"
                                  : "neutral"
                            }
                            valueLabel={count}
                          />
                        )}
                      </div>
                    );
                  })}
                </li>
              );
            })}
          </ul>
        </div>
      );
    });

  const heading = records.some((entry) => entry.id.startsWith("room:"))
    ? t("Work")
    : t("Work started by voice");
  return (
    <section aria-label={heading} className="grid min-w-0 gap-1">
      <SectionLabel as="h3">{heading}</SectionLabel>
      {groups(recent)}
      {older.length ? (
        <Disclosure variant="compact" summary={t("Show older ({p1})", { p1: older.length })}>
          {groups(older)}
        </Disclosure>
      ) : null}
    </section>
  );
}
