import { useRef, useState } from "react";
import { useT } from "../../shared/i18n";
import { InlineAction } from "../../shared/ui/ActionHost";
import { DropdownMenu } from "../../shared/ui/DropdownMenu";
import { SplitButton, type SplitButtonAction } from "../../shared/ui/SplitButton";
import { FileScript, FolderPlus, GitBranch, Plus, Server } from "../../shared/ui/icons";
import { OPEN_REMOTE_PROJECT_EVENT } from "../../features/connections/model/connections";
import { OPEN_CODE_WORKSPACE_EVENT } from "../../features/projects/model/codeWorkspace";
import { CLONE_REPOSITORY_EVENT } from "../../features/projects/model/cloneRepository";

function projectAddAlternatives(t: ReturnType<typeof useT>): SplitButtonAction[] {
  return [
    {
      id: OPEN_CODE_WORKSPACE_EVENT,
      label: t("Open VS Code workspace…"),
      icon: <FileScript className="icon-sm" />,
      onSelect: () => window.dispatchEvent(new Event(OPEN_CODE_WORKSPACE_EVENT)),
    },
    {
      id: OPEN_REMOTE_PROJECT_EVENT,
      label: t("Open folder on a machine…"),
      icon: <Server className="icon-sm" />,
      onSelect: () => window.dispatchEvent(new Event(OPEN_REMOTE_PROJECT_EVENT)),
    },
    {
      id: CLONE_REPOSITORY_EVENT,
      label: t("Clone Git repository…"),
      icon: <GitBranch className="icon-sm" />,
      onSelect: () => window.dispatchEvent(new Event(CLONE_REPOSITORY_EVENT)),
    },
  ];
}

/** Adds a folder on this computer, clones a Git repository, or opens one on a connected machine. */
export function AddProjectButton({ onOpenFolder }: { onOpenFolder: () => void }) {
  const t = useT();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <InlineAction
        reveal="always"
        label={t("Open project")}
        motion="none"
        ref={anchor}
        type="button"
        data-no-drag
        data-usage-guide="project-add"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="shrink-0"
      >
        <Plus className="icon-sm" strokeWidth={1.75} />
      </InlineAction>
      {open ? (
        <DropdownMenu
          anchor={anchor}
          label={t("Open project")}
          align="start"
          size="md"
          returnFocusRef={anchor}
          onClose={() => setOpen(false)}
          onPick={(id) => {
            if (id === "folder") onOpenFolder();
            else window.dispatchEvent(new Event(id));
          }}
          items={[
            {
              kind: "item",
              id: "folder",
              label: t("Open folder…"),
              icon: <FolderPlus className="icon-sm" />,
            },
            {
              kind: "item",
              id: OPEN_CODE_WORKSPACE_EVENT,
              label: t("Open VS Code workspace…"),
              icon: <FileScript className="icon-sm" />,
            },
            {
              kind: "item",
              id: OPEN_REMOTE_PROJECT_EVENT,
              label: t("Open folder on a machine…"),
              icon: <Server className="icon-sm" />,
            },
            {
              kind: "item",
              id: CLONE_REPOSITORY_EVENT,
              label: t("Clone Git repository…"),
              icon: <GitBranch className="icon-sm" />,
            },
          ]}
        />
      ) : null}
    </>
  );
}

/** One-click folder picker paired with workspace, remote-machine and Git clone alternatives. */
export function AddProjectSplitButton({
  onOpenFolder,
  prominent = false,
}: {
  onOpenFolder: () => void;
  /** Stronger surface when the user has no projects yet. */
  prominent?: boolean;
}) {
  const t = useT();
  return (
    <SplitButton
      variant={prominent ? "secondary" : "ghost"}
      divided={!prominent}
      size="sm"
      fullWidth
      motion="none"
      type="button"
      startIcon={<FolderPlus className="icon-sm" strokeWidth={1.75} />}
      label={prominent ? t("Open folder…") : t("Add project")}
      menuLabel={t("More ways to open a project")}
      onClick={onOpenFolder}
      actions={projectAddAlternatives(t)}
    />
  );
}
