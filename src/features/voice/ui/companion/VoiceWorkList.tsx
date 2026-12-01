import { projectDisplayNameFrom, useProjectLabels } from "../../../projects/public/projectNames";
import { useTabGroupLogos } from "../../../projects/public/useTabGroupLogos";
import { ProjectOptionIcon } from "../../../projects/public/ProjectOptionIcon";
import {
  resolveTabGroupColor,
  resolveTabGroupMascot,
  useTabGroupColors,
  useTabGroupCustomColors,
  useTabGroupMascots,
} from "../../../workspace/public/tabGroups";
import { t, useLocale } from "../../../../shared/i18n";
import { projectKey, projectName } from "../../../../shared/lib/paths";
import { HARNESS_TITLE } from "../../../../shared/model/harnessIdentity";
import { Badge } from "../../../../shared/ui/Badge";
import { CollectionRow } from "../../../../shared/ui/CollectionRow";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { StatusText, type StatusTextTone } from "../../../../shared/ui/StatusText";
import { Timestamp } from "../../../../shared/ui/Timestamp";
import {
  groupVoiceWork,
  isOlderVoiceWork,
  uniqueVoiceWork,
  voiceWorkSessionTitle,
} from "../../model/voiceWorkGroups";
import { voiceWorkKind, type VoiceWorkEntry } from "../../model/voiceWorkLedger";

/** Tone and label of an entry: dispatch outcome first, then the observed progress. */
export function voiceWorkStatus(entry: VoiceWorkEntry): [StatusTextTone, string] {
  if (entry.status === "running") return ["running", t("Starting")];
  if (entry.status === "failed" || entry.progress === "failed") return ["failed", t("Failed")];
  if (entry.status === "uncertain") return ["needs-you", t("Unknown")];
  if (entry.progress === "waiting") return ["needs-you", t("Waiting on you")];
  if (entry.progress === "stalled") return ["needs-you", t("Stalled")];
  if (entry.progress === "working") return ["running", t("Working")];
  if (entry.progress === "finished") return ["done", t("Finished")];
  return ["idle", t("Started")];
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
  onOpenSession,
  now = Date.now,
}: {
  entries: readonly VoiceWorkEntry[];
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
  const mascots = useTabGroupMascots();
  if (!records.length) return null;
  const entries = uniqueVoiceWork(records);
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
      const seed = group.projectPath ? projectName(group.projectPath) : "";
      const key = group.projectPath ? projectKey(group.projectPath) : "";
      return (
        <div key={group.key || "none"} data-voice-work-group={key} className="grid min-w-0 gap-0.5">
          {group.projectPath ? (
            <SectionLabel
              as="h4"
              icon={
                <ProjectOptionIcon
                  project={key}
                  seed={seed}
                  logos={logos}
                  mascot={resolveTabGroupMascot(key, mascots)}
                  color={resolveTabGroupColor(key, colors, customColors, seed)}
                />
              }
            >
              {projectDisplayNameFrom(group.projectPath, labels)}
            </SectionLabel>
          ) : null}
          <ul className="grid min-w-0">
            {group.entries.map((entry) => {
              const [tone, label] = voiceWorkStatus(entry);
              const openable = entry.sessionIds.length > 0 && !!onOpenSession;
              const title = entryTitle(entry);
              return (
                <CollectionRow
                  as="li"
                  key={entry.id}
                  title={title.label}
                  secondary={
                    showHarness && title.harness ? (
                      <Badge size="xs">{HARNESS_TITLE[title.harness]}</Badge>
                    ) : undefined
                  }
                  trailing={
                    <span className="flex items-center gap-2">
                      <StatusText tone={tone}>{label}</StatusText>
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
                  }}
                  onOpen={openable ? () => onOpenSession?.(entry) : undefined}
                />
              );
            })}
          </ul>
        </div>
      );
    });

  return (
    <section aria-label={t("Work started by voice")} className="grid min-w-0 gap-1">
      <SectionLabel as="h3">{t("Work started by voice")}</SectionLabel>
      {groups(recent)}
      {older.length ? (
        <Disclosure variant="compact" summary={t("Show older ({p1})", { p1: older.length })}>
          {groups(older)}
        </Disclosure>
      ) : null}
    </section>
  );
}
