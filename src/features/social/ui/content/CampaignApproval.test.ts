// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { CampaignVariant, SocialAccount, SocialMedia } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { CampaignApproval } from "./CampaignApproval";

const openExternal = vi.hoisted(() => vi.fn(async (_url: string) => {}));
vi.mock("../../../../platform/tauri/openExternal", () => ({ openExternal }));
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
  vi.clearAllMocks();
});
const knownAccounts = [{ id: "a", platform: "instagram", name: "Studio" } as SocialAccount];
async function review(
  extra: Partial<CampaignVariant>,
  media: SocialMedia[] = [],
  accounts: SocialAccount[] = knownAccounts,
  fileInfo?: Record<string, unknown>,
) {
  const request = vi.fn(async (action: string) => {
    if (action === "campaigns.preview")
      return {
        campaign: {
          name: "Review",
          id: "c1",
          revision: 3,
          variants: [{ accountId: "a", scheduledAt: Date.now(), text: "Caption", media, ...extra }],
        },
      };
    if (action === "programs.media-preview" && fileInfo) return fileInfo;
    throw Error("Unavailable");
  });
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  cleanups.push(() => {
    act(() => root.unmount());
    node.remove();
    client.clear();
  });
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(CampaignApproval, {
          id: "c1",
          accounts,
          client: { request } as unknown as SocialClient,
          offline: false,
          onBack: vi.fn(),
          onChanged: vi.fn(),
        }),
      ),
    ),
  );
  const button = (label: string) =>
    [...node.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  const approve = () => button("Approve for 1 account")!;
  await vi.waitFor(() => expect(approve()).toBeDefined());
  return { node, approve, button, request };
}
type Complete<T> = T extends object ? { [K in keyof T]-?: Complete<NonNullable<T[K]>> } : T;
type Options = Complete<
  Omit<
    CampaignVariant,
    "text" | "media" | "factIds" | "accountId" | "link" | "firstComment" | "scheduledAt"
  >
