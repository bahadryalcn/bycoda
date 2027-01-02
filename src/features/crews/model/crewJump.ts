import { t } from "../../../shared/i18n";
import { foldSearchText } from "../../../shared/lib/searchFold";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { isProjectLockedIn, type LockSnapshot } from "../../group-lock/public/lockState";
import type { ProjectCrews } from "./crewClient";
import {
  crewAttentionLabel,
  crewExecutionLabel,
  crewExecutionState,
  crewOpenAttention,
} from "./crewPresentation";
import { activeCrewRuns, crewRunTitle } from "./crewRoster";

export type CrewJumpGroupId = "actions" | "teams" | "runs" | "members";

export type CrewJumpAction =
  | { kind: "action"; id: "new-crew" | "new-member" | "view-work" }
  | { kind: "team"; definitionId: string; name: string }
  | { kind: "member"; agentId: string; name: string }
  | { kind: "run"; runId: string; definitionId: string };

export type CrewJumpItem = {
  id: string;
  group: CrewJumpGroupId;
  label: string;
  meta?: string;
  keywords: string;
  disabled?: boolean;
  action: CrewJumpAction;
};

export type CrewJumpGroup = {
  id: CrewJumpGroupId;
  items: CrewJumpItem[];
};

const GROUP_ORDER: readonly CrewJumpGroupId[] = ["actions", "teams", "runs", "members"];

function roleDisplay(role: string): string {
  switch (role) {
    case "coordinator":
      return t("Coordinator");
    case "reviewer":
      return t("Reviewer");
    case "advisor":
      return t("Advisor");
    default:
      return t("Specialist");
  }
}

/**
 * Builds the searchable Quick Jump items for the Crews Control Room.
 * Never includes project teams, library members, or runs when the project is locked.
 */
export function buildCrewJumpItems({
  cwd,
  lock,
  data,
}: {
  cwd: string;
  lock: LockSnapshot;
  data?: Pick<ProjectCrews, "definitions" | "agents" | "runs">;
}): CrewJumpItem[] {
  const locked = isProjectLockedIn(lock, cwd);
  const available = Boolean(data) && !locked;

  const actions: CrewJumpItem[] = [
    {
      id: "action:new-crew",
      group: "actions",
      label: t("New crew"),
      keywords: "create team crew new",
      disabled: !available,
      action: { kind: "action", id: "new-crew" },
    },
    {
      id: "action:new-member",
      group: "actions",
      label: t("New member"),
      keywords: "create agent member profile new",
      disabled: !available,
      action: { kind: "action", id: "new-member" },
    },
    {
      id: "action:view-work",
      group: "actions",
      label: t("View team work"),
      keywords: "board work tasks runs overview",
      action: { kind: "action", id: "view-work" },
    },
  ];

  if (!data || locked) return actions;

  const teams: CrewJumpItem[] = [...data.definitions]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((crew) => {
      const ongoing = activeCrewRuns(data.runs, crew.id).length;
      const memberText =
        crew.agents.length === 1
          ? t("{p0} member", { p0: 1 })
          : t("{p0} members", { p0: crew.agents.length });
      const meta =
        ongoing > 0 ? `${t("{p0} ongoing", { p0: ongoing })}, ${memberText}` : memberText;
      return {
        id: `team:${crew.id}`,
        group: "teams",
        label: crew.name,
        meta,
        keywords: [crew.name, ...crew.agents.map((agent) => agent.name)].join(" "),
        action: { kind: "team", definitionId: crew.id, name: crew.name },
      };
    });

  const runs: CrewJumpItem[] = [...data.runs]
    .sort(
      (a, b) =>
        Number(a.status === "finished") - Number(b.status === "finished") ||
        (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
    )
    .map((run) => {
      const title = crewRunTitle(run);
      const attention = crewOpenAttention(run);
      const status = attention
        ? crewAttentionLabel(attention)
        : crewExecutionLabel(crewExecutionState(run));
      return {
        id: `run:${run.id}`,
        group: "runs",
        label: title,
        meta: `${run.definition.name}, ${status}`,
        keywords: [
          title,
          run.id,
          run.definition.name,
          status,
          run.status,
          ...run.tasks.map((task) => task.title),
          ...run.definition.agents.map((agent) => agent.name),
        ].join(" "),
        action: { kind: "run", runId: run.id, definitionId: run.definition.id },
      };
    });

  const members: CrewJumpItem[] = [...data.agents]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((agent) => {
      const role = roleDisplay(agent.role);
      const meta = agent.handle ? `@${agent.handle}, ${role}` : role;
      return {
        id: `member:${agent.id}`,
        group: "members",
        label: agent.name,
        meta,
        keywords: [
          agent.name,
          agent.handle ?? "",
          agent.role,
          role,
          ...(agent.groups ?? []),
          agent.instructions,
        ].join(" "),
        action: { kind: "member", agentId: agent.id, name: agent.name },
      };
    });

  return [...actions, ...teams, ...runs, ...members];
}

/** Filters items by all whitespace-separated query terms and groups non-empty sections in order. */
export function filterCrewJumpGroups(
  items: readonly CrewJumpItem[],
  query: string,
): CrewJumpGroup[] {
  const terms = foldSearchText(query.trim()).split(/\s+/).filter(Boolean);
  const matches = (item: CrewJumpItem) => {
    if (terms.length === 0) return true;
    const haystack = foldSearchText(`${item.label}\n${item.meta ?? ""}\n${item.keywords}`);
    return terms.every((term) => haystack.includes(term));
  };

  return GROUP_ORDER.map((id) => ({
    id,
    items: items.filter((item) => item.group === id && matches(item)),
  })).filter((group) => group.items.length > 0);
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest("[data-crews-command-dialog]")) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement) return true;
  if (
    target instanceof HTMLInputElement &&
    !/^(button|checkbox|radio|submit|reset|range|color|file|image)$/.test(target.type)
  ) {
    return true;
  }
  const role = target.getAttribute("role");
  return role === "textbox" || role === "combobox";
}

/**
 * Whether a window keydown event should toggle the Crews Quick Jump modal (`Mod+K`).
 * Ignores handled events, IME composition, editable controls, and other active modals.
 */
export function shouldTriggerCrewsJumpShortcut(
  event: Pick<
    KeyboardEvent,
    "defaultPrevented" | "altKey" | "shiftKey" | "metaKey" | "ctrlKey" | "key" | "target"
  > &
    Partial<Pick<KeyboardEvent, "isComposing" | "keyCode">>,
  options: { dialogOpen: boolean; hasActiveModal: boolean },
): boolean {
  if (event.defaultPrevented || isImeComposition(event)) return false;
  if (event.altKey || event.shiftKey) return false;
  if (!(event.metaKey || event.ctrlKey)) return false;
  if (event.key.toLowerCase() !== "k") return false;
  if (!options.dialogOpen && options.hasActiveModal) return false;
  if (isEditableKeyboardTarget(event.target)) return false;
  return true;
}
