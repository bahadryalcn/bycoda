import { describe, expect, it } from "vitest";
import { parseFeed } from "./feed-parser";

const BASE = "https://blog.example.com/feed.xml";
const rss = (items: string) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>Blog</title>${items}</channel></rss>`;

describe("parseFeed", () => {
  it("reads RSS with CDATA, entities, HTML and namespaced siblings", () => {
    const feed = parseFeed(
      rss(`<link>https://blog.example.com</link>
        <item>
          <guid isPermaLink="false">post-1</guid>
          <media:title>Not the title</media:title>
          <title>Fast &amp; small &#8212; v2</title>
          <link>/posts/1</link>
          <description><![CDATA[<p>New&nbsp;<b>release</b>.</p><script>alert("x")</script><!-- note --> 1 &lt; 2]]></description>
          <pubDate>Fri, 09 Oct 2026 08:00:00 GMT</pubDate>
        </item>
        <item><guid>https://blog.example.com/posts/2</guid><title>Second</title></item>
        <item><description/></item>`),
      BASE,
    );
    expect(feed).toEqual({
      title: "Blog",
      items: [
        {
          id: "post-1",
          title: "Fast & small — v2",
          summary: "New release. 1 < 2",
          link: "https://blog.example.com/posts/1",
          at: Date.parse("2026-10-09T08:00:00Z"),
        },
        {
          id: "https://blog.example.com/posts/2",
          title: "Second",
          summary: "",
          link: "https://blog.example.com/posts/2",
        },
      ],
    });
  });

  it("reads Atom with escaped HTML, XHTML content and link relations", () => {
    const feed = parseFeed(
      `<feed xmlns="http://www.w3.org/2005/Atom"><title type="text">News</title>
        <entry><id>urn:1</id><title type="html">A &amp;lt;b&amp;gt; tag</title>
          <link rel="self" href="https://example.com/self"/><link href='https://example.com/1'/>
          <summary type="html">&lt;em&gt;Hello&lt;/em&gt; there</summary>
          <updated>2026-10-09T08:00:00Z</updated></entry>
        <entry><id>urn:2</id><title>Two</title><link href="javascript:alert(1)"/>
          <content type="xhtml"><div>Some <b>words</b></div></content></entry></feed>`,
      BASE,
    );
    expect(feed.title).toBe("News");
    expect(feed.items[0]).toMatchObject({
      id: "urn:1",
      title: "A <b> tag",
      summary: "Hello there",
      link: "https://example.com/1",
    });
    expect(feed.items[1].summary.split(" ").sort()).toEqual(["Some", "words"]);
    expect(feed.items[1]).not.toHaveProperty("link");
  });

  it.each([
    ["an entity declaration", `<!DOCTYPE rss [<!ENTITY x SYSTEM "file:///etc/passwd">]><rss/>`],
    ["an external document type", `<!DOCTYPE rss SYSTEM "https://example.com/x.dtd"><rss/>`],
  ])("refuses %s", (_name, xml) => {
    expect(() => parseFeed(xml, BASE)).toThrow("document type");
  });

  it.each([
    ["an HTML page", "<!doctype html><html><body>Hi</body></html>", "RSS or Atom"],
    ["another XML document", "<urlset></urlset>", "RSS or Atom"],
    ["plain text", "not a feed", "RSS or Atom"],
    ["a cut document", rss("<item><title>One</title></item>").slice(0, -20), "well-formed"],
    ["crossed tags", rss("<item><title>One</item></title>"), "well-formed"],
    ["an open CDATA section", rss("<item><title><![CDATA[One</title></item>"), "well-formed"],
    ["an open tag", "<rss <channel>", "well-formed"],
    ["deep nesting", "<a>".repeat(100) + "</a>".repeat(100), "too large"],
    ["too many elements", `<rss>${"<a/>".repeat(60_000)}</rss>`, "too large"],
  ])("refuses %s", (_name, xml, message) => {
    expect(() => parseFeed(xml, BASE)).toThrow(message);
  });

  it("stays fast and bounded on hostile markup", () => {
    const summary = "<!--".repeat(4000) + "<script>".repeat(4000) + "<".repeat(20_000);
    const started = performance.now();
    const feed = parseFeed(
      rss(
        Array.from(
          { length: 250 },
          (_, index) =>
            `<item><guid>${index}</guid><title>${"t".repeat(1000)}</title><description><![CDATA[${summary}]]></description></item>`,
        ).join(""),
      ),
      BASE,
    );
    expect(performance.now() - started).toBeLessThan(5000);
    expect(feed.items).toHaveLength(200);
    expect(feed.items[0].title.length).toBeLessThanOrEqual(300);
  });
});
