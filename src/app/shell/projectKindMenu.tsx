import { withRoomPrivacyMutation } from "../../features/group-lock/model/roomPrivacyProjection";
import { t } from "../../shared/i18n";
import { Briefcase, CircleDashed, UserRound } from "../../shared/ui/icons";
import { toast } from "../../shared/ui/ToastRegion";
import type { ModelRoutingScope } from "../../shared/model/host-contracts/model-routing";
import {
  inheritedGroupKind,
  inheritedProjectKind,
  projectKind,
  setProjectKind,
} from "../../features/projects/model/projectKinds";
import { updateProjectGroup, type ProjectGroup } from "../../features/projects/model/projectGroups";
import type { TabGroupMenuExtraItem } from "../../features/workspace/ui/TabGroupMenu";

const GROUP_PREFIX = "group-kind:";
const PROJECT_PREFIX = "project-kind:";

const kindLabel = (kind: ModelRoutingScope) => (kind === "work" ? t("Work") : t("Personal"));

function tagSubmenu(
  prefix: string,
  current: ModelRoutingScope | undefined,
  inherited: ModelRoutingScope | undefined,
): TabGroupMenuExtraItem {
  const effective = current ?? inherited;
  const item = (kind: ModelRoutingScope | "none") => ({
    kind: "item" as const,
    id: `${prefix}${kind}`,
    icon:
      kind === "personal" ? (
        <UserRound className="icon-sm" strokeWidth={1.5} />
      ) : kind === "work" ? (
        <Briefcase className="icon-sm" strokeWidth={1.5} />
      ) : (
        <CircleDashed className="icon-sm" strokeWidth={1.5} />
      ),
    // An inheriting item is not untagged, so this choice names the tag that applies.
    label:
      kind !== "none"
        ? kindLabel(kind)
        : inherited
          ? t("Inherited: {p0}", { p0: kindLabel(inherited) })
          : t("No tag"),
    checked: (current ?? "none") === kind,
  });
  return {
    id: `${prefix}tag`,
    label: t("Tag"),
    value: effective ? kindLabel(effective) : t("No tag"),
    icon: effective === "personal" ? UserRound : Briefcase,
    submenu: [item("personal"), item("work"), item("none")],
  };
}

/** The Personal / Work tag of a group or workspace, which everything in it inherits. */
export function groupKindItem(group: ProjectGroup): TabGroupMenuExtraItem {
  return tagSubmenu(GROUP_PREFIX, group.kind, inheritedGroupKind(group.id));
}

/** The project menu's tag; without its own, it shows the workspace or group tag that applies. */
export function projectKindItem(path: string): TabGroupMenuExtraItem {
  return tagSubmenu(PROJECT_PREFIX, projectKind(path), inheritedProjectKind(path));
}

function parseKind(rest: string): ModelRoutingScope | undefined | null {
  return rest === "personal" || rest === "work" ? rest : rest === "none" ? undefined : null;
}

const kindNotSaved = (error?: unknown) => {
  console.warn("Tag was not saved", error);
  toast.show({ tone: "warning", message: t("Could not save changes") });
};

/** Handles a tag pick; returns false when the action is not a tag action. */
export function pickKindAction(action: string, target: { group?: string; path?: string }): boolean {
  const scope = action.startsWith(GROUP_PREFIX) ? GROUP_PREFIX : PROJECT_PREFIX;
  if (!action.startsWith(scope)) return false;
  const kind = parseKind(action.slice(scope.length));
  if (kind === null) return false;
  if (scope === GROUP_PREFIX && target.group)
    void withRoomPrivacyMutation(() =>
      updateProjectGroup(target.group!, (group) => ({ ...group, kind })),
    ).catch(kindNotSaved);
  else if (target.path && !setProjectKind(target.path, kind)) kindNotSaved();
  return true;
}
