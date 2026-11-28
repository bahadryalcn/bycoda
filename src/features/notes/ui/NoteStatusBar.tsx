import type { ReactNode } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { dateTimeFormat } from "../../../shared/lib/intl";
import { Text } from "../../../shared/ui/Text";
import { Timestamp } from "../../../shared/ui/Timestamp";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { NoteWordCount } from "./NoteWordCount";
import "./note-editor.css";

/** Slim footer under the note editor: project, file, size, age and save state on one wrapping line. */
export function NoteStatusBar({
  projectLabel,
  projectPath,
  fileName,
  body,
  createdAt,
  updatedAt,
  saveStatus,
}: {
  projectLabel?: string;
  projectPath?: string;
  fileName?: string;
  body: string;
  createdAt: number;
  updatedAt: number;
  saveStatus?: ReactNode;
}) {
  const locale = useLocale();
  const created = dateTimeFormat(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(createdAt));
  return (
    <div className="note-status-bar">
      {projectLabel ? (
        <Tooltip asChild label={projectPath}>
          <Text as="span" size="caption" tone="secondary" className="note-status-item">
            {projectLabel}
          </Text>
        </Tooltip>
      ) : null}
      {fileName ? (
        <Text as="span" size="caption" tone="secondary" className="note-status-item">
          {fileName}
        </Text>
      ) : null}
      <Text as="span" size="caption" tone="secondary" className="note-status-item">
        <NoteWordCount body={body} />
      </Text>
      <Timestamp
        value={updatedAt}
        format="relative"
        size="caption"
        tone="secondary"
        prefix={t("Updated")}
        title={`${t("Created")}: ${created}`}
        className="note-status-item"
      />
      {saveStatus ? (
        <Text as="span" size="caption" tone="secondary" className="note-status-save">
          {saveStatus}
        </Text>
      ) : null}
    </div>
  );
}
