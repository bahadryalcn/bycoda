import { useEffect, type ComponentProps, type ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { errorText } from "../../../shared/lib/errors";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import type { HarnessId, UsageLimit } from "../model/session";
import { ComposerNoticeStack } from "./ComposerNoticeStack";
import { recheckSessionFolderState } from "./recheckSessionFolderState";
import { NoticeActionButton, TranscriptNotice } from "./TranscriptNotice";
import { UsageLimitNotice } from "./UsageLimitNotice";

type ProviderAccountProvider = NonNullable<ComponentProps<typeof UsageLimitNotice>["provider"]>;

export type ComposerFeedback = string | { title: string; detail: string } | null;

/** Only a native clipboard access failure expires. File and draft errors need recovery. */
export function isClipboardWarning(feedback: ComposerFeedback | undefined) {
  return (
    feedback != null &&
    typeof feedback !== "string" &&
    (feedback.detail === "The clipboard could not be read on this system." ||
      feedback.detail === "The clipboard could not be read.")
  );
}

type Props = {
  /** Pane-level notices (interrupted turn, provider retry), rendered first. */
  leading?: ReactNode;
  usageLimit?: UsageLimit;
  harness?: HarnessId;
  accountProvider?: ProviderAccountProvider;
  providerAccountId?: string;
  modelId?: string;
  /** Runs a parent-owned mutation only while the composer's parent input is still current. */
  guard: (run: () => void) => void;
  onUsageLimitResume?: () => void;
  usageLimitResumeDisabled?: boolean;
  onUsageLimitResumeAtReset?: (enabled: boolean) => void;
  onUsageLimitDismiss?: () => void;
  onSelectProviderAccount?: (provider: ProviderAccountProvider, accountId: string) => void;
  onSwitchModel?: () => void;
  onContinueWithModel?: (harness: HarnessId, modelId: string) => void;
  pasteError?: ComposerFeedback;
  /** Recovery action for the paste error (microphone settings). */
  pasteErrorAction?: ReactNode;
  sessionFolderError: ComposerFeedback;
  sessionFolderMutationBlocked: boolean;
  onSessionFolderRecovered: (message: ComposerFeedback) => void;
};

/** The one stack above the composer card: every composer notice renders here, in stable order. */
export function ComposerNotices({
  leading,
  usageLimit,
  harness,
  accountProvider,
  providerAccountId,
  modelId,
  guard,
  onUsageLimitResume,
  usageLimitResumeDisabled,
  onUsageLimitResumeAtReset,
  onUsageLimitDismiss,
  onSelectProviderAccount,
  onSwitchModel,
  onContinueWithModel,
  pasteError,
  pasteErrorAction,
  sessionFolderError,
  sessionFolderMutationBlocked,
  onSessionFolderRecovered,
}: Props) {
  const t = useT();
  const recovered = useStableCallback(onSessionFolderRecovered);
  // Read a blocked write's outcome twice while leaving manual recovery available.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- polls native folder mutation state while the composer is blocked
  useEffect(() => {
    if (!sessionFolderMutationBlocked) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = (delay: number) => {
      timer = setTimeout(() => {
        void recheckSessionFolderState().then(
          (message) => {
            if (cancelled) return;
            if (message === null) recovered(null);
            else if (delay < 2000) check(2000);
          },
          () => {
            if (!cancelled && delay < 2000) check(2000);
          },
        );
      }, delay);
    };
    check(500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [sessionFolderMutationBlocked, recovered]);
  return (
    <ComposerNoticeStack>
      {leading}
      {usageLimit ? (
        <UsageLimitNotice
          limit={usageLimit}
          harness={harness}
          provider={accountProvider}
          accountId={providerAccountId}
          modelId={modelId}
          onResume={onUsageLimitResume ? () => guard(onUsageLimitResume) : undefined}
          resumeDisabled={usageLimitResumeDisabled}
          onResumeAtReset={
            onUsageLimitResumeAtReset
              ? (...args) => guard(() => onUsageLimitResumeAtReset(...args))
              : undefined
          }
          onSwitchAccount={
            accountProvider && onSelectProviderAccount
              ? (accountId) => guard(() => onSelectProviderAccount(accountProvider, accountId))
              : undefined
          }
          onSwitchModel={onSwitchModel}
          onContinueWithModel={
            onContinueWithModel
              ? (nextHarness, nextModel) => guard(() => onContinueWithModel(nextHarness, nextModel))
              : undefined
          }
          onDismiss={onUsageLimitDismiss ? () => guard(onUsageLimitDismiss) : undefined}
        />
      ) : null}
      {pasteError && typeof pasteError !== "string" && isClipboardWarning(pasteError) ? (
        <TranscriptNotice kind="warning" title={pasteError.title} detail={pasteError.detail} />
      ) : (
        <ComposerErrorNotice feedback={pasteError} action={pasteErrorAction} />
      )}
      <ComposerErrorNotice
        feedback={sessionFolderError}
        action={
          sessionFolderMutationBlocked ? (
            <NoticeActionButton
              action={{
                label: t("Check again"),
                onClick: () => {
                  void recheckSessionFolderState()
                    .then(onSessionFolderRecovered)
                    .catch((error: unknown) =>
                      onSessionFolderRecovered({
                        title: t("Could not refresh the session folders."),
                        detail: errorText(error),
                      }),
                    );
                },
              }}
            />
          ) : undefined
        }
      />
    </ComposerNoticeStack>
  );
}

function ComposerErrorNotice({
  feedback,
  action,
}: {
  feedback?: ComposerFeedback;
  action?: ReactNode;
}) {
  if (!feedback) return null;
  if (typeof feedback === "string")
    return <TranscriptNotice kind="error" title={feedback} actions={action} />;
  return (
    <ErrorNotice variant="banner" title={feedback.title} detail={feedback.detail} extra={action} />
  );
}
