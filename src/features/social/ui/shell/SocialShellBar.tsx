import { getLocale, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { useConfirm } from "../../../../shared/ui/ConfirmDialog";
import { Folder, Laptop, Search } from "../../../../shared/ui/icons";
import { SearchableSelect } from "../../../../shared/ui/SearchableSelect";
import { ShortcutKeys } from "../../../../shared/ui/ShortcutKbd";
import { StatusDot } from "../../../../shared/ui/StatusDot";
import { isLocalSyncMachine } from "../../../connections/public/localSync";
import type { HostProject, RemoteMachine } from "../../../connections/public/protocol";
import type { SocialClient } from "../../model/socialClient";
import { DisabledReason, gateProps } from "../common/DisabledReason";
import { parseWorkspaceValue, workspaceValue, type WorkspaceChoice } from "./workspaceSelection";

export type SocialShellBarProps = {
  client: SocialClient | null;
  machines: RemoteMachine[];
  machineId: string;
  projects: HostProject[];
  projectId?: string;
  aiStopped: boolean;
  hostOnline?: boolean;
  loading?: boolean;
  onWorkspaceChange: (choice: WorkspaceChoice) => void;
  onAiStateChange: (stopped: boolean) => void;
  onOpenSearch?: () => void;
};

function computerName(machine: RemoteMachine): string {
  return isLocalSyncMachine(machine) ? t("This computer") : machine.name;
}

/** The one workspace selector (computer and project), quick-jump search, and the one AI status control, which opens the confirmed stop or resume. It lives in the header row. */
export function SocialShellBar({
  client,
  machines,
  machineId,
  projects,
  projectId,
  aiStopped,
  hostOnline = true,
  loading = false,
  onWorkspaceChange,
  onAiStateChange,
  onOpenSearch,
}: SocialShellBarProps) {
  const { confirm, dialog } = useConfirm();
  const selected = machines.find((machine) => machine.id === machineId);
  const selectedName = selected ? computerName(selected) : machineId;
  const options = [
    ...machines.map((machine) => ({
      value: workspaceValue(machine.id),
      label: `${computerName(machine)} · ${t("All projects")}`,
      icon: <Laptop className="icon-sm" aria-hidden />,
    })),
    ...projects.map((project) => ({
      value: workspaceValue(machineId, project.id),
      label: `${selectedName} · ${project.name}`,
      icon: <Folder className="icon-sm" aria-hidden />,
    })),
  ];

  // Stop is one click to confirm; resume is confirmed too. The Host decides who may resume.
  const toggleAi = () => {
    if (!client || !hostOnline || loading) return;
    const request = aiStopped
      ? {
          title: t("Resume AI?"),
          message: t(
            "AI runs planned and automatic actions again. Each account still follows its autonomy level, limits and working hours.",
          ),
          confirmLabel: t("Resume AI"),
          tone: "neutral" as const,
          onConfirm: async () => {
            const result = await client.ai.resume();
            onAiStateChange(result.aiStopped);
          },
        }
      : {
          title: t("Stop all AI?"),
          message: t(
            "AI stops every planned and automatic action on all accounts until you resume it.",
          ),
          confirmLabel: t("Stop all AI"),
          tone: "danger" as const,
          onConfirm: async () => {
            const result = await client.ai.stop();
            onAiStateChange(result.aiStopped);
          },
        };
    void confirm(request).catch(() => undefined);
  };

  return (
    <div className="flex min-w-0 flex-auto items-center justify-end gap-2" data-no-drag="">
      <div className="social-shell-workspace">
        <SearchableSelect
          hideLabel
          label={t("Computer and project")}
          value={workspaceValue(machineId, projectId)}
          options={options}
          searchable={options.length > 6}
          searchPlaceholder={t("Search computers and projects…")}
          searchLocale={getLocale()}
          onChange={(value) => onWorkspaceChange(parseWorkspaceValue(value))}
        />
      </div>
      {onOpenSearch ? (
        <Button
          variant="chip"
          size="sm"
          startIcon={<Search className="icon-sm" aria-hidden />}
          trailing={<ShortcutKeys shortcut="Mod+K" size="xs" />}
          shortcut="Mod+K"
          data-social-search-trigger=""
          onClick={onOpenSearch}
        >
          {t("Search")}
        </Button>
      ) : null}
      <div className="inline-flex flex-wrap items-center gap-2">
        <DisabledReason
          variant="ghost"
          size="sm"
          tooltip={aiStopped ? t("Resume AI") : t("Stop all AI")}
          startIcon={
            <StatusDot
              tone={
                loading ? "neutral" : !hostOnline ? "danger" : aiStopped ? "warning" : "success"
              }
            />
          }
          onClick={toggleAi}
          {...gateProps(
            client && hostOnline && !loading
              ? { disabled: false }
              : {
                  disabled: true,
                  disabledReason: loading
                    ? t("Checking…")
                    : !hostOnline
                      ? t("Could not reach this computer.")
                      : t("Connect a bycoda Host first."),
                },
          )}
        >
          {!loading && !hostOnline
            ? t("Host offline")
            : loading
              ? t("Checking…")
              : aiStopped
                ? t("AI stopped")
                : t("AI active")}
        </DisabledReason>
      </div>
      {dialog}
    </div>
  );
}
