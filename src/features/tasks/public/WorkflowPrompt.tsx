import type { ReactNode } from "react";
import { useWorkPromptFiles, type WorkFileControl } from "./WorkPromptFiles";
import { PromptField } from "../../../shared/ui/PromptField";
import type { HarnessId } from "../../sessions/public/session";
import { SkillPromptField } from "../../skills/public/SkillPromptField";

/** Use the workspace canvas inside creation dialogs, including the native popup host. */
export const workflowDialogCanvasClass =
  "[--ui-floating-glass:var(--color-background-base)] [--ui-surface-floating:var(--color-background-base)] [--ui-field-surface:var(--color-background-base)] [&>.modal-panel]:bg-(--color-background-base)";
export const workflowDialogClass = `mx-auto max-w-3xl ${workflowDialogCanvasClass}`;

/** One focus boundary around the optional name, instructions and their run context. */
export function WorkflowPrompt({
  files,
  header,
  toolbar,
  harness,
  cwd,
  onChange,
  minRows = 3,
  ...editor
}: {
  header?: ReactNode;
  files?: WorkFileControl;
  toolbar?: ReactNode;
  harness?: HarnessId;
  cwd?: string;
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  minRows?: number;
  maxLength?: number;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const attachments = useWorkPromptFiles(files, editor.disabled);
  const props = {
    ...editor,
    minRows,
    maxHeight: 160,
    frameProps: {
      ...attachments?.frameProps,
      "data-workflow-prompt": "",
      className:
        "min-w-0 [--prompt-placeholder-wrap:pre-wrap] [--ui-field-surface:var(--color-background-base)]",
    },
    header: (header || attachments) && (
      <>
        {header && <div className="min-w-0 px-1 pt-1">{header}</div>}
        {attachments?.header}
      </>
    ),
    toolbarLeading: (toolbar || attachments) && (
      <div className="flex w-full min-w-0 items-start gap-1">
        {attachments?.button}
        {toolbar && <div className="min-w-0 flex-1">{toolbar}</div>}
      </div>
    ),
  };
  return harness && cwd !== undefined ? (
    <SkillPromptField {...props} harness={harness} cwd={cwd} onChange={onChange} />
  ) : (
    <PromptField {...props} onChange={(event) => onChange(event.currentTarget.value)} />
  );
}
