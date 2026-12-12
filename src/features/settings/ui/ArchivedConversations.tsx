import { useDeferredValue, useMemo, useState } from "react";
import { useT } from "../../../shared/i18n";
import { formatArchiveDate } from "../../../shared/i18n/format";
import { projectName } from "../../../shared/lib/paths";
import { ActionHost } from "../../../shared/ui/ActionHost";
import { Button } from "../../../shared/ui/Button";
import { ConfirmMorph } from "../../../shared/ui/ConfirmMorph";
import { ContinuousList } from "../../../shared/ui/ContinuousList";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { Group, SettingsFeedback } from "../../../shared/ui/settings";
import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { looksLikeProject } from "../../projects/public/recents";
import type { SessionSummary } from "../../sessions";
import { HarnessIcon } from "../../sessions/public/HarnessIcon";
import { sessionDisplayTitle } from "../../sessions/public/session";
import { CollectionToolbar } from "./SettingsCollection";

function ArchiveRows({ rows }: { rows: number }) {
  const t = useT();
  return (
    <Skeleton
      label={t("Loading…")}
      placeholder={
        <div className="archive-settings-list">
          {Array.from({ length: rows }, (_, index) => (
            <div key={index} className="settings-collection-row">
              <div className="flex min-w-0 flex-1 basis-48 items-center gap-2">
                <SkeletonBar shape="square" height="var(--ui-icon-sm)" />
                <SkeletonBar width={index % 2 ? "38%" : "56%"} />
              </div>
              <SkeletonBar width="4rem" height="0.625rem" />
              <div className="settings-collection-actions">
                <SkeletonBar width="4rem" height="var(--ui-control-height-compact)" />
                <SkeletonBar shape="square" height="var(--ui-icon-sm)" />
              </div>
            </div>
          ))}
        </div>
      }
    />
  );
}

export type ArchiveConversationProps = {
  cwd: string;
  sessions: SessionSummary[];
  /** Whether `sessions` is a complete answer. Anything but "ready" must not read as an empty archive. */
  sessionsStatus?: {
    state: "loading" | "unavailable" | "ready";
    error?: string;
    onRetry?: () => void;
  };
  onOpenSession: (sessionId: string) => void;
  onArchiveSession: (
    sessionId: string,
    archived: boolean,
  ) => void | boolean | Promise<void | boolean>;
  onDeleteSession: (sessionId: string) => void | boolean | Promise<void | boolean>;
};

type ActionState = {
  run: (
    key: string,
    action: () => void | boolean | Promise<void | boolean>,
    options?: { recordError?: boolean },
  ) => Promise<void>;
  clearError: (key: string) => void;
  pending: Record<string, boolean>;
  errors: Record<string, string>;
};

