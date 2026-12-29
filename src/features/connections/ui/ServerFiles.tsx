import { Sheet } from "../../../shared/ui/Sheet";
import { LiveText } from "../../../shared/ui/LiveText";
import { Text } from "../../../shared/ui/Text";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { useSshHttpProxyApproval } from "./useSshHttpProxyApproval";
import type { SshHttpProxyOperation } from "../model/sshHttpProxyApproval";
import type { SshEndpoint } from "../model/serverInventory";
import { errorText } from "../../../shared/lib/errors";
import { sanitizeConnectionError } from "../model/remoteConnection";
import { useEffect, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { Button } from "../../../shared/ui/Button";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { InfoPopover } from "../../../shared/ui/InfoPopover";

import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { TextField } from "../../../shared/ui/TextField";
import { InlineError } from "../../../shared/ui/InlineError";
import { Progress } from "../../../shared/ui/Progress";
import { SearchInput } from "../../../shared/ui/SearchInput";
import {
  ArrowUp,
  ArrowDown as Download,
  Folder,
  File,
  Link,
  CloudUpload as Upload,
  RefreshCw,
} from "../../../shared/ui/icons";
import { t } from "../../../shared/i18n";
import { formatBytes } from "../../../shared/i18n/format";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import {
  cancelSftp,
  downloadSftp,
  listSftp,
  sftpParent,
  sftpPath,
  uploadSftp,
  type SftpEntry,
  type SftpProgress,
  type SftpRecovery,
  sftpPhaseLabel,
  subscribeSftpProgress,
  loadSftpRecoveries,
  resumeSftp,
  discardSftp,
} from "../model/sshSftp";

export function ServerFiles({
  connectionId,
  endpoint,
  onClose,
  serverName,
}: {
  connectionId: string;
  endpoint?: SshEndpoint;
  onClose: () => void;
  serverName?: string;
}) {
  const proxy = useSshHttpProxyApproval();
  const approve = (operation: SshHttpProxyOperation) =>
    endpoint ? proxy.request({ connectionId, endpoint, operation }) : Promise.resolve(undefined);
  const [path, setPath] = useState(".");
  const [query, setQuery] = useState(".");
  const [entries, setEntries] = useState<SftpEntry[]>([]);
  const [fileSearch, setFileSearch] = useState("");
  const visibleEntries = entries.filter((entry) =>
    entry.name.toLocaleLowerCase().includes(fileSearch.trim().toLocaleLowerCase()),
  );
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [upload, setUpload] = useState<{ localPath: string; name: string }>();
  const [overwriteTarget, setOverwriteTarget] = useState<{
    connectionId: string;
    directory: string;
    name: string;
  } | null>(null);
  const overwrite =
    Boolean(upload?.name) &&
    overwriteTarget !== null &&
    overwriteTarget.connectionId === connectionId &&
    overwriteTarget.directory === path &&
    overwriteTarget.name === upload?.name;
  const [progress, setProgress] = useState<SftpProgress>();
  const [recoveries, setRecoveries] = useState<SftpRecovery[]>([]);
  const [review, setReview] = useState<SftpRecovery>();
  const [resumeOverwriteTarget, setResumeOverwriteTarget] = useState<{
    connectionId: string;
    id: string;
    remotePath: string;
  } | null>(null);
  const resumeOverwrite =
    Boolean(review && review.direction === "upload") &&
    resumeOverwriteTarget !== null &&
    resumeOverwriteTarget.connectionId === connectionId &&
    resumeOverwriteTarget.id === review?.id &&
    resumeOverwriteTarget.remotePath === review?.remotePath;
  const operation = useRef<string | null>(null);
  const cancelledOperation = useRef<string | null>(null);
  const mounted = useRef(true);
  const canContinue = (id: string) =>
    mounted.current && operation.current === id && cancelledOperation.current !== id;
  const cancel = () => {
    const id = operation.current;
    if (!id) return;
    // Native work may not exist yet while a picker or approval is pending.
    cancelledOperation.current = id;
    void cancelSftp(id).catch((reason) => {
      if (mounted.current) setError(sanitizeConnectionError(errorText(reason)));
    });
  };

  const act = async (
    callback: (operationId: string) => Promise<void>,
    options?: { preserveStatus?: boolean },
  ) => {
    if (operation.current) return;
    const id = crypto.randomUUID();
    operation.current = id;
    cancelledOperation.current = null;
    setBusy(true);
    setError("");
    if (!options?.preserveStatus) setStatus("");
    setProgress(undefined);
    try {
      await callback(id);
    } catch (reason) {
      if (mounted.current) setError(sanitizeConnectionError(errorText(reason)));
    } finally {
      if (operation.current === id) operation.current = null;
      if (mounted.current) setBusy(false);
      if (mounted.current)
        void loadSftpRecoveries(connectionId)
          .then((records) => {
            if (mounted.current) setRecoveries(records);
          })
          .catch(() => undefined);
    }
  };
  const load = (next: string, options?: { preserveStatus?: boolean }) =>
    act(async (id) => {
      const ticket = await approve({ kind: "sftpList", operationId: id, path: next });
      if (ticket === null || !canContinue(id)) return;
      const result = await listSftp(connectionId, next, id, ticket);
      if (!canContinue(id)) return;
      setEntries(result);
      setPath(next);
      setQuery(next);
      setOverwriteTarget((current) =>
        current && current.connectionId === connectionId && current.directory === next
          ? current
          : null,
      );
      setLoaded(true);
      setFileSearch("");
    }, options);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the SFTP progress listener and the pending native operation in step with this page while mounted; opening the page for a server is also the request to list its home directory once
  useEffect(() => {
    mounted.current = true;
    setUpload(undefined);
    setOverwriteTarget(null);
    setReview(undefined);
    setResumeOverwriteTarget(null);
    void loadSftpRecoveries(connectionId)
      .then((records) => {
        if (mounted.current) setRecoveries(records);
      })
      .catch((reason) => {
        if (mounted.current) setError(sanitizeConnectionError(errorText(reason)));
      });
    const listener = subscribeSftpProgress((event) => {
      if (mounted.current && event.operationId === operation.current) setProgress(event);
    });
    void listener.catch(() => undefined);
    void load(".");
    return () => {
      mounted.current = false;
      void listener.then((unlisten) => unlisten()).catch(() => undefined);
      if (operation.current) void cancelSftp(operation.current).catch(() => undefined);
      // A replayed mount (StrictMode) must be able to start its own listing.
      operation.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reason: load is recreated each render; only a different server restarts the listing
  }, [connectionId]);
  const close = () => {
    cancel();
    onClose();
  };
  const waitReason = busy
    ? t("Wait for the current action to finish.")
    : !loaded
      ? t("Wait for the file list to load.")
      : undefined;

  return (
    <>
      <Sheet title={t("SFTP files")} onClose={close} size="xl">
        <div className="flex min-h-0 flex-col gap-3">
          <div className="flex min-w-0 items-center gap-1">
            {serverName ? (
              <Text as="p" tone="muted" truncate>
                {t("Target")}: {serverName}
              </Text>
            ) : null}
            <InfoPopover>
              <p>
                {t(
                  "SFTP uses trusted OpenSSH keys or your agent. Downloads require a new local filename. Uploads require replacement consent. Interrupted transfers keep owned partials for explicit content-verified recovery. Symlink entries are not opened automatically.",
                )}
              </p>
            </InfoPopover>
          </div>
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void load(query);
            }}
          >
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              disabled={busy || !loaded}
              disabledReason={waitReason}
              label={t("Parent directory")}
              onClick={() => void load(sftpParent(path))}
            >
              <ArrowUp className="icon-sm" />
            </Button>
            <TextField
              label={t("Remote directory")}
              hideLabel
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              disabled={busy}
              fieldClassName="min-w-0 flex-1"
            />
            <Button
              type="submit"
              variant="ghost"
              size="sm"
              iconOnly
              loading={busy}
              label={query === path ? t("Refresh") : t("Open")}
            >
              <RefreshCw className="icon-sm" />
            </Button>
            <Button
              disabled={busy || !loaded || !!upload}
              disabledReason={
                waitReason ??
                (upload ? t("Finish or cancel the upload in progress first.") : undefined)
              }
              onClick={() => {
                void open({ multiple: false, directory: false })
                  .then((value) => {
                    if (typeof value === "string" && mounted.current) {
                      setOverwriteTarget(null);
                      setUpload({ localPath: value, name: value.split(/[\\/]/).pop() ?? "" });
                    }
                  })
                  .catch((reason) => setError(sanitizeConnectionError(errorText(reason))));
              }}
            >
              <Upload className="icon-sm" />
              {t("Upload")}
            </Button>
          </form>
          {busy || progress ? (
            <div className="flex min-w-0 flex-col gap-1" role="status">
              <Progress
                compact
                label={progress ? sftpPhaseLabel(progress.phase) : t("Working…")}
                value={
                  progress?.totalBytes != null &&
                  (progress.transferredBytes > 0 || progress.state === "completed")
                    ? progress.totalBytes === 0
                      ? 1
                      : progress.transferredBytes
                    : undefined
                }
                max={progress?.totalBytes || 1}
                tone="neutral"
              />
              <div className="flex min-w-0 items-center justify-between gap-2">
                <Text tone="muted">
                  {progress
                    ? `${formatBytes(progress.transferredBytes)}${progress.totalBytes != null ? ` / ${formatBytes(progress.totalBytes)}` : ""}`
                    : t("Waiting for transfer data…")}
                </Text>
                {/* Cancel lives in the strip it stops, so the toolbar never changes width. */}
                {busy ? (
                  <Button variant="ghost" size="sm" onClick={cancel}>
                    {t("Cancel")}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
          {error ? (
            <InlineError details={error}>{t("Could not complete the file action.")}</InlineError>
          ) : null}
          {status ? (
            <Text as="p" tone="muted">
              <LiveText text={status} />
            </Text>
          ) : null}
          {upload ? (
            <div
              {...surfaceAttributes({ frame: "pane", edge: "block" }, "flex flex-col gap-2 py-3")}
            >
              <TextField
                label={t("Remote filename")}
                value={upload.name}
                disabled={busy}
                onChange={(event) => {
                  setOverwriteTarget(null);
                  setUpload({ ...upload, name: event.target.value });
                }}
              />
              <Checkbox
                checked={overwrite}
                disabled={busy}
                onChange={(event) =>
                  setOverwriteTarget(
                    event.target.checked && upload.name
                      ? { connectionId, directory: path, name: upload.name }
                      : null,
                  )
                }
                label={t("I allow replacement if this remote filename already exists.")}
                size="caption"
                className="flex items-start gap-2"
              />
              <div className="flex gap-2">
                <Button
                  disabled={!overwrite || busy || !upload.name}
                  disabledReason={
                    busy
                      ? t("Wait for the current action to finish.")
                      : !upload.name
                        ? t("Enter a remote filename first.")
                        : !overwrite
                          ? t("Allow replacement first.")
                          : undefined
                  }
                  onClick={() =>
                    void (async () => {
                      let uploaded = false;
                      const targetPath = path;
                      const confirmed = overwrite;
                      await act(async (id) => {
                        const remotePath = sftpPath(targetPath, upload.name);
                        const ticket = await approve({
                          kind: "sftpUpload",
                          operationId: id,
                          localPath: upload.localPath,
                          remotePath,
                          overwriteConfirmed: confirmed,
                        });
                        if (ticket === null || !canContinue(id)) return;
                        const bytes = await uploadSftp(
                          connectionId,
                          upload.localPath,
                          remotePath,
                          confirmed,
                          id,
                          ticket,
                        );
                        if (mounted.current) {
                          setUpload(undefined);
                          setOverwriteTarget(null);
                          setStatus(`${t("Uploaded")}: ${formatBytes(bytes)}`);
                          uploaded = true;
                        }
                      });
                      if (uploaded && mounted.current)
                        await load(targetPath, { preserveStatus: true });
                    })()
                  }
                >
                  {t("Upload file")}
                </Button>
                <Button
                  disabled={busy}
                  disabledReason={busy ? t("Wait for the current action to finish.") : undefined}
                  variant="ghost"
                  onClick={() => {
                    setUpload(undefined);
                    setOverwriteTarget(null);
                  }}
                >
                  {t("Cancel")}
                </Button>
              </div>
            </div>
          ) : null}
          {recoveries.length ? (
            <div
              {...surfaceAttributes({ frame: "pane", edge: "block" }, "flex flex-col gap-2 py-2")}
            >
              <SectionLabel count={recoveries.length}>{t("Paused transfers")}</SectionLabel>
              <div className="flex flex-col gap-2">
                {recoveries.map((item) => (
                  <div key={item.id} className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 basis-full break-all">
                      {item.direction === "upload" ? t("upload") : t("download")}: {item.remotePath}
                      {item.publication ? (
                        <Text size="inherit" tone="muted" className="block">
                          {item.publication === "completed"
                            ? t(
                                "Transfer completed; recovery cleanup remains. Dismissal removes only recovery metadata.",
                              )
                            : t(
                                "Publication outcome unknown. Check the destination before dismissing recovery; a partial file may remain.",
                              )}
                        </Text>
                      ) : null}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy || !!item.publication}
                      disabledReason={
                        busy
                          ? t("Wait for the current action to finish.")
                          : item.publication
                            ? t("Review the destination, then dismiss this recovery.")
                            : undefined
                      }
                      onClick={() => {
                        setReview(item);
                        setResumeOverwriteTarget(null);
                      }}
                    >
                      {t("Review resume")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void act(async (id) => {
                          const ticket = await approve({
                            kind: "sftpDiscard",
                            operationId: id,
                            recoveryId: item.id,
                          });
                          if (ticket === null || !canContinue(id)) return;
                          await discardSftp(connectionId, item.id, id, ticket);
                          if (mounted.current && review?.id === item.id) {
                            setReview(undefined);
                            setResumeOverwriteTarget(null);
                          }
                        })
                      }
                    >
                      {item.publication ? t("Dismiss recovery") : t("Discard partial")}
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          {review ? (
            <Text
              as="section"
              size="caption"
              tone="inherit"
              {...surfaceAttributes({ frame: "pane", edge: "bottom" }, "flex flex-col gap-2 pb-3")}
              aria-label={t("Resume transfer review")}
            >
              <p className="break-all">
                {review.localPath} ↔ {review.remotePath}
              </p>
              <InfoPopover>
                <p>
                  {t(
                    "Resume verifies the existing content before continuing. Verification reads remote data again and may transfer the full file. Existing destination files are not silently replaced.",
                  )}
                </p>
              </InfoPopover>
              {review.direction === "upload" ? (
                <Checkbox
                  checked={resumeOverwrite}
                  disabled={busy}
                  onChange={(event) =>
                    setResumeOverwriteTarget(
                      event.target.checked
                        ? { connectionId, id: review.id, remotePath: review.remotePath }
                        : null,
                    )
                  }
                  label={t("I allow replacement if this remote filename already exists.")}
                  size="caption"
                  className="flex items-start gap-2"
                />
              ) : null}
              <div className="flex gap-2">
                <Button
                  disabled={busy || (review.direction === "upload" && !resumeOverwrite)}
                  disabledReason={
                    busy
                      ? t("Wait for the current action to finish.")
                      : review.direction === "upload" && !resumeOverwrite
                        ? t("Allow replacement first.")
                        : undefined
                  }
                  onClick={() =>
                    void act(async (id) => {
                      const confirmed = resumeOverwrite;
                      const ticket = await approve({
                        kind: "sftpResume",
                        operationId: id,
                        recoveryId: review.id,
                        overwriteConfirmed: confirmed,
                      });
                      if (ticket === null || !canContinue(id)) return;
                      await resumeSftp(connectionId, review.id, confirmed, id, ticket);
                      if (mounted.current) {
                        setReview(undefined);
                        setResumeOverwriteTarget(null);
                        setStatus(t("Transfer completed"));
                      }
                    })
                  }
                >
                  {t("Resume")}
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setReview(undefined);
                    setResumeOverwriteTarget(null);
                  }}
                >
                  {t("Close")}
                </Button>
              </div>
            </Text>
          ) : null}
          {loaded ? (
            <SearchInput
              appearance="field"
              aria-label={t("Search remote files")}
              placeholder={t("Search remote files")}
              value={fileSearch}
              onChange={(event) => setFileSearch(event.target.value)}
            />
          ) : null}
          <div className="max-h-[55dvh] min-h-0 overflow-auto" aria-label={t("Remote files")}>
            {visibleEntries.map((entry) => (
              <Text
                key={entry.name}
                as="div"
                tone="inherit"
                {...surfaceAttributes(
                  { frame: "pane", edge: "bottom" },
                  "flex items-center gap-2 py-1.5",
                )}
              >
                {entry.kind === "directory" ? (
                  <Folder className="icon-sm shrink-0" />
                ) : (
                  <File className="icon-sm shrink-0" />
                )}
                {entry.kind === "directory" ? (
                  <Button
                    variant="item"
                    className="min-w-0 flex-1 justify-start"
                    disabled={busy}
                    onClick={() => {
                      try {
                        void load(sftpPath(path, entry.name));
                      } catch (reason) {
                        setError(sanitizeConnectionError(errorText(reason)));
                      }
                    }}
                  >
                    <OverflowTooltip label={entry.name}>
                      <Text size="inherit" tone="inherit" truncate>
                        {entry.name}
                      </Text>
                    </OverflowTooltip>
                  </Button>
                ) : (
                  <OverflowTooltip label={entry.name}>
                    <Text size="inherit" tone="inherit" truncate className="min-w-0 flex-1">
                      {entry.name}
                    </Text>
                  </OverflowTooltip>
                )}
                {entry.kind === "symlink" ? (
                  <Link
                    aria-label={t("Symlink; not followed")}
                    role="img"
                    className="icon-sm shrink-0"
                    tone="muted"
                  />
                ) : entry.kind === "file" ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    disabled={busy}
                    label={`${t("Download")} ${entry.name}`}
                    onClick={() =>
                      void act(async (id) => {
                        const destination = await save({
                          defaultPath: entry.name,
                          title: t("Save download"),
                        });
                        if (!destination || !canContinue(id)) return;
                        const remotePath = sftpPath(path, entry.name);
                        const ticket = await approve({
                          kind: "sftpDownload",
                          operationId: id,
                          remotePath,
                          localPath: destination,
                        });
                        if (ticket === null || !canContinue(id)) return;
                        await downloadSftp(connectionId, remotePath, destination, id, ticket);
                        if (mounted.current) setStatus(t("Downloaded"));
                      })
                    }
                  >
                    <Download className="icon-sm" />
                  </Button>
                ) : null}
              </Text>
            ))}
            {loaded && !entries.length ? (
              <EmptyState size="inline" description={t("Empty directory")} />
            ) : null}
            {loaded && entries.length > 0 && visibleEntries.length === 0 ? (
              <EmptyState
                size="inline"
                kind="filtered"
                description={t("No matching files")}
                onReset={() => setFileSearch("")}
              />
            ) : null}
          </div>
        </div>
      </Sheet>
      {proxy.dialog}
    </>
  );
}
