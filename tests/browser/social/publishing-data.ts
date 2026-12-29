import type {
  BoostRule,
  CalendarOccurrence,
  ClipJob,
  LibraryItem,
  MetricSample,
  PostingSlots,
  PostSet,
  PostSignature,
  PreviewFeedback,
  PreviewLink,
  SocialFeed,
} from "../../../src/features/social/model/publishingKit";
import type {
  CampaignVariant,
  SocialAccount,
  SocialCampaign,
  SocialJob,
  SocialSnapshot,
} from "../../../src/features/social/model/social";
import {
  defaultProgram,
  type ProgramDetail,
  type SocialProgram,
} from "../../../src/features/social/model/socialProgram";
import {
  accountCapabilities,
  platformRequirements,
} from "../../../src/integrations/social/capabilities";

/**
 * ?publishing: a filled publishing workflow (calendar, inspector, kit records, rules, stored metrics
 * and clips). Everything lives in this page; no action reaches a platform. Options of the same query:
 * `publishing=empty` empties every kit list, `share=no-address` has no public address, and
 * `offline` marks the Host as offline.
 */
const query = new URLSearchParams(location.search);
export const publishingFixture = query.has("publishing");
const emptyKit = query.get("publishing") === "empty";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = Date.now();
/** Local wall-clock time on a day relative to today. */
function at(day: number, time: string): number {
  const [hours, minutes] = time.split(":").map(Number);
  const date = new Date(now);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + day,
    hours,
    minutes,
  ).getTime();
}

const PROJECT = "demo";
const IMAGE = `data:image/png;base64,${picture("launch")}`;
const TURKISH =
  "Yılın son büyük güncellemesi yayında! Takvimden sürükle bırak ile yeniden planlama, kanal bazlı metinler ve ekip geri bildirimi artık herkes için açık. Ayrıntılar ve sürüm notları bağlantıda. #ürün #güncelleme";
const GERMAN =
  "Datenschutzfreundliche Veröffentlichungsplanung für Öffentlichkeitsarbeitsabteilungen: Benachrichtigungseinstellungen, Zeitzonenumrechnung und Freigabeverfahren an einem Ort. #Veröffentlichungskalender";

const account = (
  id: string,
  platform: SocialAccount["platform"],
  accountType: SocialAccount["accountType"],
  name: string,
  extra: Partial<SocialAccount> = {},
): SocialAccount => ({
  id,
  platform,
  platformId: `${platform}-1`,
  name,
  accountType,
  scopes: [
    ...new Set(
      Object.values(platformRequirements(platform, accountType)).flatMap(
        (item) => item?.scopes ?? [],
      ),
    ),
  ],
  connected: true,
  accessApproved: true,
  connection: "oauth",
  paused: false,
  executorId: "fixture",
  grants: { [PROJECT]: ["read", "draft", "publish", "reply", "message", "comment"] },
  createdAt: 1,
  ...extra,
});

const accounts: SocialAccount[] = [
  account("p-x", "x", "member", "Demo Labs", { xApiProduct: "enterprise" }),
  account("p-instagram", "instagram", "professional", "demolabs.studio"),
  account(
    "p-linkedin",
    "linkedin",
    "organization",
    "Demo Labs Türkiye Kurumsal İletişim ve Basın Odası",
  ),
  account("p-facebook", "facebook", "page", "Demo Labs Kundenbetreuung"),
  account("p-tiktok", "tiktok", "member", "demolabs"),
];

const variant = (
  accountId: string,
  text: string,
  scheduledAt: number,
  extra: Partial<CampaignVariant> = {},
): CampaignVariant => ({ accountId, text, media: [], scheduledAt, factIds: [], ...extra });
const image = { kind: "image" as const, url: IMAGE, alt: "Launch poster" };

const campaign = (
  id: string,
  name: string,
  variants: CampaignVariant[],
  revision = 1,
): SocialCampaign => ({
  id,
  name,
  projectIds: [PROJECT],
  variants,
  revision,
  paused: false,
  createdAt: now - 3 * DAY,
});

const queued = at(1, "14:00");
const sentAt = at(-1, "09:30");
const failedAt = at(-2, "18:00");
const lateAt = now - 2 * HOUR;
const draftAt = at(2, "10:15");
const comment = "Sürüm notlarının tamamı ve sık sorulan sorular burada: https://demo.test/notes";

