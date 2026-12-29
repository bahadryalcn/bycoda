import { useState } from "react";
import { useT } from "../../../../../shared/i18n";
import type { HostProject } from "../../../../connections/public/protocol";
import type { SocialAccount } from "../../../model/social";
import type { SocialClient } from "../../../model/socialClient";
import { TikTokChanges, type TikTokChange } from "./TikTokChanges";
import { useTikTokBusiness } from "./TikTokBusiness";
import { TikTokDirectMessage } from "./TikTokDirectMessage";
import { TikTokReadouts } from "./TikTokReadouts";
import { TikTokPrivacy } from "./TikTokPrivacy";
import "./tiktok.css";
import { ToolIndex, useToolIndex, type ToolTask } from "./ToolIndex";
import { TikTokProfile } from "./TikTokProfile";

export type TikTokPanelProps = {
  client: SocialClient;
  accountId: string;
  disabled: boolean;
};

export function TikTokAccountTools({
  client,
  account,
  projects,
  disabled,
  onChanged,
}: {
  client: SocialClient;
  account: SocialAccount;
  projects: HostProject[];
  disabled: boolean;
  onChanged(): void;
}) {
  const t = useT();
  const browser = account.connection === "browser";
  const index = useToolIndex();
  const [drafts, setDrafts] = useState<Record<string, TikTokChange>>({});
  const business = useTikTokBusiness(
    { client, account, disabled },
    browser && ["comments", "comment", "post"].includes(index.current ?? ""),
  );
  const businessConnected = business.data?.connected === true;
  const props = { client, accountId: account.id, disabled };
  const selectChange = (change: TikTokChange) => {
    const id = change.kind.startsWith("comment.")
      ? "comment"
      : change.kind === "live.reply"
        ? "reply"
        : "relationship";
    setDrafts((current) => ({ ...current, [id]: change }));
    index.open(id);
  };
  const read = (view: Parameters<typeof TikTokReadouts>[0]["view"]) => (
    <TikTokReadouts
      {...props}
      view={view}
      selectChange={selectChange}
      onChanged={onChanged}
      businessConnected={businessConnected}
    />
  );
  const change = (id: string, kind: TikTokChange["kind"]) => (
    <TikTokChanges
      {...props}
      accountName={account.name}
      reviewOnly={id === "reviews"}
      active={index.current === id}
      draft={drafts[id] ?? { kind }}
      businessConnected={businessConnected}
      onDraftChange={(value) => setDrafts((current) => ({ ...current, [id]: value }))}
      onQueued={() => {
        setDrafts((current) => ({ ...current, [id]: { kind } }));
        index.open("reviews");
      }}
    />
  );
  const tasks: ToolTask[] = [
    {
      id: "profile",
      group: "profile",
      label: browser ? t("Edit profile") : t("Profile"),
      panel: (
        <TikTokProfile
          {...props}
          browser={browser}
          accountName={account.name}
          onChanged={onChanged}
        />
      ),
    },
    { id: "analytics", group: "insights", label: t("Analytics"), panel: read("analytics") },
  ];
  if (browser)
    tasks.push(
      {
        id: "reviews",
        group: "reviews",
        label: t("TikTok changes"),
        panel: change("reviews", "follow"),
      },
      {
        id: "post",
        group: "content",
        label: t("Manage posts"),
        panel: change("post", "post.edit"),
      },
      { id: "comments", group: "messages", label: t("Comments"), panel: read("comments") },
      {
        id: "comment",
        group: "messages",
        label: t("Manage comments"),
        panel: change("comment", "comment.like"),
      },
      { id: "mentions", group: "messages", label: t("Mentions"), panel: read("mentions") },
      { id: "messages", group: "messages", label: t("Direct messages"), panel: read("messages") },
      {
        id: "compose",
        group: "messages",
        label: t("New message"),
        panel: (
          <TikTokDirectMessage
            {...props}
            account={account}
            projects={projects}
            onChanged={onChanged}
          />
        ),
      },
      { id: "followers", group: "messages", label: t("Followers"), panel: read("followers") },
      {
        id: "relationship",
        group: "messages",
        label: t("Follow or unfollow"),
        panel: change("relationship", "follow"),
      },
      {
        id: "privacy",
        group: "profile",
        label: t("Privacy"),
        panel: <TikTokPrivacy {...props} accountName={account.name} />,
      },
      { id: "earnings", group: "insights", label: t("Earnings"), panel: read("earnings") },
      { id: "live", group: "live", label: t("TikTok LIVE"), panel: read("live") },
      {
        id: "reply",
        group: "live",
        label: t("Reply to LIVE comment"),
        panel: change("reply", "live.reply"),
      },
    );
  return (
    <div className="tiktok-tools">
      <ToolIndex tasks={tasks} index={index} />
    </div>
  );
}
