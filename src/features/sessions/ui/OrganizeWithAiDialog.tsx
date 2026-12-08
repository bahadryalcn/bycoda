import { useId, useState, type FormEvent, type KeyboardEvent } from "react";
import { useT } from "../../../shared/i18n";
import { Alert } from "../../../shared/ui/Alert";
import { Button } from "../../../shared/ui/Button";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { FieldGroup } from "../../../shared/ui/FieldGroup";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { TextareaField } from "../../../shared/ui/TextareaField";
import type {
  OrganizeScope,
  OrganizeWorkspaceRequest,
  WorkspaceOrganizeTarget,
} from "../model/organizeWorkspacePrompt";

export interface OrganizeWithAiDialogProps {
  scope: OrganizeScope;
  projectName?: string;
  projectCwd?: string;
  onConfirm: (request: OrganizeWorkspaceRequest) => void;
  onClose: () => void;
}

export function OrganizeWithAiDialog({
  scope,
  projectName,
  projectCwd,
  onConfirm,
  onClose,
}: OrganizeWithAiDialogProps) {
  const t = useT();
  const formId = useId();
  const [target, setTarget] = useState<WorkspaceOrganizeTarget>("both");
  const [organizeFolders, setOrganizeFolders] = useState(true);
  const [styleFolders, setStyleFolders] = useState(true);
  const [renameSessions, setRenameSessions] = useState(true);
  const [organizeProjects, setOrganizeProjects] = useState(true);
  const [styleProjects, setStyleProjects] = useState(true);
  const [customInstructions, setCustomInstructions] = useState("");

  const showSessionOptions = scope === "project" || target !== "projects";
  const showProjectOptions = scope === "workspace" && target !== "sessions";
  const hasSelectedAction =
    (showSessionOptions && (organizeFolders || styleFolders || renameSessions)) ||
    (showProjectOptions && (organizeProjects || styleProjects));

  const submitRequest = () => {
    if (!hasSelectedAction) return;
    onConfirm({
      scope,
      ...(scope === "workspace" ? { target } : {}),
      projectName,
      projectCwd,
      organizeFolders: showSessionOptions ? organizeFolders : false,
      styleFolders: showSessionOptions ? styleFolders : false,
      renameSessions: showSessionOptions ? renameSessions : false,
      organizeProjects: showProjectOptions ? organizeProjects : false,
      styleProjects: showProjectOptions ? styleProjects : false,
      customInstructions,
    });
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    submitRequest();
  };

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      (event.metaKey || event.ctrlKey) &&
      event.key === "Enter" &&
      !event.nativeEvent.isComposing &&
      hasSelectedAction
    ) {
      event.preventDefault();
      submitRequest();
    }
  };

  const disabledReason = hasSelectedAction
    ? undefined
    : t("Choose at least one organization action.");

  return (
    <Modal
      size="md"
      title={
        scope === "workspace" ? t("Organize workspace with AI") : t("Organize sessions with AI")
      }
      context={scope === "project" && projectName ? projectName : undefined}
      onClose={onClose}
      footer={
        <ModalActions>
          <Button variant="ghost" type="button" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            tone="accent"
            type="submit"
            form={formId}
            shortcut="Mod+Enter"
            disabled={!hasSelectedAction}
            disabledReason={disabledReason}
          >
            {t("Start organizing")}
          </Button>
        </ModalActions>
      }
    >
      <form id={formId} className="flex flex-col gap-4" onSubmit={handleSubmit}>
        <Alert tone="warning" title={t("Changes AI can make")}>
          {scope === "workspace"
            ? t(
                "AI can organize projects into groups, update project names, colors, icons, backgrounds, and personal/work tags, and organize session folders and titles. No projects, conversations, or files will be deleted.",
              )
            : t(
                "AI will organize folders, update folder colors, icons, and backgrounds, and rename session titles in this project. No conversations or files will be deleted.",
              )}
        </Alert>

        {scope === "workspace" ? (
          <SegmentedControl
            className="w-full"
            label={t("Scope")}
            value={target}
            options={[
              { value: "both", label: t("Both") },
              { value: "projects", label: t("Projects & groups") },
              { value: "sessions", label: t("Sessions & folders") },
            ]}
            onValueChange={(next) => {
              if (next === "both" || next === "projects" || next === "sessions") {
                setTarget(next);
              }
            }}
          />
        ) : null}

        {showProjectOptions ? (
          <FieldGroup legend={t("Projects & groups")} gap="sm">
            <Checkbox
              label={t("Group projects and tidy names")}
              checked={organizeProjects}
              onChange={(event) => setOrganizeProjects(event.target.checked)}
            />
            <Checkbox
              label={t("Set colors, icons, backgrounds, and personal/work tags")}
              checked={styleProjects}
              onChange={(event) => setStyleProjects(event.target.checked)}
            />
          </FieldGroup>
        ) : null}

        {showSessionOptions ? (
          <FieldGroup
            legend={scope === "workspace" ? t("Sessions & folders") : t("Organization actions")}
            gap="sm"
          >
            <Checkbox
              label={t("Group sessions into folders")}
              checked={organizeFolders}
              onChange={(event) => setOrganizeFolders(event.target.checked)}
            />
            <Checkbox
              label={t("Style folders with colors, icons, and backgrounds")}
              checked={styleFolders}
              onChange={(event) => setStyleFolders(event.target.checked)}
            />
            <Checkbox
              label={t("Rename unclear or imported session titles")}
              checked={renameSessions}
              onChange={(event) => setRenameSessions(event.target.checked)}
            />
          </FieldGroup>
        ) : null}

        <TextareaField
          label={t("Instructions (optional)")}
          placeholder={t(
            "Leave blank to organize automatically, or add preferences for folders, groups, colors, or titles.",
          )}
          value={customInstructions}
          onChange={(event) => setCustomInstructions(event.target.value)}
          onKeyDown={handleTextareaKeyDown}
          autosize
          minRows={3}
          maxRows={6}
        />
      </form>
    </Modal>
  );
}