const scheduled: { campaign: SocialCampaign; jobs: Partial<SocialJob>[] }[] = [
  {
    campaign: campaign(
      "post-queued",
      "Yıl sonu güncellemesi",
      [
        variant("p-x", "Yılın son güncellemesi yayında. #ürün", queued, { media: [image] }),
        variant("p-instagram", TURKISH, queued, { media: [image], firstComment: comment }),
        variant("p-linkedin", TURKISH, queued, { media: [image], firstComment: comment }),
      ],
      3,
    ),
    jobs: [{}, {}, {}],
  },
  {
    campaign: campaign("post-sent", "Customer story: Northwind", [
      variant(
        "p-instagram",
        "How Northwind plans a month of posts in one hour. #casestudy",
        sentAt,
        {
          media: [image],
          firstComment: comment,
        },
      ),
      variant("p-x", "How Northwind plans a month of posts in one hour.", sentAt),
    ]),
    jobs: [
      { status: "succeeded", platformId: "ig-post-1", url: "https://example.test/p/1" },
      { status: "succeeded", platformId: "x-post-1", url: "https://example.test/x/1" },
    ],
  },
  {
    campaign: campaign("post-failed", "Wartungsfenster", [
      variant("p-facebook", GERMAN, failedAt),
      variant("p-linkedin", GERMAN, failedAt),
    ]),
    jobs: [
      { status: "failed", error: "The Page token expired. Sign in again to publish." },
      { status: "succeeded", platformId: "li-post-1", url: "https://example.test/li/1" },
    ],
  },
  {
    campaign: campaign("post-late", "Öğle hatırlatması", [
      variant("p-linkedin", "Webinar bugün 15:00'te başlıyor, yerinizi ayırtın.", lateAt, {
        link: "https://demo.test/webinar?utm_source=linkedin",
        firstComment: "Kayıt bağlantısı: https://demo.test/webinar",
      }),
    ]),
    jobs: [{}],
  },
  {
    campaign: campaign("post-single", "Friday tip", [
      variant("p-x", "Friday tip: drag a post to another day to move it.", at(2, "09:00")),
    ]),
    jobs: [{}],
  },
  ...["11:00", "12:30", "16:45", "20:00"].map((time, index) => ({
    campaign: campaign(`post-busy-${index}`, `Launch hour ${index + 1}`, [
      variant(["p-x", "p-tiktok", "p-facebook", "p-instagram"][index]!, GERMAN, at(1, time)),
    ]),
    // A program queued the last one, so its time cannot be changed.
    jobs: [index === 3 ? { programId: "program-tips", occurrenceId: "occurrence-queued" } : {}],
  })),
  // Published history, so analytics and the month view have something to show.
  ...Array.from({ length: 12 }, (_, index) => {
    const target = accounts[index % 4]!;
    const time = at(-3 - index * 2, index % 2 ? "13:00" : "18:20");
    return {
      campaign: campaign(`post-history-${index}`, `Release note ${12 - index}`, [
        variant(target.id, `Release note ${12 - index}: ${TURKISH}`, time),
      ]),
      jobs: [
        {
          status: "succeeded" as const,
          platformId: `history-${index}`,
          url: `https://example.test/history/${index}`,
        },
      ],
    };
  }),
];

const drafts: SocialCampaign[] = [
  campaign("post-draft", "Entwurf Freigabeverfahren", [
    variant("p-x", GERMAN, draftAt),
    variant("p-facebook", GERMAN, draftAt),
  ]),
  campaign("post-idea", "Fikir: yıl sonu anketi", [
    variant("p-x", "2027'de ne görmek istersiniz?", 0),
  ]),
];

/** A job sends the revision its key names; the calendar and the inspector tell old jobs by it. */
const jobKey = ({ id, revision }: SocialCampaign, accountId: string) =>
  `campaign:${id}:${revision}:${accountId}`;

