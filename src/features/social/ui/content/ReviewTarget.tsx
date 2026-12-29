import { formatDate, t } from "../../../../shared/i18n";
import { DescriptionItem, DescriptionList } from "../../../../shared/ui/DescriptionList";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Surface } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { publishPayload } from "../../model/publishPayload";
import { accountName } from "../../model/socialAttention";
import type { CampaignVariant, SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { PlatformMark } from "../common/PlatformIcon";
import { ReviewAttachment, type ReviewFiles } from "./ReviewAttachment";

const time = (at: number) =>
  formatDate(at, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  });
function words(key: string) {
  const label = key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/\bid\b/g, "ID");
  return label.charAt(0).toUpperCase() + label.slice(1);
}
function fieldLabels() {
  const labels: Record<string, string> = {
    communityId: t("Community ID"),
    boardId: t("Board ID"),
    boardName: t("Board"),
    playlistId: t("Playlist ID"),
    target: t("Destination"),
    title: t("Title"),
    photoTitle: t("Photo title"),
    subject: t("Subject"),
    kind: t("Type"),
    format: t("Format"),
    flairId: t("Flair ID"),
    privacy: t("Visibility"),
    visibility: t("Visibility"),
    audience: t("Audience"),
    mediaType: t("Media type"),
    mode: t("Publishing mode"),
    allowComment: t("Comments"),
    allowDuet: t("Duet"),
    allowStitch: t("Stitch"),
    brandContent: t("Paid partnership"),
    brandOrganic: t("Brand promotion"),
    isAigc: t("AI-generated"),
    isAiGenerated: t("AI-generated"),
    consent: t("Consent"),
    madeForKids: t("Made for kids"),
    containsSyntheticMedia: t("Synthetic media"),
    categoryId: t("Category ID"),
    photoCoverIndex: t("Cover photo index"),
    autoAddMusic: t("Automatic music"),
    durationSeconds: t("Duration (seconds)"),
    collaborators: t("Collaborators"),
    locationId: t("Location"),
    userTags: t("Tagged people"),
    username: t("Username"),
    mediaIndex: t("Media index"),
    options: t("Options"),
    question: t("Question"),
    poll: t("Poll"),
    duration: t("Duration"),
    durationMinutes: t("Duration (minutes)"),
    description: t("Description"),
    source: t("Source"),
    width: t("Width"),
    height: t("Height"),
    frameRate: t("Frame rate"),
    storyTtl: t("Story duration"),
    locale: t("Language"),
    linkStickerText: t("Link sticker"),
    linkStickerPlacement: t("Sticker placement"),
    captionCenterY: t("Caption position"),
    savedStorySources: t("Story sources"),
    centerX: t("Center X"),
    centerY: t("Center Y"),
  };
  return (key: string) =>
    Object.prototype.hasOwnProperty.call(labels, key) ? labels[key] : words(key);
}
function settingValue(key: string, value: unknown) {
  if (typeof value === "boolean") return value ? t("Yes") : t("No");
  if (typeof value === "number" && (key === "publishAt" || key === "scheduledPublishAt"))
    return time(value);
  if (key === "quotePostId") return "https://x.com/i/status/" + String(value);
  if (
    [
      "privacy",
      "visibility",
      "duration",
      "storyTtl",
      "target",
      "format",
      "mode",
      "mediaType",
      "kind",
    ].includes(key)
  ) {
    switch (value) {
      case "public":
      case "PUBLIC_TO_EVERYONE":
        return t("Public");
      case "private":
      case "SELF_ONLY":
        return t("Private");
      case "unlisted":
        return t("Unlisted");
      case "THREE_DAYS":
        return t("Three days");
      case "FRIENDS_ONLY":
      case "MUTUAL_FOLLOW_FRIENDS":
        return t("Friends only");
      case "link":
        return t("Link");
      case "self":
        return t("Text post");
      case "photo":
        return t("Photo");
      case "short":
        return "Short";
      case "story":
        return t("Story");
      case "inbox":
        return t("Inbox draft");
      case "direct":
        return t("Direct post");
    }
  }
  return String(value);
}
type Row = { term: string; value: string };
const technicalFields = new Set([
  "instagram.userTags.x",
  "instagram.userTags.y",
  "tiktok.mediaType",
  "snapchat.width",
  "snapchat.height",
  "facebook.width",
  "facebook.height",
  "facebook.frameRate",
  "snapchat.linkStickerPlacement.centerX",
  "snapchat.linkStickerPlacement.centerY",
  "snapchat.captionCenterY",
]);

