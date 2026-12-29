import { presentRemoteError } from "../../../../connections/public/remoteFailure";
import { InlineError, InlineMessage } from "../../../../../shared/ui/InlineError";
import { useEffect, useRef, useState } from "react";
import { t } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { DescriptionItem, DescriptionList } from "../../../../../shared/ui/DescriptionList";
import { Text } from "../../../../../shared/ui/Text";
import { TextField } from "../../../../../shared/ui/TextField";
import type { SocialAccount, SocialTelegramChannelReview } from "../../../model/social";
import type { SocialClient } from "../../../model/socialClient";
import { accountBlockedReason } from "../blockedReason";

export type TelegramChannelConnectProps = {
  client: SocialClient;
  /** The saved channel account, or undefined while the form is used to add one. */
  account?: SocialAccount;
  /** The account to connect. It may create the record first. */
  prepare(): Promise<string>;
  disabled: boolean;
  onConnected(accountId: string): void;
};

/**
 * Connects a Telegram channel: find it, then connect exactly the channel that was found. The
 * finding expires; a connect after expiry is refused here and by the Host.
 * No token is typed here. The Host holds the bot credential.
 */
export function TelegramChannelConnect({
  client,
  account,
  prepare,
  disabled,
  onConnected,
}: TelegramChannelConnectProps) {
  const connected = account?.connected === true;
  const savedChannel = connected ? account.platformId : "";
  const [target, setTarget] = useState(savedChannel);
  const [review, setReview] = useState<SocialTelegramChannelReview>();
  const [pending, setPending] = useState<"inspect" | "connect">();
  const [problem, setProblem] = useState<{ title: string; details?: string }>();
  const occupied = useRef(false);
  const generation = useRef(0);

  // Another account (or a changed connection) starts from its own state; late results are dropped.
  const accountKey = `${account?.id ?? ""}|${connected}|${account?.platformId ?? ""}`;
  const [seenKey, setSeenKey] = useState(accountKey);
  if (seenKey !== accountKey) {
    setSeenKey(accountKey);
    setReview(undefined);
    setProblem(undefined);
    setTarget(savedChannel);
  }
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Marks Host requests in flight for the previous account as stale, so their results are dropped.
  useEffect(() => {
    generation.current++;
  }, [accountKey]);

  // A view that unmounts (for example when the owner switches account) never publishes a late result.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Marks Host requests in flight as stale when this view unmounts.
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Runs the timer of the Host's review deadline while a review is on screen.
  useEffect(() => {
    if (!review) return;
    const timer = setTimeout(
      () => {
        setReview(undefined);
        setProblem({ title: t("This result expired. Find the channel again.") });
      },
      Math.max(0, review.expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [review]);

  const busy = !!pending || disabled;
  const run = async (kind: "inspect" | "connect", action: () => Promise<void>) => {
    if (busy || occupied.current) return;
    occupied.current = true;
    setPending(kind);
    setProblem(undefined);
    try {
      await action();
    } catch (cause) {
      setProblem({
        title: t(
          "The channel could not be verified. Check the bot's channel administrator rights and find it again.",
        ),
        details: presentRemoteError(cause, { explicit: true }),
      });
    } finally {
      occupied.current = false;
      setPending(undefined);
    }
  };

  const inspect = () =>
    void run("inspect", async () => {
      const requested = generation.current;
      setReview(undefined);
      const observed = await client.tokenInspect(await prepare(), target.trim());
      if (generation.current === requested) setReview(observed);
    }).catch(() => undefined);

  const connect = () =>
    void run("connect", async () => {
      if (!review || Date.now() >= review.expiresAt) {
        setReview(undefined);
        setProblem({ title: t("This result expired. Find the channel again.") });
        return;
      }
      const approved = review;
      setReview(undefined);
      const accountId = await prepare();
      await client.tokenConnect(accountId, approved.reviewId);
      onConnected(accountId);
    }).catch(() => undefined);

  return (
    <div className="social-stack social-sign-in">
      <Text as="p" tone="secondary">
        {t(
          "Add this computer's bot to the channel as an administrator that may post, then find it.",
        )}
      </Text>
      <div className="social-field-row">
        <TextField
          label={t("Telegram channel ID or public username")}
          value={target}
          maxLength={100}
          disabled={busy}
          placeholder="@bycoda"
          onChange={(event) => {
            generation.current++;
            setTarget(event.currentTarget.value);
            setReview(undefined);
            setProblem(undefined);
          }}
        />
        <Button
          variant={review ? "secondary" : "primary"}
          size="sm"
          loading={pending === "inspect"}
          disabled={busy || !target.trim()}
          disabledReason={
            busy
              ? accountBlockedReason(disabled)
              : t("Enter the channel first, for example @bycoda.")
          }
          onClick={inspect}
        >
          {t("Find channel")}
        </Button>
      </div>
      {review ? (
        <>
          <DescriptionList size="sm">
            <DescriptionItem term={t("Channel")}>
              {review.channelName} ({review.channelId})
            </DescriptionItem>
            <DescriptionItem term={t("Bot")}>
              {review.botName} ({review.botId})
            </DescriptionItem>
          </DescriptionList>
          <InlineMessage tone="info" live="off">
            {t(
              "Posts go to this channel. Private messages and channel monitoring need a separate account.",
            )}
          </InlineMessage>
          <Button
            variant="primary"
            size="sm"
            className="self-start"
            loading={pending === "connect"}
            disabled={busy}
            disabledReason={accountBlockedReason(disabled)}
            onClick={connect}
          >
            {connected ? t("Reconnect") : t("Connect")}
          </Button>
        </>
      ) : null}
      {problem ? <InlineError details={problem.details}>{problem.title}</InlineError> : null}
    </div>
  );
}