function jobsOf({ campaign, jobs }: (typeof scheduled)[number]): SocialJob[] {
  return campaign.variants.map((item, index) => {
    const extra = jobs[index] ?? {};
    return {
      id: `job-${campaign.id}-${item.accountId}`,
      operationId: `operation-${campaign.id}-${index}`,
      dedupeKey: jobKey(campaign, item.accountId),
      accountId: item.accountId,
      projectIds: campaign.projectIds,
      provider: "owner",
      campaignId: campaign.id,
      kind: "publish",
      payload: { text: item.text, media: item.media, link: item.link },
      status: "queued",
      scheduledAt: item.scheduledAt,
      attempts: 0,
      createdAt: campaign.createdAt,
      actorId: "owner",
      ...(extra.status ? { dispatchedAt: item.scheduledAt + 40_000 } : {}),
      ...extra,
    };
  });
}

const firstCommentJob: SocialJob = {
  id: "job-first-comment",
  operationId: "operation-first-comment",
  dedupeKey: "key-first-comment",
  accountId: "p-instagram",
  projectIds: [PROJECT],
  provider: "owner",
  campaignId: "post-sent",
  followUp: {
    parentJobId: "job-post-sent-p-instagram",
    action: "comment",
    source: { kind: "first-comment", campaignId: "post-sent" },
  },
  kind: "comment",
  payload: { text: comment, media: [], postId: "ig-post-1" },
  status: "failed",
  error: "Comments are turned off for this post.",
  scheduledAt: sentAt + 60_000,
  dispatchedAt: sentAt + 90_000,
  attempts: 1,
  createdAt: sentAt + 60_000,
  actorId: "owner",
};

const program = (id: string, name: string, enabled: boolean): SocialProgram => ({
  ...defaultProgram(PROJECT, now),
  id,
  name,
  accountIds: ["p-x", "p-linkedin"],
  revision: 2,
  enabled,
  createdAt: now - 20 * DAY,
  updatedAt: now - DAY,
  executorId: "fixture",
  generationCount: 6,
  imageGenerationCount: 0,
  generationDay: "",
  dailyGenerationCount: 0,
  nextSequence: 6,
  nextAt: at(1, "08:30"),
});
const programs = [
  program("program-tips", "Haftalık ürün ipuçları ve müşteri hikâyeleri", true),
  program("program-digest", "Wochenrückblick", false),
];
const occurrence = (
  id: string,
  owner: SocialProgram,
  time: number,
  status: CalendarOccurrence["status"],
  text?: string,
): CalendarOccurrence => ({
  programId: owner.id,
  projectId: owner.projectId,
  programName: owner.name,
  occurrenceId: id,
  revision: 1,
  at: time,
  accountIds: owner.accountIds,
  platforms: ["x", "linkedin"],
  status,
  text,
});
const occurrences: CalendarOccurrence[] = [
  occurrence("occurrence-review", programs[0]!, at(1, "08:30"), "review", TURKISH),
  occurrence("occurrence-planned", programs[0]!, at(3, "08:30"), "planned"),
  occurrence("occurrence-failed", programs[0]!, at(-1, "08:30"), "failed"),
  occurrence("occurrence-paused", programs[1]!, at(4, "17:00"), "paused", GERMAN),
  occurrence("occurrence-ready", programs[0]!, at(4, "08:30"), "ready", "İpucu: şablonlar"),
];

