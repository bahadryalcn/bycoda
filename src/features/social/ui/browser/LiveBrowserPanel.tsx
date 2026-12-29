import { useId, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { useImageObjectUrl } from "../../../../shared/hooks/useImageObjectUrl";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Heading } from "../../../../shared/ui/Heading";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Text } from "../../../../shared/ui/Text";
import { TextField } from "../../../../shared/ui/TextField";
import { Tooltip } from "../../../../shared/ui/Tooltip";
import { useLiveBrowserView, type LiveBrowserViewStatus } from "../../hooks/useLiveBrowserView";
import { useSocialPending } from "../../hooks/useSocialPending";
import type { BrowserViewInput } from "../../model/socialActions";
import type { SocialClient } from "../../model/socialClient";
import { socialQueryScope } from "../../model/socialQuery";

export type LiveBrowserPanelProps = {
  client: SocialClient;
  accountId: string;
  /** Optional display title for the window header (e.g. account name). */
  accountName?: string;
  /** Omit the inner heading and Close button when hosted inside a Sheet that already supplies them. */
  hideHeader?: boolean;
  /** Closing the panel only hides the view. The browser keeps running. */
  onClose(): void;
};

/** Live view of one account's hidden browser window. The owner clicks, types and presses keys here. */
export function LiveBrowserPanel(props: LiveBrowserPanelProps) {
  const [, scope] = socialQueryScope(props.client);
  return <BrowserWindow key={JSON.stringify([scope, props.accountId])} {...props} />;
}

function BrowserWindow({
  client,
  accountId,
  accountName,
  hideHeader = false,
  onClose,
}: LiveBrowserPanelProps) {
  const { frame, status, details, retry, markError } = useLiveBrowserView(client, accountId);
  const frameUrl = useImageObjectUrl(
    frame ? { mime: "image/jpeg", base64: frame.jpegBase64 } : undefined,
  );
  const [text, setText] = useState("");
  const pending = useSocialPending();
  const busy = pending.is("input");
  const canInteract = status === "live" && frame !== null && !busy;
  const statusId = useId();
  const interactionStatusId = status === "live" ? undefined : statusId;
  const busyReason = busy ? t("Wait for the current action to finish.") : undefined;
  const imageRef = useRef<HTMLImageElement>(null);

  const send = (event: BrowserViewInput) =>
    pending.run("input", async () => {
      if (!canInteract || document.hidden) return false;
      try {
        await client.browserViewInput(accountId, event);
        return true;
      } catch (cause) {
        markError(client, accountId, cause);
        return false;
      }
    });

  const sendInput = (event: BrowserViewInput) => {
    void send(event).catch((cause: unknown) => markError(client, accountId, cause));
  };

  // A keyboard or assistive activation (detail 0) has no pointer position, so it clicks the center
  // of the page. Pointer clicks map to the frame's own pixels.
  const onImageClick = (event: MouseEvent<HTMLButtonElement>) => {
    const image = imageRef.current;
    if (!frame || !image) return;
    if (event.detail === 0) {
      sendInput({
        type: "click",
        x: Math.round(frame.width / 2),
        y: Math.round(frame.height / 2),
      });
      return;
    }
    const rect = image.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.round(((event.clientX - rect.left) / rect.width) * frame.width);
    const y = Math.round(((event.clientY - rect.top) / rect.height) * frame.height);
    sendInput({ type: "click", x, y });
  };

  const submitText = async (event: FormEvent) => {
    event.preventDefault();
    if (!text) return;
    if (await send({ type: "type", text })) setText("");
  };

  const message: Record<Exclude<LiveBrowserViewStatus, "error">, string> = {
    connecting: t("Connecting to the browser window…"),
    live: t("Live. Click the page to interact."),
    waiting: t("Waiting for the browser window to start."),
  };

  return (
    <section aria-label={t("Live browser view")} className="flex min-w-0 flex-col gap-3">
      {hideHeader ? null : (
        <header className="flex flex-wrap items-center justify-between gap-2">
          <Heading size="item">{accountName ?? t("Browser window")}</Heading>
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t("Close view")}
          </Button>
        </header>
      )}
      {status === "error" ? (
        <InlineError id={statusId} details={details} retry={{ onRetry: retry }}>
          {t("The live view is unavailable.")}
        </InlineError>
      ) : status !== "live" ? (
        <Text as="p" tone="secondary" id={statusId}>
          {message[status]}
        </Text>
      ) : null}
      {frame ? (
        <Tooltip asChild label={message.live}>
          <Button
            variant="item"
            layout="media"
            type="button"
            disabled={!canInteract}
            disabledReason={busyReason}
            aria-describedby={interactionStatusId}
            onClick={onImageClick}
          >
            <img
              ref={imageRef}
              src={frameUrl}
              alt={t("Live view of the browser window")}
              width={frame.width}
              height={frame.height}
              className="max-w-full h-auto"
            />
          </Button>
        </Tooltip>
      ) : null}
      <form onSubmit={submitText} autoComplete="off" className="flex min-w-0 flex-col gap-2">
        <TextField
          label={t("Text to type")}
          value={text}
          disabled={busy}
          onChange={(event) => setText(event.target.value)}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            size="sm"
            disabled={!canInteract || !text.length}
            disabledReason={busyReason}
            aria-describedby={interactionStatusId}
          >
            {t("Type into the page")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={!canInteract}
            disabledReason={busyReason}
            aria-describedby={interactionStatusId}
            onClick={() => sendInput({ type: "key", key: "Enter" })}
          >
            {t("Press Enter")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={!canInteract}
            disabledReason={busyReason}
            aria-describedby={interactionStatusId}
            onClick={() => sendInput({ type: "key", key: "Tab" })}
          >
            {t("Press Tab")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={!canInteract}
            disabledReason={busyReason}
            aria-describedby={interactionStatusId}
            onClick={() => sendInput({ type: "key", key: "Backspace" })}
          >
            {t("Backspace")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={!canInteract}
            disabledReason={busyReason}
            aria-describedby={interactionStatusId}
            onClick={() => sendInput({ type: "key", key: "Escape" })}
          >
            {t("Escape")}
          </Button>
        </div>
      </form>
    </section>
  );
}
