import { useState } from "react";
import { t } from "../../../../../shared/i18n";
import { openExternal } from "../../../../../platform/tauri/openExternal";
import { Button } from "../../../../../shared/ui/Button";
import { InlineError, InlineMessage } from "../../../../../shared/ui/InlineError";
import { PasswordField } from "../../../../../shared/ui/PasswordField";
import { SectionLabel } from "../../../../../shared/ui/SectionLabel";
import { TextField } from "../../../../../shared/ui/TextField";
import { Text } from "../../../../../shared/ui/Text";
import { isXResourceId } from "../../../../../integrations/social/adapters/x-identifiers";
import { xHandoff, type XDestination } from "../../../../../integrations/social/x-handoff";
import type { SocialAccount } from "../../../model/social";
import type { SocialClient } from "../../../model/socialClient";
import { accountBlockedReason } from "../blockedReason";
import { useAccountWrite } from "../useAccountWrite";
import { BrowserInboxHandoff } from "./BrowserInboxHandoff";
import { XApiActions } from "./XApiActions";
import { XPostActions } from "./XPostActions";
import { ToolIndex, useToolIndex, type ToolTask } from "./ToolIndex";
import { XListActions } from "./XListActions";
import { XProfileEditor } from "./XProfileEditor";
import "./x.css";

type Props = {
  account: SocialAccount;
  client: SocialClient;
  disabled: boolean;
};

/** Every X page the owner finishes in the browser, each with one line on what happens there. */
function destinations(): {
  value: XDestination;
  label: string;
  hint: string;
}[] {
  return [
    {
      value: "connect",
      label: t("Connect account"),
      hint: t("Sign in to X in your browser, then connect the account here."),
    },
    {
      value: "signup",
      label: t("Create account"),
      hint: t("Create the account on X. X asks you to verify yourself, so you do it there."),
    },
    {
      value: "profile",
      label: t("Edit profile"),
      hint: t("Change your name, bio and photos on X."),
    },
    {
      value: "publish",
      label: t("Publishing"),
      hint: t("Write and publish a post on X."),
    },
    { value: "post", label: t("Open post"), hint: t("Open one post on X.") },
    {
      value: "messages",
      label: t("Direct messages"),
      hint: t("Read and answer direct messages on X."),
    },
    {
      value: "audience",
      label: t("Audience"),
      hint: t("See your followers and audience settings on X."),
    },
    {
      value: "lists",
      label: t("X lists"),
      hint: t("Create and manage lists on X."),
    },
    {
      value: "analytics",
      label: t("Analytics"),
      hint: t("See post analytics in X's creator studio."),
    },
    {
      value: "earnings",
      label: t("Creator earnings"),
      hint: t("See creator earnings in X's creator studio."),
    },
    {
      value: "live",
      label: "X Live Studio",
      hint: t("Start a live broadcast in X Live Studio, then save its stream details here."),
    },
    {
      value: "spaces",
      label: t("Spaces"),
      hint: t("Read X's help page about Spaces."),
    },
  ];
}

export function XAccountActions({ account, client, disabled }: Props) {
  const index = useToolIndex();
  const props = { account, client, disabled: disabled || account.paused };
  const api = account.connection !== "browser" && !!account.xApiProduct && account.connected;
  const tasks: ToolTask[] = [];
  if (account.connected) {
    tasks.push(
      {
        id: "profile",
        group: "profile",
        label: t("Edit profile"),
        panel: <XProfileEditor client={client} accountId={account.id} disabled={disabled} />,
      },
      {
        id: "follow",
        group: "messages",
        label: t("Follow an account"),
        panel: (
          <XProfileEditor client={client} accountId={account.id} followOnly disabled={disabled} />
        ),
      },
    );
    if (api || account.connection === "browser")
      tasks.push({
        id: "posts",
        group: "content",
        label: t("Manage posts"),
        panel: <XPostActions {...props} />,
      });
  }
  if (api) {
    tasks.push(
      {
        id: "relationships",
        group: "messages",
        label: t("Manage accounts by ID"),
        panel: <XPostActions {...props} targetType="user" />,
      },
      { id: "lists", group: "messages", label: t("X lists"), panel: <XListActions {...props} /> },
      {
        id: "spaces",
        group: "live",
        label: t("Spaces"),
        panel: <XApiActions {...props} view="spaces" />,
      },
    );
    if (account.xApiProduct === "enterprise")
      tasks.push({
        id: "insights",
        group: "insights",
        label: t("Analytics"),
        panel: <XApiActions {...props} view="insights" />,
      });
  }
  const groups = {
    connect: "profile",
    signup: "profile",
    profile: "profile",
    publish: "content",
    post: "content",
    messages: "messages",
    audience: "messages",
    lists: "messages",
    analytics: "insights",
    earnings: "insights",
    live: "live",
    spaces: "live",
  } as const;
  for (const { value, label, hint } of destinations()) {
    tasks.push({
      id: "open-" + value,
      group: groups[value],
      label: value === "spaces" ? t("Spaces help") : t("{p0} on X", { p0: label }),
      transient: value === "live",
      panel: (
        <XHandoff
          account={account}
          client={client}
          disabled={disabled}
          destination={value}
          hint={hint}
        />
      ),
    });
  }
  return <ToolIndex tasks={tasks} index={index} />;
}