const kit = <T>(items: T[]): T[] => (emptyKit ? [] : items);
const stamp = { createdAt: now - 10 * DAY, updatedAt: now - DAY };
const signatures: PostSignature[] = kit([
  {
    id: "signature-brand",
    name: "Kurumsal imza",
    text: "— Demo Labs ekibi\nhttps://demo.test · #demolabs",
    projectId: PROJECT,
    autoAdd: true,
    ...stamp,
  },
  {
    id: "signature-legal",
    name: "Datenschutzhinweis für Gewinnspielveröffentlichungen",
    text: "Teilnahmebedingungen: https://demo.test/teilnahmebedingungen",
    autoAdd: false,
    ...stamp,
  },
]);
const sets: PostSet[] = kit([
  {
    id: "set-launch",
    name: "Launch: all channels",
    projectId: PROJECT,
    accountIds: ["p-x", "p-instagram", "p-linkedin"],
    signatureId: "signature-brand",
    platform: {},
    ...stamp,
  },
  {
    id: "set-support",
    name: "Kundenbetreuung und Wartungsankündigungen",
    accountIds: ["p-facebook", "gone-account"],
    platform: {},
    ...stamp,
  },
]);
const feed = (id: string, name: string, extra: Partial<SocialFeed>): SocialFeed => ({
  id,
  name,
  url: `https://demo.test/${id}.xml`,
  projectId: PROJECT,
  accountIds: ["p-x", "p-linkedin"],
  mode: "template",
  template: "{title}\n\n{summary}\n{link}",
  enabled: true,
  createdDrafts: 14,
  lastCheckedAt: now - 20 * 60_000,
  ...stamp,
  ...extra,
});
const feeds: SocialFeed[] = kit([
  feed("blog", "Demo Labs Blog", {}),
  feed("changelog", "Sürüm notları ve bakım duyuruları", {
    mode: "ai",
    instructions: "Kısa ve samimi yaz.",
    lastError: "The feed answered with status 503.",
  }),
  feed("news", "Branchennachrichten", {
    enabled: false,
    createdDrafts: 0,
    lastCheckedAt: undefined,
  }),
]);
const libraryItem = (
  id: string,
  name: string,
  kind: LibraryItem["media"]["kind"],
  extra: Partial<LibraryItem> = {},
): LibraryItem => ({
  id,
  name,
  projectId: PROJECT,
  media: { kind, uploadId: `upload-${id}` },
  source: "upload",
  tags: [],
  createdAt: now - 6 * DAY,
  ...extra,
});
const library: LibraryItem[] = kit([
  libraryItem("poster", "launch-poster.png", "image", { tags: ["launch", "poster"] }),
  libraryItem("team", "ekip-fotografi-istanbul-ofisi-aralik-2026.jpg", "image", {
    tags: ["ekip", "istanbul", "ofis", "2026"],
  }),
  libraryItem("clip", "Webinar: planning a month", "video", {
    source: "clip",
    durationSeconds: 42,
    width: 1080,
    height: 1920,
    tags: ["clip"],
  }),
  libraryItem("talk", "Produktvorstellung-Gesamtaufzeichnung.mp4", "video", {
    durationSeconds: 3_725,
  }),
  libraryItem("deck", "One-pager.pdf", "document"),
  libraryItem("chart", "studio-chart.png", "image", { source: "studio" }),
]);

const slots: Record<string, PostingSlots> = {
  "p-x": {
    accountId: "p-x",
    timeZone: "Europe/Istanbul",
    slots: [
      { days: [1, 2, 3, 4, 5], time: "09:15" },
      { days: [1, 2, 3, 4, 5, 6, 7], time: "13:00" },
      { days: [6, 7], time: "20:30" },
    ],
    isDefault: false,
    updatedAt: now - DAY,
  },
};
const slotsOf = (accountId: string): PostingSlots =>
  slots[accountId] ?? {
    accountId,
    timeZone: "Europe/Istanbul",
    slots: ["09:00", "13:00", "18:00"].map((time) => ({ days: [1, 2, 3, 4, 5, 6, 7], time })),
    isDefault: true,
  };

const boost = (id: string, name: string, extra: Partial<BoostRule>): BoostRule => ({
  id,
  name,
  projectId: PROJECT,
  accountId: "p-x",
  metric: "views",
  threshold: 5_000,
  action: { kind: "comment", text: "Beğendiyseniz bültene de göz atın: https://demo.test/bulten" },
  windowDays: 7,
  enabled: false,
  fired: 0,
  ...stamp,
  ...extra,
});
const boosts: BoostRule[] = kit([
  boost("boost-newsletter", "Popüler gönderilere bülten bağlantısı ekle", {
    enabled: true,
    fired: 3,
    lastFiredAt: now - 5 * HOUR,
  }),
  boost("boost-repost", "Erfolgreiche Beiträge erneut veröffentlichen", {
    metric: "likes",
    threshold: 250,
    action: { kind: "repost" },
    lastError: "The platform refused the repost.",
  }),
]);

const clip = (id: string, name: string, extra: Partial<ClipJob>): ClipJob => ({
  id,
  projectId: PROJECT,
  name,
  source: { kind: "video", uploadId: "upload-talk" },
  options: { count: 3, maxSeconds: 60, aspectRatio: "9:16", captions: true },
  status: "queued",
  progress: 0,
  clips: [],
  engine: "local",
  createdAt: now - 30 * 60_000,
  updatedAt: now,
  ...extra,
});
const clips: ClipJob[] = kit([
  clip("clip-running", "Produktvorstellung-Gesamtaufzeichnung", {
    status: "rendering",
    progress: 64,
  }),
  clip("clip-done", "Aralık webinarı: bir aylık içerik nasıl planlanır", {
    status: "done",
    progress: 100,
    selection: "speech",
    selectionReason: "no_model",
    engine: "openai",
    clips: [
      { libraryItemId: "clip", title: "Planning a month", startSeconds: 62, endSeconds: 104 },
      {
        libraryItemId: "clip-2",
        title: "Neden her kanal için ayrı metin yazmalısınız ve bunu nasıl hızlandırırsınız",
        startSeconds: 640,
        endSeconds: 698,
      },
    ],
  }),
  clip("clip-failed", "Interview", { status: "failed", error: "The video has no sound." }),
]);

