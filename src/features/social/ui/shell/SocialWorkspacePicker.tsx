import { getLocale, t } from "../../../../shared/i18n";
import { Folder, Laptop } from "../../../../shared/ui/icons";
import { SearchableSelect } from "../../../../shared/ui/SearchableSelect";
import { isLocalSyncMachine } from "../../../connections/public/localSync";
import type { HostProject, RemoteMachine } from "../../../connections/public/protocol";
import { parseWorkspaceValue, workspaceValue, type WorkspaceChoice } from "./workspaceSelection";

/** The project filter of every section, and the computer when there is more than one. */
export function SocialWorkspacePicker({
  machines,
  machineId,
  projects,
  projectId,
  onChange,
}: {
  machines: RemoteMachine[];
  machineId: string;
  projects: HostProject[];
  projectId?: string;
  onChange: (choice: WorkspaceChoice) => void;
}) {
  const selected = machines.find((machine) => machine.id === machineId);
  if (!selected) return null;
  // One computer needs no name; with several, every choice says which computer it is on.
  const named = (machine: RemoteMachine, text: string) =>
    machines.length > 1
      ? `${isLocalSyncMachine(machine) ? t("This computer") : machine.name}, ${text}`
      : text;
  const options = [
    ...machines.map((machine) => ({
      value: workspaceValue(machine.id),
      label: named(machine, t("All projects")),
      icon: <Laptop className="icon-sm" aria-hidden />,
    })),
    ...projects.map((project) => ({
      value: workspaceValue(machineId, project.id),
      label: named(selected, project.name),
      icon: <Folder className="icon-sm" aria-hidden />,
    })),
  ];
  return (
    <SearchableSelect
      hideLabel
      variant="pill"
      label={machines.length > 1 ? t("Computer and project") : t("Project")}
      // A filter whose project list is still loading must not show its raw id.
      placeholder={t("Loading…")}
      value={workspaceValue(machineId, projectId)}
      options={options}
      searchable={options.length > 6}
      searchPlaceholder={t("Search computers and projects…")}
      searchLocale={getLocale()}
      onChange={(value) => onChange(parseWorkspaceValue(value))}
    />
  );
}