function XHandoff({
  account,
  client,
  disabled,
  destination,
  hint,
}: Props & { destination: XDestination; hint: string }) {
  const [target, setTarget] = useState("");
  const [streamServer, setStreamServer] = useState("");
  const [streamKey, setStreamKey] = useState("");
  const [keySaved, setKeySaved] = useState(false);
  const { failureTitle, details, is, write } = useAccountWrite(t("Could not open the link."));
  const needsTarget = destination === "post";
  const chat = destination === "messages" && account.connection === "browser" && account.connected;
  const open = async () => {
    await openExternal(
      xHandoff(destination, needsTarget ? target : undefined, account.platformId).url,
    );
  };
  return (
    <div className="social-x-stack">
      <div className="social-x-group">
        <Text as="p" size="secondary">
          {hint}
        </Text>
        {needsTarget ? (
          <TextField
            label={t("Post ID")}
            description={t("The number at the end of the post's link on x.com.")}
            inputMode="numeric"
            value={target}
            onChange={(event) => setTarget(event.currentTarget.value)}
          />
        ) : null}
        <BrowserInboxHandoff
          accountId={account.id}
          client={client}
          disabled={disabled}
          visible={chat}
          instruction={t("Continue in the X browser window.")}
        />
        {!chat ? (
          <Button
            variant="primary"
            size="sm"
            className="self-start"
            loading={is("open")}
            disabled={needsTarget && !isXResourceId(target)}
            disabledReason={t("Enter a valid post ID first.")}
            onClick={() => void write("open", open).catch(() => undefined)}
          >
            {t("Open in browser")}
          </Button>
        ) : null}
        {!chat && failureTitle ? <InlineError details={details}>{failureTitle}</InlineError> : null}
      </div>
      {destination === "live" && account.connected ? (
        <div className="social-x-group">
          <SectionLabel variant="inline" size="secondary" as="h4">
            {t("Stream details")}
          </SectionLabel>
          <TextField
            label={t("Stream server")}
            description={t(
              "Copy the server and key from X Live Studio. If you saved only a key before, save both again to stream from Posts → Live.",
            )}
            value={streamServer}
            placeholder="rtmps://"
            autoComplete="off"
            disabled={disabled || is("key")}
            onChange={(event) => {
              setStreamServer(event.currentTarget.value);
              setKeySaved(false);
            }}
          />
          <PasswordField
            label={t("X stream key")}
            value={streamKey}
            autoComplete="off"
            disabled={disabled || is("key")}
            onChange={(event) => {
              setStreamKey(event.currentTarget.value);
              setKeySaved(false);
            }}
          />
          <Button
            variant="secondary"
            size="sm"
            className="self-start"
            disabled={disabled || !streamServer.trim() || !streamKey.trim()}
            disabledReason={
              disabled ? accountBlockedReason(true) : t("Enter the stream server and key first.")
            }
            loading={is("key")}
            onClick={() =>
              void write("key", async () => {
                await client.saveXLiveKey(account.id, streamKey.trim(), streamServer.trim());
                setStreamServer("");
                setStreamKey("");
                setKeySaved(true);
              })
            }
          >
            {t("Save stream credentials")}
          </Button>
          {keySaved ? <InlineMessage tone="success">{t("Stream key saved")}</InlineMessage> : null}
        </div>
      ) : null}
    </div>
  );
}