const links: PreviewLink[] = kit([
  {
    id: "link-old",
    campaignId: "post-queued",
    campaignRevision: 2,
    createdAt: now - 2 * DAY,
    expiresAt: now + 5 * DAY,
    allowFeedback: true,
  },
  {
    id: "link-revoked",
    campaignId: "post-queued",
    campaignRevision: 1,
    createdAt: now - 3 * DAY,
    expiresAt: now + 4 * DAY,
    revokedAt: now - 2 * DAY,
    allowFeedback: false,
  },
]);
const feedback: PreviewFeedback[] = kit([
  {
    id: "feedback-1",
    linkId: "link-old",
    campaignId: "post-queued",
    name: "Ayşegül Karahasanoğlu",
    decision: "changes",
    text: "İkinci cümle çok uzun. Bağlantıyı ilk yoruma alalım, görselde de yeni logoyu kullanalım.",
    at: now - DAY,
  },
  {
    id: "feedback-2",
    linkId: "link-old",
    campaignId: "post-queued",
    name: "Jonas",
    decision: "approve",
    text: "",
    at: now - 3 * HOUR,
  },
]);

const byId = <T extends { id: string }>(items: T[], id: unknown): T => {
  const found = items.find((item) => item.id === id);
  if (!found) throw new Error("Fixture record not found.");
  return found;
};
function put<T extends { id: string }>(items: T[], item: T): T {
  const index = items.findIndex((other) => other.id === item.id);
  if (index < 0) items.push(item);
  else items.splice(index, 1, item);
  return structuredClone(item);
}
function remove(items: { id: string }[], id: unknown) {
  items.splice(items.indexOf(byId(items, id)), 1);
  return { deleted: true };
}

function samples(snapshot: SocialSnapshot, input: Record<string, unknown>): MetricSample[] {
  return snapshot.jobs
    .filter(
      (job) =>
        job.kind === "publish" &&
        job.status === "succeeded" &&
        (!input.accountId || job.accountId === input.accountId),
    )
    .flatMap((job, index) =>
      Array.from({ length: 8 }, (_, step) => step)
        .map((step) => ({
          jobId: job.id,
          accountId: job.accountId,
          at: job.scheduledAt + 12 * HOUR + step * DAY,
          views: Math.round((900 + index * 170) * (1 - 0.6 ** (step + 1))),
          likes: Math.round((60 + index * 9) * (1 - 0.6 ** (step + 1))),
          comments: Math.round(6 * (1 - 0.5 ** (step + 1))),
        }))
        .filter((sample) => sample.at <= now),
    );
}

/** A small painted picture, so previews of uploaded files show something. */
function picture(seed: string): string {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 200;
  const context = canvas.getContext("2d")!;
  const hue = [...seed].reduce((sum, letter) => sum + letter.charCodeAt(0) * 7, 0) % 360;
  context.fillStyle = `hsl(${hue} 55% 45%)`;
  context.fillRect(0, 0, 320, 200);
  context.fillStyle = `hsl(${(hue + 50) % 360} 70% 70%)`;
  context.beginPath();
  context.arc(220, 110, 70, 0, 7);
  context.fill();
  return canvas.toDataURL("image/png").split(",")[1]!;
}

const detail = (owner: SocialProgram): ProgramDetail => ({
  program: owner,
  occurrences: occurrences
    .filter((item) => item.programId === owner.id && item.occurrenceId)
    .map((item, sequence) => ({
      id: item.occurrenceId!,
      programId: owner.id,
      programRevision: owner.revision,
      sequence,
      scheduledAt: item.at,
      originalAt: item.at,
      revision: item.revision ?? 1,
      targets:
        item.status === "review"
          ? item.accountIds.map((accountId, index) => ({
              accountId,
              platform: item.platforms[index]!,
              status: "review" as const,
              variant: variant(accountId, item.text ?? "", item.at),
              approvals: {},
              generation: { attempts: 1, transitions: [] },
            }))
          : [],
    })),
});

