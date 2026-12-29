import { useState } from "react";
import { t } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { Divider } from "../../../../../shared/ui/Divider";
import { FieldGroup } from "../../../../../shared/ui/FieldGroup";
import { InlineError, InlineMessage } from "../../../../../shared/ui/InlineError";
import type { Capability, SocialAccount } from "../../../model/social";
import type { HostProject } from "../../../../connections/public/protocol";
import type { SocialBrowserIntent } from "../../../model/socialBrowser";
import type { SocialClient } from "../../../model/socialClient";
import { accountBlockedReason } from "../blockedReason";
import { useAccountWrite } from "../useAccountWrite";
import { InstagramAccountMentions } from "./InstagramAccountMentions";
import { InstagramDirectComposer, prefillInstagramDirect } from "./InstagramDirectComposer";
import { InstagramEarningsPanel } from "./InstagramEarningsPanel";
import { InstagramFollowersPanel } from "./InstagramFollowersPanel";
import { InstagramHighlightsPanel } from "./InstagramHighlightsPanel";
import { InstagramInsightsPanel } from "./InstagramInsightsPanel";
import { InstagramLiveProducer } from "./InstagramLiveProducer";
import { InstagramManagementRequests } from "./InstagramManagementRequests";
import { InstagramPostsPanel } from "./InstagramPostsPanel";
import { InstagramProfileEditor } from "./InstagramProfileEditor";
import "./instagram.css";

import { ToolIndex, useToolIndex, type ToolTask } from "./ToolIndex";

export function InstagramAccountTools({
  client,
  account,
  capabilities,
  projects,
  disabled,
}: {
  client: SocialClient;
  account: SocialAccount;
  capabilities: Capability[];
  projects: readonly HostProject[];
  disabled: boolean;
}) {
  const index = useToolIndex();
  const browser = account.connection === "browser" && account.connected;
  const available = (operation: Capability["operation"]) =>
    capabilities.some((row) => row.operation === operation && row.status === "available");
  const analytics = available("analytics");
  const signedMentions = available("webhook");
  const messageStart = available("message.start");
  const tasks: ToolTask[] = [];
  const common = { client, accountId: account.id, disabled };
  if (analytics)
    tasks.push({
      id: "insights",
      group: "insights",
      label: t("Insights"),
      panel: <InstagramInsightsPanel {...common} />,
    });
  if (browser || signedMentions)
    tasks.push({
      id: "mentions",
      group: "messages",
      label: t("Mentions"),
      panel: <InstagramAccountMentions {...common} browser={browser} />,
    });
  if (browser) {
    if (messageStart)
      tasks.push({
        id: "messages",
        group: "messages",
        label: t("New message"),
        panel: (
          <InstagramDirectComposer
            account={account}
            client={client}
            projects={projects}
            disabled={disabled}
          />
        ),
      });
    tasks.push(
      {
        id: "requests",
        group: "reviews",
        label: t("Requests"),
        panel: (
          <InstagramManagementRequests
            {...common}
            onReviewMessage={(input) => {
              const loaded =
                messageStart &&
                projects.some(
                  (project) =>
                    (!input.projectId || project.id === input.projectId) &&
                    account.grants[project.id]?.includes("message"),
                ) &&
                prefillInstagramDirect(client, account, input);
              if (loaded) index.open("messages");
              return loaded;
            }}
          />
        ),
      },
      {
        id: "posts",
        group: "content",
        label: t("Posts"),
        panel: <InstagramPostsPanel {...common} />,
      },
      {
        id: "followers",
        group: "messages",
        label: t("Followers"),
        panel: <InstagramFollowersPanel {...common} />,
      },
      {
        id: "highlights",
        group: "content",
        label: t("Highlights"),
        panel: <InstagramHighlightsPanel {...common} />,
      },
      {
        id: "earnings",
        group: "insights",
        label: t("Earnings"),
        panel: <InstagramEarningsPanel {...common} />,
      },
      {
        id: "live",
        group: "live",
        label: t("Live Producer"),
        panel: <InstagramLiveProducer {...common} />,
      },
    );
  }
  if (account.connection === "browser") {
    const settings = t("Open Instagram profile settings");
    tasks.push({
      id: "profile",
      group: "profile",
      label: browser ? t("Edit profile") : settings,
      panel: (
        <>
          {browser ? (
            <>
              <InstagramProfileEditor {...common} />
              <Divider decorative />
            </>
          ) : null}
          <FieldGroup legend={t("Instagram in browser")}>
            <div className="instagram-actions">
              <InstagramHandoff {...common} intent="instagram-profile" label={settings} />
              <InstagramHandoff
                {...common}
                intent="instagram-professional"
                label={t("Switch to professional account")}
              />
            </div>
          </FieldGroup>
        </>
      ),
    });
    const handoff = (
      id: string,
      group: ToolTask["group"],
      intent: SocialBrowserIntent,
      label: string,
    ) => {
      const task = tasks.find((row) => row.id === id);
      const step = <InstagramHandoff {...common} intent={intent} label={label} />;
      if (task)
        task.panel = (
          <>
            {task.panel}
            {step}
          </>
        );
      else tasks.push({ id, group, label, panel: step });
    };
    handoff("highlights", "content", "instagram-highlights", t("Manage Instagram Highlights"));
    handoff("earnings", "insights", "instagram-monetization", t("Open Instagram monetization"));
    if (!browser) handoff("live", "live", "instagram-live", t("Open Instagram Live Producer"));
  }
  return (
    <div className="instagram-tools">
      <ToolIndex tasks={tasks} index={index} />
    </div>
  );
}

function InstagramHandoff({
  client,
  accountId,
  intent,
  label,
  disabled,
}: {
  client: SocialClient;
  accountId: string;
  intent: SocialBrowserIntent;
  label: string;
  disabled: boolean;
}) {
  const { write, is, failureTitle, details } = useAccountWrite(
    t("Instagram could not complete this action."),
  );
  const [opened, setOpened] = useState(false);
  const open = () => {
    setOpened(false);
    void write(intent, async () => {
      const workflow = await client.browserWorkflowBegin(accountId, intent);
      if (workflow.status !== "awaiting_owner")
        throw new Error(workflow.error ?? t("Instagram could not complete this action."));
      setOpened(true);
    }).catch(() => undefined);
  };
  return (
    <div className="instagram-actions">
      <Button
        size="sm"
        variant="secondary"
        disabled={disabled}
        disabledReason={accountBlockedReason(disabled)}
        loading={is(intent)}
        onClick={open}
      >
        {label}
      </Button>
      {opened ? (
        <InlineMessage>{t("Continue in the Instagram browser window.")}</InlineMessage>
      ) : null}
      {failureTitle ? <InlineError details={details}>{failureTitle}</InlineError> : null}
    </div>
  );
}