function interactions(settings: CampaignVariant["tiktok"]) {
  if (!settings) return;
  const { allowComment, allowDuet, allowStitch } = settings;
  if (![allowComment, allowDuet, allowStitch].every((value) => typeof value === "boolean")) return;
  if (allowComment) {
    if (allowDuet)
      return allowStitch
        ? t("Comments, duet and stitch on")
        : t("Comments and duet on, stitch off");
    return allowStitch
      ? t("Comments and stitch on, duet off")
      : t("Comments on, duet and stitch off");
  }
  if (allowDuet)
    return allowStitch
      ? t("Comments off, duet and stitch on")
      : t("Duet on, comments and stitch off");
  return allowStitch ? t("Stitch on, comments and duet off") : t("Comments, duet and stitch off");
}
function decision(path: string, value: boolean) {
  switch (path) {
    case "tiktok.brandContent":
      return value ? t("Paid partnership") : t("No paid partnership");
    case "tiktok.brandOrganic":
      return value ? t("Brand promotion") : t("No brand promotion");
    case "tiktok.isAigc":
    case "instagram.isAiGenerated":
      return value ? t("AI-generated") : t("Not AI-generated");
    case "youtube.madeForKids":
      return value ? t("Made for kids") : t("Not made for kids");
    case "youtube.containsSyntheticMedia":
      return value ? t("Synthetic media") : t("No synthetic media");
    case "tiktok.autoAddMusic":
      return value ? t("Automatic music on") : t("Automatic music off");
    case "tiktok.consent":
      return value ? t("Consent given") : t("Consent missing");
  }
}
/** Walk the actual payload. Labels and placement may specialize fields but never select which ones exist. */
function reviewRows(variant: CampaignVariant) {
  const fieldLabel = fieldLabels();
  const header: string[] = [],
    titles: string[] = [],
    rows: Row[] = [],
    technical: Row[] = [],
    decisions: string[] = [];
  const payload = { ...variant, ...publishPayload(variant) };
  const controls = interactions(payload.tiktok);
  if (controls) decisions.push(controls);
  const visit = (key: string, value: unknown, path: string, prefix = "") => {
    if (value === undefined) return;
    const name =
      key === "publishAt" || key === "scheduledPublishAt"
        ? t("Publication time")
        : key === "quotePostId"
          ? t("Quoted post")
          : fieldLabel(key);
    const term = prefix ? [prefix, name].join(" · ") : name;
    if (
      controls &&
      ["tiktok.allowComment", "tiktok.allowDuet", "tiktok.allowStitch"].includes(path)
    )
      return;
    const phrase = typeof value === "boolean" ? decision(path, value) : undefined;
    if (phrase) {
      decisions.push(phrase);
      return;
    }
    if (
      (technicalFields.has(path) && typeof value !== "object") ||
      (path === "tiktok.durationSeconds" && value === 0)
    ) {
      technical.push({ term, value: settingValue(key, value) });
      return;
    }
    if (path === "tiktok.photoCoverIndex" && typeof value === "number") {
      rows.push({ term: t("Cover photo"), value: t("Image {p0}", { p0: value + 1 }) });
      return;
    }
    if (path === "instagram.userTags" && Array.isArray(value) && value.length) {
      value.forEach((tag, index) => {
        const image = tag.mediaIndex ?? 0;
        const term =
          typeof image === "number" && variant.media[image]?.kind === "video"
            ? t("Video {p0}", { p0: image + 1 })
            : t("Image {p0}", { p0: typeof image === "number" ? image + 1 : image });
        rows.push({ term, value: t("Tagged people: {p0}", { p0: tag.username }) });
        for (const [key, entry] of Object.entries(tag)) {
          if (key === "username" || key === "mediaIndex") continue;
          visit(key, entry, path + "." + key, [term, tag.username || index + 1].join(" · "));
        }
      });
      return;
    }
    if (path === "reddit.subreddits" && Array.isArray(value) && value.length) {
      header.push(...value.map((sub) => "r/" + sub));
      return;
    }
    if (
      path === "instagram.collaborators" &&
      Array.isArray(value) &&
      value.length &&
      value.every((item) => typeof item === "string")
    ) {
      rows.push({ term, value: value.join(", ") });
      return;
    }
    if (Array.isArray(value) && !value.length) rows.push({ term, value: t("None") });
    else if (Array.isArray(value)) {
      value.forEach((child, index) => {
        const numbered = value.length === 1 ? term : term + " " + (index + 1);
        if (child && typeof child === "object")
          for (const [nested, entry] of Object.entries(child))
            visit(nested, entry, path + "." + nested, numbered);
        else rows.push({ term: numbered, value: settingValue(key, child) });
      });
    } else if (value && typeof value === "object") {
      for (const [nested, entry] of Object.entries(value))
        visit(nested, entry, path + "." + nested, term);
    } else {
      const display = settingValue(key, value);
      if (path === "youtube.privacy" || path === "tiktok.privacy") header.push(display);
      else if (!prefix && ["title", "photoTitle"].includes(key)) titles.push(display);
      else if (
        !prefix &&
        [
          "boardName",
          "boardId",
          "communityId",
          "playlistId",
          "target",
          "privacy",
          "visibility",
          "audience",
          "mode",
          "format",
        ].includes(key)
      )
        header.push(name + " · " + display);
      else rows.push({ term, value: display });
    }
  };
  variant.media.forEach((item, i) => {
    for (const [field, detail] of Object.entries(item))
      if (!["url", "uploadId", "kind", "title", "alt"].includes(field))
        visit(field, detail, "media." + field, t("Attachment {p0}", { p0: i + 1 }));
  });
  for (const [key, value] of Object.entries(payload)) {
    if (
      ["accountId", "text", "media", "link", "firstComment", "scheduledAt", "factIds"].includes(key)
    )
      continue;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [nested, entry] of Object.entries(value)) {
        if (key === "x" && nested === "thread") continue;
        visit(nested, entry, key + "." + nested);
      }
    } else visit(key, value, key);
  }
  if (payload.youtube && payload.youtube.categoryId === undefined)
    rows.push({ term: t("Category ID"), value: "22" });
  return { header, titles, rows, technical, decisions };
}
/** A review must identify every destination, including accounts outside the current filter. */
export function reviewAccountProblem(accounts: SocialAccount[] | undefined, ids: string[]) {
  if (!accounts) return t("Unknown account");
  if (
    !ids.length ||
    ids.some((id) => !accounts.some((account) => account.id === id && account.name?.trim()))
  )
    return t("Unavailable account");
}