export function seedPublishing(snapshot: SocialSnapshot) {
  if (query.has("held-review")) {
    accounts.push(
      account("p-reddit", "reddit", "member", "u/demolabs"),
      account("p-youtube", "youtube", "channel", "Demo Labs Studio"),
    );
    scheduled.unshift({
      campaign: campaign(
        "held",
        "Winter release",
        [
          variant(
            "p-instagram",
            "Our winter collection is here. See the new colors in the launch gallery.",
            at(0, "11:30"),
            {
              media: [image],
              firstComment: "Which color should we bring back next?",
              instagram: {
                collaborators: ["winteratelier"],
                locationId: "309201",
                userTags: [{ username: "craftstudio", x: 0.3, y: 0.6 }],
              },
            },
          ),
          variant(
            "p-reddit",
            "We worked with 20 independent makers on the winter collection.\nRead how the team chose the materials for this release.",
            at(0, "13:00"),
            {
              link: "https://demo.test/winter",
              reddit: {
                subreddits: ["Design"],
                title: "Designing a winter collection",
                kind: "link",
              },
            },
          ),
          variant("p-tiktok", "Three color palettes for winter.", at(0, "13:15"), {
            media: [image],
            tiktok: {
              photoTitle: "Behind the winter palette",
              mediaType: "photo",
              privacy: "PUBLIC_TO_EVERYONE",
              photoCoverIndex: 0,
              autoAddMusic: true,
              allowComment: true,
              allowDuet: false,
              allowStitch: false,
              brandContent: false,
              brandOrganic: true,
              durationSeconds: 0,
              isAigc: false,
              consent: true,
            },
          }),
          variant("p-youtube", "A short tour of the workshop.", at(0, "13:45"), {
            media: [{ kind: "video", uploadId: "held-film", title: "Winter workshop.mp4" }],
            youtube: {
              title: "Meet the makers",
              privacy: "unlisted",
              madeForKids: false,
              containsSyntheticMedia: false,
              categoryId: "26",
            },
          }),
        ],
        7,
      ),
      jobs: [
        { status: "review", reviewReason: "awaiting_approval" },
        { status: "review", reviewReason: "awaiting_approval" },
        { status: "review", reviewReason: "awaiting_approval" },
        { status: "review", reviewReason: "awaiting_approval" },
      ],
    });
  }
  const campaigns = [...scheduled.map((item) => item.campaign), ...drafts];
  Object.assign(snapshot, {
    accounts,
    campaigns: [...campaigns].reverse(),
    jobs: [...scheduled.flatMap(jobsOf), firstCommentJob],
    sendingEnabled: true,
    hostOnline: !query.has("offline"),
  } satisfies Partial<SocialSnapshot>);
  snapshot.capabilities = Object.fromEntries(
    accounts.map((item) => [
      item.id,
      accountCapabilities(item).map((capability) =>
        ["publish", "media", "comment", "comments.read", "analytics"].includes(
          capability.operation,
        ) || capability.status === "pending"
          ? { ...capability, status: "available" as const, reasonCode: "api.ready" }
          : capability,
      ),
    ]),
  );
}

