// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { getLanguagePreference, setLanguagePreference } from "../../../../../shared/i18n";
import { YouTubeFacts, YouTubeResult } from "./YouTubeResult";

const previousLanguage = getLanguagePreference();
afterEach(async () => {
  await setLanguagePreference(previousLanguage);
});
it("distinguishes every outgoing patch field and explicit clears from omission", () => {
  const render = (action: string, patch: Record<string, unknown>) =>
    renderToStaticMarkup(createElement(YouTubeFacts, { data: { action, patch } }));
  const channel = "youtube.channel.update";
  const cases: [string, Record<string, unknown>][] = [
    [
      channel,
      {
        country: "TR",
        description: "",
        keywords: "",
        name: "Channel",
        handle: "@atelier",
        links: [],
        madeForKids: false,
        avatarUploadId: "avatar-id",
        bannerUploadId: "banner-id",
      },
    ],
    [
      "youtube.video.update",
      {
        title: "A title",
        description: "",
        tags: [],
        categoryId: "27",
        privacy: "private",
        publishAt: null,
        madeForKids: true,
        containsSyntheticMedia: false,
      },
    ],
    ["youtube.playlist.update", { title: "A list", description: "", privacy: "unlisted" }],
  ];
  for (const [action, patch] of cases) {
    const complete = render(action, patch);
    for (const key of Object.keys(patch)) {
      const without = { ...patch };
      delete without[key];
      expect(complete, key).not.toBe(render(action, without));
    }
  }
  for (const value of ["Remove channel description", "Remove all keywords", "Remove all links"])
    expect(render(channel, cases[0][1])).toContain(value);
  for (const value of [
    "Remove video description",
    "Remove all tags",
    "Remove scheduled publication",
  ])
    expect(render(cases[1][0], cases[1][1])).toContain(value);
  expect(render(cases[2][0], cases[2][1])).toContain("Remove playlist description");
});

it.each([
  ["channel", "description", "", "Remove channel description", "Channel description"],
  ["playlist", "description", "", "Remove playlist description", "Playlist description"],
  ["video", "description", "", "Remove video description", "Video description"],
  ["channel", "keywords", "", "Remove all keywords", "Keywords"],
  ["channel", "links", [], "Remove all links", "Links"],
  ["video", "tags", [], "Remove all tags", "Tags"],
  ["video", "publishAt", null, "Remove scheduled publication", "Publish time"],
] as const)(
  "distinguishes removing %s %s from setting the identical words",
  (type, key, empty, removal, field) => {
    const render = (value: unknown) => {
      const data = { action: "youtube." + type + ".update", patch: { [key]: value } };
      const html = renderToStaticMarkup(createElement(YouTubeFacts, { data }));
      const doc = new DOMParser().parseFromString(html, "text/html");
      return doc.querySelector("dl dl")!;
    };
    const clear = render(empty);
    const literal = render(
      key === "tags"
        ? [removal]
        : key === "links"
          ? [{ title: removal, url: "https://example.com" }]
          : removal,
    );
    expect(clear.textContent).not.toBe(literal.textContent);
    expect(clear.querySelector("dt")?.textContent).toBe(removal);
    expect(clear.querySelector("dd")?.textContent).toBe("");
    expect(literal.querySelector("dt")?.textContent).toBe(field);
    expect(literal.querySelector("dd")?.textContent).toContain(removal);
    if (key === "description" || key === "keywords")
      expect(literal.querySelector("dd")?.textContent).toBe("“" + removal + "”");
  },
);

describe("YouTube result localization", () => {
  it("uses translated operation labels and review statuses", async () => {
    await setLanguagePreference("es");

    const markup = renderToStaticMarkup(
      createElement(YouTubeResult, {
        busy: false,
        result: {
          items: [
            {
              id: "review-test-id",
              action: "youtube.video.update",
              status: "awaiting_approval",
            },
          ],
        },
      }),
    );

    expect(markup).toContain("Acción");
    expect(markup).toContain("Editar el vídeo");
    expect(markup).toContain("Pendiente de tu aprobación.");
    expect(markup).toContain("review-test-id");
    expect(markup).not.toContain("youtube.video.update");
    expect(markup).not.toContain("awaiting_approval");
  });

  it("localizes metrics and labels while preserving user content", async () => {
    await setLanguagePreference("ja");

    const markup = renderToStaticMarkup(
      createElement(YouTubeFacts, {
        data: {
          title: "My original title",
          estimatedAdRevenue: 18,
          monetizedPlaybacks: 1024,
          editedText: "My original post",
          status: "scheduled",
        },
      }),
    );

    expect(markup).toContain("My original title");
    expect(markup).toContain("My original post");
    expect(markup).toContain("推定広告収益");
    expect(markup).toContain("収益化対象の再生回数");
    expect(markup).toContain("投稿本文");
    expect(markup).not.toContain("scheduled");
  });
});

it("keeps literal descriptions, line breaks and array boundaries in approval facts", () => {
  const render = (description: string, tags: string[]) =>
    renderToStaticMarkup(createElement(YouTubeFacts, { data: { patch: { description, tags } } }));
  const stamp = "2026-10-10T09:00:01Z";
  expect(render(stamp, [])).toContain(stamp);
  expect(render(stamp, [])).not.toBe(render("2026-10-10T09:00:59Z", []));
  expect(render("one\n two", ["a, b"])).not.toBe(render("one\n two", ["a", "b"]));
  expect(render("one\n two", [])).toContain("whitespace-pre-wrap");
});
