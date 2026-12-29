import { presentRemoteError } from "../../connections/public/remoteFailure";
import { Button } from "../../../shared/ui/Button";
import { TextareaField } from "../../../shared/ui/TextareaField";
import { t, useLocale } from "../../../shared/i18n/git";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { Text } from "../../../shared/ui/Text";
import { WorkingIndicator } from "../../../shared/ui/WorkingIndicator";
import { WandSparkles, X } from "../../../shared/ui/icons";
import { useEffect, useRef, useState } from "react";
import { generateCommitMessage } from "../model/gitTextGeneration";

type Busy = "stash" | "commit" | "switch" | "check" | null;

type Props = {
  cwd: string;
  branch: string;
  creating?: boolean;
  reason?: "overwrite" | "clean-tree";
  prepared?: "stash" | "commit" | "clean" | "uncertain" | null;
  disabled?: boolean;
  busy: Busy;
  error?: string | null;
  /** Files git says the switch would overwrite; empty when it named none. */
  files?: readonly string[];
  onStash: () => void;
  onCommit: (message: string) => void;
  onRetrySwitch?: () => void;
  onCheckStatus?: () => void;
  onCancel: () => void;
};

export function SwitchBranchDialog({
  cwd,
  branch,
  creating = false,
  reason = "overwrite",
  prepared = null,
  disabled = false,
  busy,
  error,
  files = [],
  onStash,
  onCommit,
  onRetrySwitch,
  onCheckStatus,
  onCancel,
}: Props) {
  useLocale();
  const [message, setMessage] = useState("");
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const generateAbortRef = useRef<AbortController | null>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const trimmed = message.trim();
  const locked = Boolean(busy) || generating || disabled;
  const canCommit = trimmed.length > 0 && !locked && !prepared;

  useEffect(() => {
    if (!prepared) messageRef.current?.focus();
  }, [prepared]);

  useEffect(
    () => () => {
      if (generateAbortRef.current) {
        generateAbortRef.current.abort();
        generateAbortRef.current = null;
        setGenerating(false);
      }
    },
    [cwd],
  );

  const generate = async () => {
    if (locked || generateAbortRef.current || prepared) return;
    const controller = new AbortController();
    generateAbortRef.current = controller;
    setGenerating(true);
    setGenerateError(null);
    try {
      const generated = await generateCommitMessage(cwd, undefined, controller.signal);
      if (!controller.signal.aborted) setMessage(generated);
    } catch (err) {
      if (!controller.signal.aborted) {
        setGenerateError(presentRemoteError(err, { explicit: true }));
      }
    } finally {
      if (generateAbortRef.current === controller) {
        generateAbortRef.current = null;
        setGenerating(false);
        messageRef.current?.focus();
      }
    }
  };

  const cancelGenerate = () => {
    generateAbortRef.current?.abort();
    generateAbortRef.current = null;
    setGenerating(false);
    messageRef.current?.focus();
  };

  const description =
    prepared === "uncertain"
      ? t(
          "We couldn’t confirm whether your changes were saved. Refresh Git status before switching to “{p0}”.",
          { p0: branch },
        )
      : prepared === "clean"
        ? t("Your working tree is now clean. Try switching to “{p0}” again.", { p0: branch })
        : prepared
          ? prepared === "stash"
            ? t("Your changes were stashed, but switching to “{p0}” failed. Try switching again.", {
                p0: branch,
              })
            : t(
                "Your changes were committed, but switching to “{p0}” failed. Try switching again.",
                { p0: branch },
              )
          : reason === "clean-tree"
            ? creating
              ? t("Commit or stash your local changes before creating “{p0}”.", { p0: branch })
              : t("Commit or stash your local changes before switching to “{p0}”.", { p0: branch })
            : creating
              ? t(
                  "Creating “{p0}” would overwrite your local changes. Stash them for later, or commit them on this branch first.",
                  { p0: branch },
                )
              : t(
                  "Switching to “{p0}” would overwrite your local changes. Stash them for later, or commit them on this branch first.",
                  { p0: branch },
                );

  return (
    <Modal
      size="sm"
      title={t("Uncommitted changes")}
      description={description}
      onClose={() => {
        if (!busy && !generating) onCancel();
      }}
      footer={
        <ModalActions>
          <Button
            variant="ghost"
            motion="none"
            type="button"
            disabled={Boolean(busy) || generating}
            disabledReason={
              busy
                ? t("Wait for the current operation to finish")
                : generating
                  ? t("Generating message…")
                  : undefined
            }
            onClick={onCancel}
          >
            {t("Cancel")}
          </Button>
          {prepared === "uncertain" ? (
            <Button
              variant="primary"
              motion="none"
              type="button"
              loading={busy === "check"}
              disabled={Boolean(busy) || disabled || !onCheckStatus}
              disabledReason={
                busy || disabled ? t("Wait for the current operation to finish") : undefined
              }
              onClick={() => onCheckStatus?.()}
            >
              {t("Refresh")}
            </Button>
          ) : prepared ? (
            <Button
              variant="primary"
              motion="none"
              type="button"
              loading={busy === "switch"}
              disabled={Boolean(busy) || disabled || !onRetrySwitch}
              disabledReason={
                busy || disabled ? t("Wait for the current operation to finish") : undefined
              }
              onClick={() => onRetrySwitch?.()}
            >
              {t("Try again")}
            </Button>
          ) : (
            <>
              {/* Emphasis stays on Stash & switch: it must not move under the pointer as the user types. */}
              <Button
                variant="secondary"
                motion="none"
                type="button"
                loading={busy === "commit"}
                shortcut="Mod+Enter"
                disabled={!canCommit}
                disabledReason={
                  disabled
                    ? t("Wait for the current operation to finish")
                    : !trimmed && !busy && !generating
                      ? t("Write a commit message to commit and switch")
                      : undefined
                }
                onClick={() => onCommit(trimmed)}
              >
                {t("Commit & switch")}
              </Button>
              <Button
                variant="primary"
                motion="none"
                type="button"
                loading={busy === "stash"}
                disabled={locked}
                disabledReason={
                  busy || disabled
                    ? t("Wait for the current operation to finish")
                    : generating
                      ? t("Generating message…")
                      : undefined
                }
                onClick={onStash}
              >
                {t("Stash & switch")}
              </Button>
            </>
          )}
        </ModalActions>
      }
    >
      <div aria-busy={Boolean(busy) || generating} className="flex flex-col gap-3">
        {!prepared && files.length > 0 ? (
          <div className="flex min-w-0 flex-col gap-1">
            <Text
              as="div"
              size="caption"
              tone="muted"
              leading="tight"
              className="max-h-32 overflow-y-auto"
            >
              {files.map((file) => (
                <p key={file} className="font-mono break-all">
                  {file}
                </p>
              ))}
            </Text>
          </div>
        ) : null}
        {!prepared ? (
          <div className="flex min-w-0 flex-col gap-1">
            <TextareaField
              hideLabel
              label=""
              ref={messageRef}
              autosize
              minRows={1}
              maxRows={8}
              value={message}
              placeholder={t("Commit message")}
              disabled={locked}
              aria-label={t("Commit message")}
              className="w-full"
              onChange={(event) => setMessage(event.target.value)}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && canCommit) {
                  event.preventDefault();
                  onCommit(trimmed);
                }
              }}
            />
            <div className="flex items-center justify-end gap-1">
              {generating ? <WorkingIndicator label={t("Working")} /> : null}
              <Button
                iconOnly
                variant="ghost"
                size="sm"
                motion="none"
                type="button"
                label={
                  generating ? t("Stop commit message generation") : t("Generate commit message")
                }
                disabled={Boolean(busy) || disabled}
                disabledReason={
                  busy || disabled ? t("Wait for the current operation to finish") : undefined
                }
                onClick={() => (generating ? cancelGenerate() : void generate())}
                className="self-end"
              >
                {generating ? (
                  <X className="icon-sm" strokeWidth={1.5} />
                ) : (
                  <WandSparkles className="icon-sm" strokeWidth={1.5} />
                )}
              </Button>
            </div>
          </div>
        ) : null}

        {generateError ? (
          <ErrorNotice
            variant="banner"
            title={t("Couldn’t generate a commit message")}
            detail={generateError}
          />
        ) : null}
        {error ? (
          <ErrorNotice variant="banner" title={t("Couldn’t switch branch")} detail={error} />
        ) : null}
      </div>
    </Modal>
  );
}