/** Answers the publishing actions from the records above; `undefined` leaves the call to the caller. */
export function publishingResult(
  snapshot: SocialSnapshot,
  action: string,
  input: Record<string, unknown> = {},
): unknown {
  const inWindow = (time: number) => time >= Number(input.from) && time < Number(input.to);
  switch (action) {
    case "campaigns.preview":
    case "campaigns.approveReviewed": {
      if (input.id !== "held" || !query.has("held-review")) return undefined;
      const post = byId(snapshot.campaigns, input.id);
      if (action === "campaigns.preview") return { campaign: structuredClone(post) };
      if (input.expectedRevision !== post.revision) throw new Error("Campaign preview changed.");
      snapshot.approvedCampaignIds = [post.id];
      for (const job of snapshot.jobs)
        if (job.campaignId === post.id) {
          job.status = "queued";
          delete job.reviewReason;
        }
      return structuredClone(post);
    }
    case "calendar.window": {
      const withJob = new Set(snapshot.jobs.map((job) => job.campaignId));
      return structuredClone({
        drafts: snapshot.campaigns.filter(
          (item) =>
            !withJob.has(item.id) && item.variants.some((target) => inWindow(target.scheduledAt)),
        ),
        occurrences: occurrences.filter((item) => inWindow(item.at)),
      });
    }
    case "campaigns.reschedule": {
      const target = byId(snapshot.campaigns, input.campaignId);
      if (input.expectedRevision !== target.revision)
        throw new Error("The post changed. Open it again and retry.");
      const ids = (input.accountIds as string[] | undefined) ?? [];
      const moves = (accountId: string) => !ids.length || ids.includes(accountId);
      target.revision++;
      for (const item of target.variants)
        if (moves(item.accountId)) item.scheduledAt = Number(input.scheduledAt);
      const jobs = snapshot.jobs.filter(
        (job) => job.campaignId === target.id && job.status === "queued" && moves(job.accountId),
      );
      for (const job of jobs) job.scheduledAt = Number(input.scheduledAt);
      for (const job of snapshot.jobs)
        if (job.campaignId === target.id && job.kind === "publish")
          job.dedupeKey = jobKey(target, job.accountId);
      return structuredClone({ campaign: target, jobs });
    }
    case "campaigns.create": {
      const previous = snapshot.campaigns.find((item) => item.id === input.id);
      if (previous && input.expectedRevision !== previous.revision)
        throw new Error("Fixture campaign changed.");
      return put(snapshot.campaigns, {
        ...campaign(
          previous?.id ?? `post-new-${snapshot.campaigns.length}`,
          String(input.name),
          structuredClone(input.variants as CampaignVariant[]),
          (previous?.revision ?? 0) + 1,
        ),
        createdAt: previous?.createdAt ?? now,
      });
    }
    case "campaigns.adapt": {
      const ids = input.accountIds as string[];
      return {
        variants: ids
          .filter((id) => id !== "p-linkedin")
          .map((accountId) => ({
            accountId,
            text: accountId === "p-x" ? "Yıl sonu güncellemesi yayında 🎉 #ürün" : TURKISH,
          })),
        failed: ids
          .filter((id) => id === "p-linkedin")
          .map((accountId) => ({ accountId, reason: "The model answered with an empty text." })),
      };
    }
    case "programs.list":
      return structuredClone(programs);
    case "programs.status":
      return structuredClone(detail(byId(programs, input.id)));
    case "programs.reschedule": {
      const item = occurrences.find((other) => other.occurrenceId === input.occurrenceId)!;
      if (input.expectedRevision !== item.revision)
        throw new Error("Occurrence changed. Review the current post.");
      item.revision = (item.revision ?? 0) + 1;
      item.at = Number(input.scheduledAt);
      return structuredClone(detail(byId(programs, input.id)));
    }
    case "programs.preview-schedule":
      return { dates: [at(1, "08:30"), at(3, "08:30"), at(8, "08:30")] };
    case "programs.media-preview":
      if (
        input.campaignId === "held" &&
        input.uploadId === "held-film" &&
        query.has("held-review")
      ) {
        if (query.has("large-video"))
          return {
            mime: "video/mp4",
            size: 2 * 1024 ** 3,
            version: "clip2",
            name: "Winter workshop.mp4",
            durationSeconds: 105,
            thumbnail: IMAGE,
          };
        return input.offset === 0 && input.version === "clip1"
          ? { offset: 0, length: 12, data: "AAAADGZ0eXBpc29t" }
          : { mime: "video/mp4", size: 12, version: "clip1", name: "attachment.mp4" };
      }
      return { base64: picture(String(input.uploadId)), mime: "image/png" };
    case "sets.list":
      return structuredClone(sets);
    case "sets.save":
      return put(sets, { platform: {}, ...stamp, id: `set-${sets.length}`, ...input } as PostSet);
    case "sets.delete":
      return remove(sets, input.id);
    case "signatures.list":
      return structuredClone(signatures);
    case "signatures.save":
      return put(signatures, {
        autoAdd: false,
        ...stamp,
        id: `signature-${signatures.length}`,
        ...input,
      } as PostSignature);
    case "signatures.delete":
      return remove(signatures, input.id);
    case "feeds.list":
      return structuredClone(feeds);
    case "feeds.preview":
      return {
        title: "Demo Labs Blog",
        items: [
          {
            id: "item-1",
            title: "Takvimde sürükle bırak",
            summary: "Gönderileri başka bir güne taşımanın en hızlı yolu.",
            link: "https://demo.test/blog/1",
            at: now - DAY,
          },
          { id: "item-2", title: "Freigabeverfahren", summary: GERMAN, at: now - 3 * DAY },
        ],
      };
    case "library.list": {
      const text = String(input.query ?? "").toLocaleLowerCase("tr");
      return structuredClone({
        items: library.filter(
          (item) =>
            (!input.kind || item.media.kind === input.kind) &&
            [item.name, ...item.tags].some((word) => word.toLocaleLowerCase("tr").includes(text)),
        ),
      });
    }
    case "library.add":
      return put(library, {
        ...libraryItem(`added-${library.length}`, String(input.name), "image"),
        ...input,
      } as LibraryItem);
    case "library.delete":
      return remove(library, input.id);
    case "slots.list":
      return (input.accountIds as string[]).map(slotsOf);
    case "slots.save":
      return (slots[String(input.accountId)] = { ...input, isDefault: false } as PostingSlots);
    case "slots.reset":
      delete slots[String(input.accountId)];
      return slotsOf(String(input.accountId));
    case "slots.next":
      return {
        slots: emptyKit
          ? []
          : ["09:15", "13:00", "20:30"].map((time, index) => ({
              at: at(index + 1, time),
              shared: (input.accountIds as string[]).length < 3,
            })),
      };
    case "instagram.insights":
    case "facebook.insights.read":
    case "tiktok.analytics.read":
    case "x.insights":
      return emptyKit
        ? {}
        : {
            views: 18_420,
            reach: 12_960,
            likes: 1_284,
            comments: 96,
            shares: 143,
            followers: 24_310,
          };
    case "metrics.history": {
      const stored = emptyKit
        ? []
        : samples(snapshot, input).filter((sample) => inWindow(sample.at));
      return {
        samples: stored,
        ...(stored.length ? { since: now - 45 * DAY } : {}),
        truncated: false,
      };
    }
    case "metrics.bestTimes": {
      const enough = !emptyKit && input.accountId !== "p-tiktok";
      return {
        accountId: input.accountId,
        timeZone: "Europe/Istanbul",
        times: enough
          ? [
              { day: 2, hour: 9, posts: 11, score: 1.8 },
              { day: 4, hour: 13, posts: 8, score: 1.5 },
              { day: 7, hour: 20, posts: 6, score: 1.3 },
            ]
          : [],
        posts: enough ? 47 : 6,
        enough,
        minimumPosts: 20,
      };
    }
    case "boosts.list":
      return structuredClone(boosts);
    case "boosts.save":
      return put(boosts, { ...boost(`boost-${boosts.length}`, "", {}), ...input } as BoostRule);
    case "boosts.setEnabled":
      return put(boosts, { ...byId(boosts, input.id), enabled: input.enabled === true });
    case "boosts.delete":
      return remove(boosts, input.id);
    case "clips.list":
      return structuredClone(clips);
    case "clips.cancel":
      return put(clips, { ...byId(clips, input.id), status: "cancelled" });
    case "previewLinks.list":
      return structuredClone(links.filter((item) => item.campaignId === input.campaignId));
    case "previewLinks.feedback":
      return structuredClone(feedback.filter((item) => item.campaignId === input.campaignId));
    case "previewLinks.markRead":
      return { unread: 0 };
    case "previewLinks.create": {
      if (query.get("share") === "no-address") return { reason: "no_public_address" };
      const target = byId(snapshot.campaigns, input.campaignId);
      const link: PreviewLink = {
        id: `link-${links.length}`,
        campaignId: target.id,
        campaignRevision: target.revision,
        createdAt: now,
        expiresAt: now + Number(input.expiresInHours) * HOUR,
        allowFeedback: input.allowFeedback === true,
      };
      links.unshift(link);
      return { link, url: "https://preview.demo.test/social/preview/3f9c1b7a52d84e6f90ab" };
    }
    case "previewLinks.revoke":
      return put(links, { ...byId(links, input.id), revokedAt: now });
    default:
      return undefined;
  }
}
