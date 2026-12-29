import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import type { NoticeAction } from "../../../../shared/ui/Notice";
import { Text } from "../../../../shared/ui/Text";
import { SOCIAL_PLATFORM_NAMES, type SocialPlatform } from "../../model/social";
import { accountBlockedReason } from "./blockedReason";
import type { AccountSignIn } from "./useAccountSignIn";

/**
 * Where one sign-in stands, in one place: what to do now, which account to pick, or what went
 * wrong. It says nothing while no sign-in was started.
 */
export function SignInStatus({
  signIn,
  platform,
  disabled,
  appMissingAction,
}: {
  signIn: AccountSignIn;
  platform: SocialPlatform;
  disabled: boolean;
  /** Another way in when the platform's app is not set up on this computer. */
  appMissingAction?: NoticeAction;
}) {
  const { flow } = signIn;
  return (
    <>
      {flow?.status === "waiting" ? (
        <InlineMessage tone="info">
          {flow.kind === "oauth"
            ? t("Allow access in your browser. This updates by itself.")
            : flow.source === "existing-chrome"
              ? t("Waiting for you")
              : t("Sign in in the window that opened, then close it. This updates by itself.")}
        </InlineMessage>
      ) : null}
      {flow?.status === "checking" ? (
        <LoadingText delay={false}>{t("Checking…")}</LoadingText>
      ) : null}
      {flow?.candidates.length ? (
        <div className="social-stack" role="group" aria-label={t("Choose the account to connect")}>
          <Text as="p">{t("Which account do you want to connect?")}</Text>
          <div className="social-tag-line">
            {flow.candidates.map((candidate) => (
              <Button
                key={candidate.id}
                variant="secondary"
                size="sm"
                loading={signIn.isChoosing(candidate.id)}
                disabled={disabled || signIn.busy}
                disabledReason={accountBlockedReason(disabled)}
                onClick={() => void signIn.choose(candidate.id)}
              >
                {candidate.name}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      {flow?.status === "connected" ? (
        <InlineMessage tone="success">{t("Connected")}</InlineMessage>
      ) : null}
      {flow?.status === "idle" ? (
        <InlineMessage tone="neutral">{t("Not checked")}</InlineMessage>
      ) : null}
      {flow?.status === "expired" ? (
        <InlineMessage tone="warning">{t("The sign-in expired. Start again.")}</InlineMessage>
      ) : null}
      {flow?.status === "failed" ? (
        <InlineError details={flow.error}>{t("Sign-in failed. Start sign-in again.")}</InlineError>
      ) : null}
      {signIn.appMissing ? (
        <InlineMessage tone="warning" action={appMissingAction}>
          {t("{p0} needs its own app set up on this computer before this sign-in works.", {
            p0: SOCIAL_PLATFORM_NAMES[platform],
          })}
        </InlineMessage>
      ) : null}
      {signIn.pollFailed && flow ? (
        <InlineError
          retry={{
            onRetry: () => void signIn.check(flow.accountId),
            label: t("Check connection"),
            pending: signIn.checking,
          }}
        >
          {t("Could not reach this computer.")}
        </InlineError>
      ) : null}
      {signIn.failure ? (
        <InlineError details={signIn.failure.details}>{signIn.failure.title}</InlineError>
      ) : null}
    </>
  );
}
