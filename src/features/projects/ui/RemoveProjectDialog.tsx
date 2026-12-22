import { Text } from "../../../shared/ui/Text";
import { useT } from "../../../shared/i18n";
import { useEffect, useState } from "react";
import { prettyCwd } from "../../../shared/lib/paths";
import { projectSessionCount } from "../model/projectData";
import { ProjectRemovalCancelled } from "../model/projectRemovalCancelled";
import { useProjectConfirmDialog } from "../hooks/useProjectConfirmDialog";
import { Alert } from "../../../shared/ui/Alert";
import type { ConfirmRequest } from "../../../shared/ui/ConfirmDialog";
import { RemoteActionError } from "../../connections/public/RemoteActionError";
import { LoadingText } from "../../../shared/ui/LoadingText";
import {
  describeLocalError,
  describeRemoteError,
  type RemoteErrorView,
} from "../../connections/public/remoteFailure";

type Props = {
  name: string;
  path: string;
  paths?: string[];
  confirmDisabled?: boolean;
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
};

/**
 * Delete drops the project from the rail and its saved chats. The folder on
 * disk is left alone; opening it again brings the project back empty.
 */
export function RemoveProjectDialog({
  name,
  path,
  paths,
  confirmDisabled,
  onCancel,
  onConfirm,
}: Props) {
  const t = useT();
  const [sessions, setSessions] = useState<number | null>(null);
  const [countError, setCountError] = useState<RemoteErrorView | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setSessions(null);
    setCountError(null);
    void Promise.all((paths ?? [path]).map(projectSessionCount)).then(
      (counts) => {
        if (!cancelled) setSessions(counts.reduce((sum, count) => sum + count, 0));
      },
      (reason: unknown) => {
        if (!cancelled) setCountError(describeRemoteError(reason));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [path, paths, revision]);

  const request: ConfirmRequest = {
    title: t("Delete {p0}", { p0: name }),
    // The saved-session count below is the one statement about deleted sessions.
    message: paths
      ? t("The projects leave the sidebar. Their folders on disk stay put.")
      : t(
          "The project leaves the sidebar. The folder on disk stays put, and opening it again brings the project back empty.",
        ),
    confirmLabel: t("Delete"),
    pendingLabel: t("Deleting…"),
    // The count is informational: deleting does not wait for it, only a failed count blocks.
    confirmDisabled: Boolean(confirmDisabled) || countError != null,
    consequences:
      sessions != null && sessions > 0
        ? [
            {
              tone: "danger",
              content:
                sessions === 1
                  ? t("1 saved session will be removed.")
                  : t("{p0} saved sessions will be removed.", { p0: sessions }),
            },
          ]
        : undefined,
    details: (
      <Text
        as="div"
        size="caption"
        tone="muted"
        leading="tight"
        className="max-h-40 overflow-y-auto"
      >
        {(paths ?? [path]).map((entry) => (
          <p key={entry} className="break-all">
            {prettyCwd(entry)}
          </p>
        ))}
      </Text>
    ),
    body: (
      <>
        {countError ? (
          <RemoteActionError
            title={t("Couldn’t count the saved sessions")}
            error={countError}
            action={{ label: t("Try again"), onClick: () => setRevision((value) => value + 1) }}
          />
        ) : sessions == null ? (
          <LoadingText />
        ) : null}
        {confirmDisabled ? (
          <Alert tone="danger">
            {t(
              "Selection changed or a project is working. Close this dialog and review your selection.",
            )}
          </Alert>
        ) : null}
      </>
    ),
    onConfirm: async () => {
      try {
        await onConfirm();
      } catch (reason) {
        // Keeping unsaved files is an answer, not a failed deletion.
        if (reason instanceof ProjectRemovalCancelled) return onCancel();
        setRevision((value) => value + 1);
        throw new Error(describeLocalError(reason, t("Couldn’t delete this project.")), {
          cause: reason,
        });
      }
    },
  };
  return useProjectConfirmDialog(request, onCancel);
}
