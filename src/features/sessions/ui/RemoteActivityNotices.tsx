import { useSyncExternalStore } from "react";
import { useT } from "../../../shared/i18n";
import { sameProjectPath } from "../../projects/public/recents";
import {
  dismissRemoteActivityNotice,
  getRemoteActivityNotices,
  subscribeRemoteActivityNotices,
  type RemoteActivityNotice,
} from "../model/remoteActivityNotice";
import { NoticeActionButton, TranscriptNotice } from "./TranscriptNotice";

/**
 * What another device asked for in this project (`cwd`) or in the inbox (`inbox`) that
 * could not be completed. Paired devices belong to the same owner, so a completed action
 * is the owner's own change: the list follows it and no notice repeats it.
 */
export function RemoteActivityNotices(props: { cwd: string } | { inbox: true }) {
  const notices = useSyncExternalStore(
    subscribeRemoteActivityNotices,
    getRemoteActivityNotices,
    getRemoteActivityNotices,
  );
  const scoped = notices.filter(
    (notice) =>
      notice.failed > 0 &&
      ("inbox" in props
        ? notice.scope === "inbox"
        : notice.scope !== "inbox" && sameProjectPath(notice.scope.cwd, props.cwd)),
  );
  // Every kind of one scope reads as one row, so several remote actions never stack lines.
  return scoped.length > 0 ? <RemoteActivityRow notices={scoped} /> : null;
}

function RemoteActivityRow({ notices }: { notices: RemoteActivityNotice[] }) {
  const t = useT();
  return (
    <div
      className="shrink-0 px-3 py-1"
      data-remote-activity={notices.map((notice) => notice.kind).join(" ")}
    >
      <TranscriptNotice
        kind="warning"
        title={t("Changes from another device")}
        detail={notices.map((notice, index) => (
          <RemoteActivityText
            key={`${notice.kind}:${notice.scope === "inbox" ? "inbox" : notice.scope.cwd}`}
            notice={notice}
            separated={index > 0}
          />
        ))}
        actions={
          <NoticeActionButton
            quiet
            action={{
              label: t("Dismiss"),
              onClick: () => notices.forEach(dismissRemoteActivityNotice),
            }}
          />
        }
      />
    </div>
  );
}

function RemoteActivityText({
  notice,
  separated,
}: {
  notice: RemoteActivityNotice;
  separated: boolean;
}) {
  const t = useT();
  const device = notice.failedDevices.join(", ") || t("Another device");
  const actions: Record<RemoteActivityNotice["kind"], string> = {
    deleted: t("Delete conversations"),
    archived: t("Archive conversations"),
    stopped: t("Stop conversations"),
    takenOver: t("Take over conversations"),
    approved: t("Answer approval requests"),
    answered: t("Answer questions"),
    inbox: t("Inbox changes"),
    worktreeChanged: t("Worktree changes"),
    settingsChanged: t("Workspace settings changes"),
  };
  const failure = t("{p0} could not be completed.", { p0: notice.failed });
  return (
    <>
      {separated ? " " : ""}
      {`${device} · ${actions[notice.kind]}: ${failure}`}
    </>
  );
}