>;
const options = {
  reddit: {
    subreddits: ["hiddencommunity"],
    title: "Release notes",
    kind: "self",
    flairId: "flair123",
    subject: "Reddit subject",
  },
  instagram: {
    format: "story",
    userTags: [{ username: "maker", x: 0.21, y: 0.34, mediaIndex: 2 }],
    collaborators: ["collaborator1"],
    locationId: "location24",
    isAiGenerated: true,
  },
  tiktok: {
    mediaType: "photo",
    photoTitle: "TikTok photo title",
    photoCoverIndex: 1,
    autoAddMusic: false,
    privacy: "FRIENDS_ONLY",
    durationSeconds: 90,
    allowComment: false,
    allowDuet: true,
    allowStitch: true,
    brandContent: false,
    brandOrganic: true,
    isAigc: false,
    consent: true,
    mode: "inbox",
  },
  x: {
    communityId: "8888",
    quotePostId: "7777",
    thread: ["Another post"],
    poll: { options: ["Red", "Green"], durationMinutes: 75 },
  },
  youtube: {
    format: "short",
    title: "Launch trailer",
    privacy: "unlisted",
    madeForKids: false,
    containsSyntheticMedia: true,
    categoryId: "category23",
    publishAt: Date.UTC(2031, 1, 1),
  },
  snapchat: {
    target: "saved_story",
    locale: "de_DE",
    durationSeconds: 63,
    width: 640,
    height: 1280,
    storyTtl: "ONE_WEEK",
    linkStickerText: "Sticker text",
    linkStickerPlacement: { centerX: 0.49, centerY: 0.38 },
    captionCenterY: 0.58,
    savedStorySources: [{ kind: "snap", id: "source35" }],
  },
  facebook: { target: "reel", durationSeconds: 56, width: 720, height: 1440, frameRate: 30 },
  linkedinFormat: {
    kind: "article",
    source: "https://article.test",
    title: "Article title",
    description: "Article description",
  },
  pinterest: { boardId: "board123", boardName: "Home inspiration", title: "Pin title" },
} satisfies Options;
it.each(Object.entries(options))(
  "renders every nested %s field from the publish payload",
  async (key, settings) => {
    const expected: string[] = [];
    function mark(value: unknown, path: string): unknown {
      if (Array.isArray(value)) return value.map((item, i) => mark(item, path + "-" + i));
      if (value && typeof value === "object")
        return Object.fromEntries(
          Object.entries(value).map(([name, entry]) => [name, mark(entry, path + "-" + name)]),
        );
      const marker = "review-" + path + "-value";
      expected.push(marker);
      return marker;
    }
    const { node } = await review({ [key]: mark(settings, key) });
    for (const marker of expected) expect(node.textContent).toContain(marker);
  },
);
it("shows numbered carousel tags, cover choice and category with technical details closed", async () => {
  const { node } = await review(
    {
      instagram: {
        userTags: [
          { username: "maker", mediaIndex: 1, x: 0.31, y: 0.45 },
          { username: "team", mediaIndex: 0 },
        ],
      },
      tiktok: { ...options.tiktok, photoCoverIndex: 1 },
      youtube: options.youtube,
    },
    [
      { kind: "image", url: "https://example.test/a" },
      { kind: "image", url: "https://example.test/b" },
    ],
  );
  const rows = [...node.querySelectorAll("dt")].map((term) => [
    term.textContent,
    term.nextElementSibling?.textContent,
  ]);
  expect(rows).toContainEqual(["Image 2", "Tagged people: maker"]);
  expect(rows).toContainEqual(["Image 1", "Tagged people: team"]);
  expect(rows).toContainEqual(["Cover photo", "Image 2"]);
  node.querySelectorAll("details").forEach((el) => el.remove());
  for (const text of ["Image 1", "Image 2", "Cover photo", "category23", "maker", "team"])
    expect(node.textContent).toContain(text);
  expect(node.textContent).not.toContain("0.31");
});
it("allows a large video only after checking its identity and ticking the acknowledgement", async () => {
  const { node, approve, button } = await review(
    {},
    [{ kind: "video", uploadId: "film" }],
    knownAccounts,
    {
      name: "film.mp4",
      size: 2 * 1024 ** 3,
      version: "v1",
      mime: "video/mp4",
      durationSeconds: 105,
    },
  );
  await act(async () => button("Open file")!.click());
  expect(node.textContent).toContain("film.mp4");
  expect(node.textContent).toContain("2 GiB");
  expect(node.textContent).toContain("105");
  expect(approve().getAttribute("aria-disabled")).toBe("true");
  const check = node.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  await act(async () => check.click());
  expect(approve().getAttribute("aria-disabled")).not.toBe("true");
  await act(async () => check.click());
  expect(approve().getAttribute("aria-disabled")).toBe("true");
});
it("shows a handle only for a duplicate name and keeps audience readable", async () => {
  const account = {
    id: "a",
    platform: "instagram",
    name: "Studio",
    platformId: "@maker",
  } as SocialAccount;
  const { node } = await review({ tiktok: options.tiktok }, [], [account]);
  expect(node.textContent).not.toContain("@maker");
  expect(node.textContent).not.toContain("Visibility");
  expect(node.textContent).toContain("Friends only");
  const duplicate = await review({}, [], [account, { ...account, id: "b", platformId: "@other" }]);
  expect(duplicate.node.textContent).toContain("@maker");
});
it("folds only known technical fields and keeps new options visible", async () => {
  const extra = {
    instagram: {
      ...options.instagram,
      userTags: [{ username: "maker", x: 0.21, y: 0.34, role: "Contributor" }],
    },
    tiktok: {
      ...options.tiktok,
      durationSeconds: 0,
      allowComment: true,
      allowDuet: false,
      allowStitch: false,
    },
    youtube: options.youtube,
    futurePlatform: { categoryId: "future-category", newAudience: "subscribers" },
  };
  const { node } = await review(extra);
  const technical = node.querySelector("details")!;
  expect(technical.open).toBe(false);
  expect(technical.querySelector("summary")?.textContent).toContain("Technical details");
  expect(technical.querySelector("summary")?.textContent).toContain("4");
  for (const field of ["0.21", "0.34", "Duration (seconds)", "Media type"])
    expect(technical.textContent).toContain(field);
  const copy = node.cloneNode(true) as HTMLElement;
  copy.querySelector("details")!.remove();
  for (const field of [
    "maker",
    "Contributor",
    "Cover photo",
    "category23",
    "collaborator1",
    "location24",
    "future-category",
    "subscribers",
    "Comments on, duet and stitch off",
    "Not made for kids",
    "No paid partnership",
    "Brand promotion",
  ])
    expect(copy.textContent).toContain(field);
  expect(copy.textContent).not.toContain("0.21");
});
it("shows the destination and every platform option, including unknown nested fields", async () => {
  const future = {
    ...options,
    reddit: { ...options.reddit, customNotice: "Published verbatim" },
    futurePlatform: { playlistId: "playlist123" },
  };
  const { node } = await review(future);
  const content = node.textContent!;
  for (const expected of [
    "hiddencommunity",
    "Release notes",
    "TikTok photo title",
    "8888",
    "7777",
    "Another post",
    "Red",
    "Green",
    "75",
    "board123",
    "Home inspiration",
    "Pin title",
    "maker",
    "0.21",
    "0.34",
    "collaborator1",
    "location24",
    "Launch trailer",
    "Unlisted",
    "category23",
    "2031",
    "source35",
    "Sticker text",
    "0.49",
    "0.38",
    "0.58",
    "de_DE",
    "1280",
    "1440",
    "30",
    "Article title",
    "Article description",
    "https://article.test",
    "Custom notice",
    "Published verbatim",
    "Playlist ID",
    "playlist123",
    "Comments off, duet and stitch on",
    "Not made for kids",
    "Synthetic media",
    "AI-generated",
    "No paid partnership",
    "Brand promotion",
    "Consent",
  ])
    expect(content).toContain(expected);
});
it("shows polls and platform publishing times in addition to dispatch", async () => {
  const { node } = await review({
    facebook: { target: "feed", scheduledPublishAt: Date.UTC(2032, 2, 2) },
    linkedinFormat: {
      kind: "poll",
      question: "What next?",
      options: ["Oak", "Ash"],
      duration: "THREE_DAYS",
    },
  });
  for (const value of ["What next?", "Oak", "Ash", "Three days", "2032"])
    expect(node.textContent).toContain(value);
});
it("recovers from an image load error by opening the original file", async () => {
  const url = "https://example.test/original.jpg";
  const { node, approve, button } = await review({}, [{ kind: "image", url }]);
  await act(async () => node.querySelector("img")!.dispatchEvent(new Event("error")));
  expect(approve().getAttribute("aria-disabled")).toBe("true");
  expect(node.textContent).toContain("Preview unavailable.");
  await act(async () => button("Open file")!.click());
  expect(openExternal).toHaveBeenCalledWith(url);
  expect(approve().getAttribute("aria-disabled")).not.toBe("true");
});
it("does not approve an inaccessible private document and offers another open attempt", async () => {
  const { node, approve, button, request } = await review({}, [
    { kind: "document", uploadId: "private-doc", title: "Notes" },
  ]);
  expect(approve().getAttribute("aria-disabled")).toBe("true");
  expect(node.textContent).not.toContain("Preview unavailable.");
  await act(async () => button("Open file")!.click());
  expect(request).toHaveBeenCalledWith("programs.media-preview", {
    uploadId: "private-doc",
    campaignId: "c1",
  });
  expect(node.textContent).toContain("Could not open the file.");
  await act(async () => approve().click());
  expect(request).not.toHaveBeenCalledWith("campaigns.approveReviewed", expect.anything());
});
