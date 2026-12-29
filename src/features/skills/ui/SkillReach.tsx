import { useQuery } from "@tanstack/react-query";
import type { SkillPolicy } from "../../../integrations/harness/core/skillPolicy";
import { t, useT } from "../../../shared/i18n";
import { HARNESS_TITLE, type HarnessId } from "../../../shared/model/harnessIdentity";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { Text } from "../../../shared/ui/Text";
import { loadHiddenPickerProviders } from "../../sessions/public/models";
import {
  loadSkillReach,
  skillReachGroups,
  skillReachProblem,
  type SkillReach,
} from "../model/skillReachState";

/** Read again after every switch, so the screen never shows how things were before it. */
export function useSkillReach(
  cwd: string,
  machineId: string | undefined,
  policy: SkillPolicy | undefined,
): SkillReach | undefined {
  return useQuery({
    queryKey: ["skill-reach", machineId, cwd, policy],
    queryFn: () => loadSkillReach(cwd, machineId),
    enabled: !!policy,
    // An older Host has no such command; the screen then says nothing instead of guessing.
    retry: false,
    refetchOnMount: "always",
  }).data;
}

const titles = (agents: readonly HarnessId[]) =>
  agents.map((agent) => HARNESS_TITLE[agent]).join(", ");

/** Which agents get a skill that is on, and how. */
export function SkillReachDetails({
  reach,
  name,
  scope,
  source,
}: {
  reach: SkillReach | undefined;
  name: string;
  scope?: string;
  source?: string;
}) {
  const t = useT();
  const hidden = loadHiddenPickerProviders();
  const groups = (skillReachGroups(reach, name) ?? [])
    .map((group) => ({ ...group, agents: group.agents.filter((id) => !hidden.includes(id)) }))
    .filter((group) => group.agents.length > 0);
  if (!groups.length) return null;
  const listedAgents = groups.find((group) => group.state === "listed")?.agents ?? [];
  // Grok personal `.grok` skills and Antigravity personal skills are only listed natively for the default login.
  const defaultAccountOnly =
    scope !== "project" &&
    (listedAgents.includes("antigravity") ||
      (listedAgents.includes("grok") && (!source || source === "grok")));
  const terms = {
    listed: t("Listed at start"),
    search: t("Found by name through Bycoda"),
    manual: t("Only when you name it"),
    missing: t("Did not arrive"),
    unsupported: t("Made for another agent"),
    off: t("Off in Settings"),
  };
  const list = (
    <DescriptionList
      size="sm"
      className="w-full min-w-0"
      aria-label={t("How agents get this skill")}
    >
      {groups.map((group) => (
        <DescriptionItem key={group.state} term={terms[group.state]}>
          {titles(group.agents)}
        </DescriptionItem>
      ))}
    </DescriptionList>
  );
  if (!defaultAccountOnly) return list;
  return (
    <div className="flex w-full min-w-0 flex-col gap-1">
      {list}
      <Text size="caption" tone="muted">
        {t("Personal-folder visibility assumes the default account.")}
      </Text>
    </div>
  );
}

/** Why a switch that is on does not deliver the skill, for the list row; null when it does. */
export function skillReachWarning(reach: SkillReach | undefined, name: string): string | null {
  const problem = skillReachProblem(reach, name);
  if (!problem) return null;
  return problem.state === "off"
    ? t("On here, but its feature is off in Settings. No agent gets it.")
    : t("On, but it did not arrive in the last session of {p0}.", { p0: titles(problem.agents) });
}