export function ReviewTarget({
  variant: v,
  accounts,
  client,
  files,
}: {
  variant: CampaignVariant;
  accounts: SocialAccount[] | undefined;
  client: SocialClient;
  files: ReviewFiles;
}) {
  const { header, titles, rows, technical, decisions } = reviewRows(v);
  const account = accounts?.find((a) => a.id === v.accountId);
  const duplicate =
    account &&
    accounts?.some(
      (a) =>
        a.id !== account.id && a.name.trim().toLowerCase() === account.name.trim().toLowerCase(),
    );
  const handle = duplicate ? account.platformId?.replace(/^web:[^:]+:/, "") : undefined;
  return (
    <Surface
      as="section"
      variant="card"
      frame="pane"
      radius="card"
      padding="md"
      className="flex min-w-0 flex-col gap-2 wrap-anywhere"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {account ? <PlatformMark platform={account.platform} size="sm" /> : null}
        <Text size="body" weight="medium">
          {accountName(accounts, v.accountId) ?? t("Unknown account")}
        </Text>
        {handle && handle !== account?.name ? (
          <Text size="caption" tone="secondary">
            {handle}
          </Text>
        ) : null}
        {header.map((item, index) => (
          <Text key={index} size="secondary" weight="medium">
            {item}
          </Text>
        ))}
        <Text size="caption" tone="secondary" className="ms-auto">
          {v.scheduledAt ? time(v.scheduledAt) : t("Unscheduled")}
        </Text>
      </div>
      {titles.map((title, index) => (
        <Text weight="medium" className="whitespace-pre-wrap" key={index}>
          {title}
        </Text>
      ))}
      {[v.text, ...(v.x?.thread ?? [])].map((line, index) =>
        line ? (
          <Text as="p" size="body" key={index} className="whitespace-pre-wrap">
            {line}
          </Text>
        ) : null,
      )}
      {v.link ? (
        <Text size="secondary" tone="accent">
          {v.link}
        </Text>
      ) : null}
      {files.attachments.map(({ key, ...props }) => (
        <div key={key} className="flex flex-col gap-1">
          {v.media.length > 1 ? (
            <Text size="caption" tone="secondary">
              {props.item.kind === "image"
                ? t("Image {p0}", { p0: props.index + 1 })
                : t("Attachment {p0}", { p0: props.index + 1 })}
            </Text>
          ) : null}
          <ReviewAttachment {...props} client={client} />
        </div>
      ))}
      {v.firstComment ? (
        <div className="flex min-w-0 flex-col gap-1">
          <SectionLabel as="h3">{t("First comment")}</SectionLabel>
          <Text size="secondary" className="whitespace-pre-wrap">
            {v.firstComment}
          </Text>
        </div>
      ) : null}
      {rows.length ? <Settings rows={rows} /> : null}
      {decisions.length ? <Text size="secondary">{decisions.join(" · ")}</Text> : null}
      {technical.length ? (
        <Disclosure
          variant="compact"
          size="sm"
          summary={t("Technical details")}
          count={technical.length}
        >
          <Settings rows={technical} />
        </Disclosure>
      ) : null}
    </Surface>
  );
}
function Settings({ rows }: { rows: Row[] }) {
  return (
    <DescriptionList size="sm" columns={rows.length > 3 ? "auto" : 1}>
      {rows.map(({ term, value }, index) => (
        <DescriptionItem key={index} term={term}>
          <span className="whitespace-pre-wrap">{value}</span>
        </DescriptionItem>
      ))}
    </DescriptionList>
  );
}