export function ArchivedConversations({
  cwd,
  sessions,
  sessionsStatus,
  onOpenSession,
  onArchiveSession,
  onDeleteSession,
  run,
  clearError,
  pending,
  errors,
}: ArchiveConversationProps & ActionState) {
  const t = useT();
  const [sessionQuery, setSessionQuery] = useState("");
  const archived = useMemo(
    () => sessions.filter((session) => session.archived).sort((a, b) => b.updatedAt - a.updatedAt),
    [sessions],
  );
  // Titles are derived once per session list, not once per keystroke.
  const searchableSessions = useMemo(
    () =>
      archived.map((session) => {
        const title = sessionDisplayTitle(session.title, session.harness);
        return { session, title, haystack: title.toLocaleLowerCase() };
      }),
    [archived],
  );
  // The list follows the query at low priority so typing never waits on it.
  const deferredSessionQuery = useDeferredValue(sessionQuery);
  const matchingSessions = useMemo(() => {
    const query = deferredSessionQuery.trim().toLocaleLowerCase();
    return query
      ? searchableSessions.filter((entry) => entry.haystack.includes(query))
      : searchableSessions;
  }, [searchableSessions, deferredSessionQuery]);
  const sessionsReady = !sessionsStatus || sessionsStatus.state === "ready";
  return (
    <Group
      id="archived-conversations"
      title={
        looksLikeProject(cwd)
          ? t("Archived in {p0}", { p0: projectName(cwd) })
          : t("Archived conversations")
      }
    >
      {!looksLikeProject(cwd) ? (
        <SettingsFeedback state="empty" presentation="inset">
          {t("Open a project to see its archived conversations.")}
        </SettingsFeedback>
      ) : sessionsStatus?.state === "loading" && archived.length === 0 ? (
        <ArchiveRows rows={3} />
      ) : sessionsStatus?.state === "unavailable" && archived.length === 0 ? (
        <SettingsFeedback
          state="error"
          action={
            sessionsStatus.onRetry
              ? { label: t("Retry"), onClick: sessionsStatus.onRetry }
              : undefined
          }
          extra={
            sessionsStatus.error ? (
              <ErrorDetails
                title={t("Archived conversations could not be loaded.")}
                detail={sessionsStatus.error}
              />
            ) : undefined
          }
        >
          {t("Archived conversations could not be loaded.")}
        </SettingsFeedback>
      ) : archived.length === 0 ? (
        <SettingsFeedback state="empty" presentation="inset">
          {t("No archived conversations in this project.")}
        </SettingsFeedback>
      ) : (
        <div className="settings-collection">
          <CollectionToolbar
            label={t("Search archived conversations")}
            query={sessionQuery}
            onQueryChange={setSessionQuery}
            count={t("Showing {p0} of {p1} archived conversations", {
              p0: matchingSessions.length,
              p1: archived.length,
            })}
          />
          {!sessionsReady ? (
            <div className="archive-settings-partial">
              {sessionsStatus?.state === "loading" ? (
                <ArchiveRows rows={2} />
              ) : (
                <SettingsFeedback
                  state="warning"
                  action={
                    sessionsStatus?.onRetry
                      ? { label: t("Retry"), onClick: sessionsStatus.onRetry }
                      : undefined
                  }
                  extra={
                    sessionsStatus?.error ? (
                      <ErrorDetails
                        title={t("This list may be incomplete.")}
                        detail={sessionsStatus.error}
                      />
                    ) : undefined
                  }
                >
                  {t("This list may be incomplete.")}
                </SettingsFeedback>
              )}
            </div>
          ) : null}
          {matchingSessions.length === 0 ? (
            <EmptyState
              size="inline"
              kind="filtered"
              className="settings-collection-empty"
              descriptionText={{ size: "caption", tone: "secondary", leading: "normal" }}
              description={t("No matching archived conversations.")}
              resetLabel={t("Clear search")}
              onReset={() => setSessionQuery("")}
            />
          ) : (
            // The archive only grows, so only the rows near the viewport mount. Search filters
            // `items` in place under one stateKey: scroll, focus and open confirmations survive it.
            <ContinuousList
              rowAppearance="settings"
              gutter="stable"
              className="archive-settings-list"
              label={t("Archived conversations")}
              items={matchingSessions}
              itemKey={(entry) => entry.session.id}
              stateKey={`archive-conversations:${cwd}`}
              estimateSize={44}
              windowThreshold={24}
              renderItem={({ session, title }) => {
                const updatedDate = formatArchiveDate(session.updatedAt);
                return (
                  <ActionHost {...surfaceAttributes({ radius: "none" }, "settings-collection-row")}>
                    <div className="flex min-w-0 flex-1 basis-48 items-center gap-2">
                      <HarnessIcon harness={session.harness} className="icon-sm shrink-0" />
                      <Button
                        className="min-w-0 flex-1"
                        align="start"
                        variant="ghost"
                        size="sm"
                        truncate
                        type="button"
                        onClick={() => onOpenSession(session.id)}
                      >
                        {title}
                      </Button>
                    </div>
                    {updatedDate ? (
                      <Text size="caption" tone="secondary" className="shrink-0 tabular-nums">
                        {updatedDate}
                      </Text>
                    ) : null}
                    <div className="settings-collection-actions">
                      <Button
                        variant="secondary"
                        size="sm"
                        className="shrink-0"
                        loading={!!pending[`unarchive:${session.id}`]}
                        disabled={!!pending[`delete:${session.id}`]}
                        disabledReason={t("Wait for the current operation to finish")}
                        onClick={() =>
                          void run(`unarchive:${session.id}`, () =>
                            onArchiveSession(session.id, false),
                          ).catch(() => {})
                        }
                      >
                        {t("Restore")}
                      </Button>
                      <ConfirmMorph
                        label={t("Delete")}
                        tone="danger"
                        confirmMode="press"
                        disabled={!!pending[`unarchive:${session.id}`]}
                        onConfirm={() =>
                          run(`delete:${session.id}`, () => onDeleteSession(session.id), {
                            recordError: false,
                          })
                        }
                      />
                    </div>
                    {errors[`unarchive:${session.id}`] ? (
                      <div className="settings-collection-feedback">
                        <SettingsFeedback
                          state="error"
                          details={errors[`unarchive:${session.id}`]}
                          action={{
                            label: t("Retry"),
                            onClick: () =>
                              void run(`unarchive:${session.id}`, () =>
                                onArchiveSession(session.id, false),
                              ).catch(() => {}),
                          }}
                          onDismiss={() => clearError(`unarchive:${session.id}`)}
                        >
                          {t("The conversation could not be unarchived.")}
                        </SettingsFeedback>
                      </div>
                    ) : null}
                  </ActionHost>
                );
              }}
            />
          )}
        </div>
      )}
    </Group>
  );
}
