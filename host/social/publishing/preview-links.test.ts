import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  PreviewFeedback,
  PreviewLink,
  PreviewLinkCreateResult,
  UnreadPreviewFeedback,
} from "../../../src/features/social/model/publishingKit";
import type { SocialCampaign } from "../../../src/features/social/model/social";
import { cleanups, fixture, owner, runCleanups } from "../social-test-support";
import { SocialTransport } from "../social-transport";

const PNG = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  Buffer.from("synthetic image bytes"),
]);
const HOUR = 3_600_000;

beforeEach(() => vi.stubEnv("BYCODA_SOCIAL_PUBLIC_MEDIA_BASE_URL", "https://preview.example"));
afterEach(async () => {
  vi.unstubAllEnvs();
  await runCleanups();
});

async function setup(name = "Acme", variant: Record<string, unknown> = {}) {
  const f = await fixture();
  const transport = new SocialTransport(f.social);
  const server = createServer((request, response) => void transport.http(request, response));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const account = await f.account("x", [f.a.id], name);
  const save = (extra: Record<string, unknown> = {}) =>
    f.call<SocialCampaign>("campaigns.create", {
      name: "Secret campaign name",
      projectIds: [f.a.id],
      variants: [
        {
          accountId: account.id,
          text: "Launch day.",
          scheduledAt: f.clock.value + HOUR,
          media: [],
          factIds: [],
          ...variant,
        },
      ],
      ...extra,
    });
  const campaign = await save();
  const share = async (input: Record<string, unknown> = {}) => {
    const result = await f.call<PreviewLinkCreateResult>("previewLinks.create", {
      campaignId: campaign.id,
      ...input,
    });
    const { pathname } = new URL(result.url!);
    return { link: result.link!, path: pathname, token: pathname.split("/").at(-1)! };
  };
  const get = (path: string, init: RequestInit = {}) =>
    fetch(`${base}${path}`, { redirect: "manual", ...init });
  const send = (path: string, fields: Record<string, string>, headers = {}) =>
    get(`${path}/feedback`, { method: "POST", body: new URLSearchParams(fields), headers });
  const feedback = () =>
    f.call<PreviewFeedback[]>("previewLinks.feedback", { campaignId: campaign.id });
  return { f, transport, account, campaign, save, share, get, send, feedback };
}

/** Everything a visitor can compare, without the per-response nonce and date. */
async function answer(response: Response) {
  const headers = Object.fromEntries(response.headers);
  delete headers.date;
  const strip = (value: string) => value.replace(/nonce[-="]+[A-Za-z0-9+/=]+/g, "nonce");
  return {
    status: response.status,
    headers: strip(JSON.stringify(headers)),
    body: strip(await response.text()),
  };
}

it("keeps the token out of the database, receipts, audit and logs", async () => {
  const logs = (["log", "warn", "error", "info"] as const).map((level) => vi.spyOn(console, level));
  const s = await setup();
  // The app sends a request ID with every change; its receipt would hold the address.
  const result = (await s.transport.rpc(owner, "social.request", {
    action: "previewLinks.create",
    input: { campaignId: s.campaign.id, allowFeedback: true },
    requestId: "request-1",
  })) as PreviewLinkCreateResult;
  expect(result.url).toMatch(/^https:\/\/preview\.example\/social\/preview\/[A-Za-z0-9_-]{43}$/);
  const token = result.url!.split("/").at(-1)!;
  expect(JSON.stringify(result.link)).not.toMatch(/hash|posts|feedback":\[/i);
  await expect(
    s.f.call("previewLinks.create", { campaignId: s.campaign.id }, owner, "request-2"),
  ).rejects.toThrow("without a request ID");
  await s.get(`/social/preview/${token}`);
  await s.send(`/social/preview/${token}`, { name: "Ada", text: "Fine", decision: "" });

  for (const table of ["social_records", "social_receipts", "social_audit", "social_settings"]) {
    const rows = await s.f.store.db.prepare(`SELECT * FROM ${table}`).all();
    expect(JSON.stringify(rows), table).not.toContain(token);
  }
  for (const suffix of ["", "-wal"]) {
    let file: Buffer;
    try {
      file = readFileSync(`${s.f.database}${suffix}`);
    } catch {
      continue;
    }
    expect(file.includes(token), `host.db${suffix}`).toBe(false);
  }
  expect(JSON.stringify(logs.flatMap((log) => log.mock.calls))).not.toContain(token);
  logs.forEach((log) => log.mockRestore());
});

it("answers unknown, malformed, expired and revoked links identically", async () => {
  const s = await setup();
  const revoked = await s.share();
  const expired = await s.share({ expiresInHours: 1 });
  expect((await s.get(revoked.path)).status).toBe(200);
  await s.f.call("previewLinks.revoke", { id: revoked.link.id });
  s.f.clock.value += HOUR;
  const unknown = `/social/preview/${"A".repeat(43)}`;
  const expected = await answer(await s.get(unknown));
  expect(expected.status).toBe(404);
  for (const path of [
    revoked.path,
    expired.path,
    "/social/preview/short",
    "/social/preview",
    `${revoked.path}/media/0`,
  ])
    expect(await answer(await s.get(path)), path).toEqual(expected);
  const posted = await answer(await s.send(unknown, { name: "A", text: "B" }));
  for (const path of [revoked.path, expired.path])
    expect(await answer(await s.send(path, { name: "A", text: "B" }))).toEqual(posted);
  // A link that takes no feedback says so the same way.
  const readOnly = await s.share();
  expect(await answer(await s.send(readOnly.path, { name: "A", text: "B" }))).toEqual(posted);
});

it("shows only the shared post and escapes hostile names and text", async () => {
  const hostile = `"><script>alert(1)</script><img src=x onerror=alert(2)>`;
  const s = await setup(`Acme ${hostile}`, { text: `Hello ${hostile} & 'you'` });
  const { path } = await s.share({ allowFeedback: true });
  const response = await s.get(path);
  const html = await response.text();
  expect(html).not.toContain("<script");
  expect(html).not.toContain("<img");
  expect(html).toContain("&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(html).toContain("&amp; &#39;you&#39;");
  for (const hidden of [s.account.id, s.campaign.id, s.f.a.id, s.campaign.name])
    expect(html).not.toContain(hidden);
  const policy = response.headers.get("content-security-policy")!;
  expect(policy).toContain("default-src 'none'");
  expect(policy).toContain("form-action 'self'");
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).not.toContain("script-src");
  expect(Object.fromEntries(response.headers)).toMatchObject({
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "x-robots-tag": "noindex, nofollow",
  });
  // A refused reply keeps what was typed, escaped as well.
  const refused = await s.send(path, { name: "", decision: "", text: `</textarea>${hostile}` });
  expect(refused.status).toBe(400);
  const again = await refused.text();
  expect(again).toContain("&lt;/textarea&gt;");
  expect(again).not.toContain("<script");
  const turkish = await s.get(path, { headers: { "accept-language": "tr-TR,tr;q=0.9" } });
  expect(await turkish.text()).toContain("Gönderi önizlemesi");
});

it("keeps showing the shared revision after an edit", async () => {
  const s = await setup();
  const { path, link } = await s.share();
  const edited = await s.save({
    id: s.campaign.id,
    expectedRevision: s.campaign.revision,
    variants: [
      {
        accountId: s.account.id,
        text: "Unshared later draft.",
        scheduledAt: s.f.clock.value + HOUR,
        media: [],
        factIds: [],
      },
    ],
  });
  expect(edited.revision).toBeGreaterThan(link.campaignRevision);
  const html = await (await s.get(path)).text();
  expect(html).toContain("Launch day.");
  expect(html).not.toContain("Unshared later draft.");
});

it("serves only the files of the shared post, with ranges", async () => {
  const s = await setup();
  const upload = async () =>
    (await s.f.social.uploadImage(owner, PNG.toString("base64"), "image")).uploadId;
  const shown = await upload();
  const other = await upload();
  await s.save({
    id: s.campaign.id,
    expectedRevision: s.campaign.revision,
    variants: [
      {
        accountId: s.account.id,
        text: "With files.",
        scheduledAt: s.f.clock.value + HOUR,
        media: [
          { kind: "image", uploadId: shown, alt: "Our logo" },
          { kind: "image", url: "https://files.example/remote.png", alt: "Remote" },
        ],
        factIds: [],
      },
    ],
  });
  const { path, link } = await s.share();
  const html = await (await s.get(path)).text();
  expect(html).toContain(`${path}/media/0`);
  for (const hidden of [shown, other, "files.example"]) expect(html).not.toContain(hidden);

  const whole = await s.get(`${path}/media/0`);
  expect(whole.headers.get("content-type")).toBe("image/png");
  expect(whole.headers.get("content-security-policy")).toContain("sandbox");
  expect(Buffer.from(await whole.arrayBuffer())).toEqual(PNG);
  const part = await s.get(`${path}/media/0`, { headers: { range: "bytes=8-16" } });
  expect(part.status).toBe(206);
  expect(part.headers.get("content-range")).toBe(`bytes 8-16/${PNG.length}`);
  expect(await part.text()).toBe("synthetic");
  expect((await s.get(`${path}/media/0`, { headers: { range: "bytes=900-" } })).status).toBe(416);
  for (const target of ["1", "2", other, shown, "..%2F..%2Fhost.db"])
    expect((await s.get(`${path}/media/${target}`)).status, target).toBe(404);

  // The shared copy holds its file until the link closes.
  const claims = async () =>
    (
      await s.f.store.db
        .prepare(
          "SELECT 1 FROM social_media_claims WHERE media_id=? AND owner_kind='record:preview-link'",
        )
        .all(shown)
    ).length;
  expect(await claims()).toBe(1);
  await s.f.call("previewLinks.revoke", { id: link.id });
  expect(await claims()).toBe(0);
});

it("records bounded feedback that changes nothing else", async () => {
  const s = await setup();
  const { path, link } = await s.share({ allowFeedback: true });
  const sent = await s.send(path, {
    name: " Ada\u202e ",
    decision: "approve",
    text: "Ship it.\r\nThanks",
  });
  expect(sent.status).toBe(303);
  expect(sent.headers.get("location")).toBe(`${path}?sent=1`);
  expect(await s.feedback()).toMatchObject([
    { linkId: link.id, name: "Ada", decision: "approve", text: "Ship it.\nThanks" },
  ]);
  const { campaign, targets } = await s.f.call<{
    campaign: SocialCampaign;
    targets: { approved: boolean }[];
  }>("campaigns.preview", { id: s.campaign.id });
  expect(campaign.revision).toBe(s.campaign.revision);
  expect(targets[0]!.approved).toBe(false);
  expect(s.f.send).not.toHaveBeenCalled();

  for (const fields of [
    { name: "A".repeat(81), text: "x" },
    { name: "Ada", text: "x".repeat(2001) },
    { name: "Ada", text: "" },
    { name: "Ada", text: "x", decision: "publish" },
    { name: "Ada", text: "x", campaignId: s.campaign.id },
  ] as Record<string, string>[])
    expect((await s.send(path, fields)).status, JSON.stringify(fields).slice(0, 60)).toBe(400);
  expect((await s.send(path, { name: "Ada", text: "x".repeat(40_000) })).status).toBe(413);
  expect(
    (await s.send(path, { name: "A", text: "B" }, { "sec-fetch-site": "cross-site" })).status,
  ).toBe(404);
  expect(await s.feedback()).toHaveLength(1);

  // Six replies a minute for one link, then 100 in total.
  const statuses: number[] = [];
  for (let count = 0; count < 6; count++)
    statuses.push((await s.send(path, { name: "Ada", text: `Reply ${count}` })).status);
  expect(statuses).toEqual([303, 303, 303, 303, 303, 429]);
  for (let count = 6; count < 100; count++) {
    if (count % 6 === 0) s.f.clock.value += 60_000;
    expect((await s.send(path, { name: "Ada", text: `Reply ${count}` })).status).toBe(303);
  }
  s.f.clock.value += 60_000;
  expect((await s.send(path, { name: "Ada", text: "One more" })).status).toBe(409);
  expect(await s.feedback()).toHaveLength(100);
});

it("keeps one short notice per link until its answers are read", async () => {
  const s = await setup();
  const { path } = await s.share({ allowFeedback: true });
  const unread = () => s.f.call<UnreadPreviewFeedback[]>("previewLinks.unread", {});
  expect(await unread()).toEqual([]);
  await s.send(path, { name: "Ada", text: "First" });
  const [first] = await s.feedback();
  s.f.clock.value += 1000;
  await s.send(path, { name: "Ada", decision: "changes", text: `New\n logo ${"👩‍👩‍👧".repeat(200)}` });
  const [newest] = await s.feedback();
  const [notice, ...others] = await unread();
  expect(others).toEqual([]);
  expect(notice).toMatchObject({
    id: newest!.id,
    campaignId: s.campaign.id,
    projectIds: [s.f.a.id],
    platform: "x",
    scheduledAt: s.campaign.variants[0]!.scheduledAt,
    decision: "changes",
    at: newest!.at,
  });
  expect(notice!.text).toMatch(/^New logo /);
  expect([...new Intl.Segmenter().segment(notice!.text)].length).toBeLessThanOrEqual(121);
  expect(
    JSON.stringify(await s.f.call("previewLinks.list", { campaignId: s.campaign.id })),
  ).not.toContain("unread");

  // An answer that arrived after the owner's list was read keeps its notice.
  const read = (until: number) =>
    s.f.call("previewLinks.markRead", { campaignId: s.campaign.id, until });
  expect(await read(first!.at)).toEqual({ unread: 1 });
  expect(await unread()).toHaveLength(1);
  expect(await read(newest!.at)).toEqual({ unread: 0 });
  expect(await unread()).toEqual([]);
  const { principal } = await s.f.session(s.f.a.id);
  await expect(s.f.call("previewLinks.unread", {}, principal)).rejects.toThrow();
});

it("limits a busy link and guessed links without closing the others", async () => {
  const s = await setup();
  const known = await s.share();
  const other = await s.share();
  const statuses = async (path: string, requests = 241) => {
    const seen: number[] = [];
    for (let count = 0; count < requests; count++) {
      const response = await s.get(path);
      await response.arrayBuffer();
      seen.push(response.status);
    }
    return seen;
  };
  expect((await statuses(known.path)).slice(-2)).toEqual([200, 429]);
  expect((await s.get(other.path)).status).toBe(200);
  expect((await statuses(`/social/preview/${"B".repeat(43)}`)).slice(-2)).toEqual([404, 429]);
  // Malformed addresses are refused without a budget; neither kind closes a real link.
  expect(new Set(await statuses("/social/preview/short", 700))).toEqual(new Set([404]));
  expect((await s.get(other.path)).status).toBe(200);
  s.f.clock.value += 60_000;
  expect((await s.get(known.path)).status).toBe(200);
});

it("lets the files of a large page wait for their turn instead of failing", async () => {
  const s = await setup();
  // Larger than what the sockets buffer, so an answer nobody reads keeps its place.
  const bytes = Buffer.concat([PNG, Buffer.alloc(4_900_000)]);
  const { uploadId } = await s.f.social.uploadImage(owner, bytes.toString("base64"), "image");
  await s.save({
    id: s.campaign.id,
    expectedRevision: s.campaign.revision,
    variants: [
      {
        accountId: s.account.id,
        text: "Files.",
        scheduledAt: s.f.clock.value + HOUR,
        media: [{ kind: "image", uploadId }],
        factIds: [],
      },
    ],
  });
  const { path } = await s.share();
  const file = `${path}/media/0`;
  const unread = await Promise.all(Array.from({ length: 16 }, () => s.get(file)));
  expect(new Set(unread.map((response) => response.status))).toEqual(new Set([200]));
  const answered = vi.fn();
  const left = new AbortController();
  const abandoned = s.get(file, { signal: left.signal }).catch(() => "left");
  const queued = s.get(file).then((response) => {
    answered();
    return response;
  });
  // Pages do not wait for files.
  expect((await s.get(path)).status).toBe(200);
  expect(answered).not.toHaveBeenCalled();
  left.abort();
  expect(await abandoned).toBe("left");
  await unread[0]!.arrayBuffer();
  const response = await queued;
  expect(response.status).toBe(200);
  await Promise.all(unread.slice(1).map((item) => item.body!.cancel()));
  expect((await response.arrayBuffer()).byteLength).toBe(bytes.length);

  // 400 files of one page view stay far below the budget of files, and use none of the pages'.
  const statuses: number[] = [];
  for (let offset = 0; offset < 400; offset += 40)
    statuses.push(
      ...(await Promise.all(
        Array.from({ length: 40 }, async () => {
          const item = await s.get(file, { headers: { range: "bytes=0-99" } });
          await item.arrayBuffer();
          return item.status;
        }),
      )),
    );
  expect(new Set(statuses)).toEqual(new Set([206]));
  expect((await s.get(path)).status).toBe(200);
});

it("creates no link without a usable public address", async () => {
  const s = await setup();
  for (const address of ["", "http://preview.example", "https://preview.example/path"]) {
    vi.stubEnv("BYCODA_SOCIAL_PUBLIC_MEDIA_BASE_URL", address);
    expect(await s.f.call("previewLinks.create", { campaignId: s.campaign.id })).toEqual({
      reason: "no_public_address",
    });
  }
  expect(await s.f.call("previewLinks.list", { campaignId: s.campaign.id })).toEqual([]);
});

it("is owner only, bounds the expiry and allows 20 open links per post", async () => {
  const s = await setup();
  const { principal } = await s.f.session();
  for (const [action, input] of [
    ["previewLinks.create", { campaignId: s.campaign.id }],
    ["previewLinks.list", { campaignId: s.campaign.id }],
    ["previewLinks.feedback", { campaignId: s.campaign.id }],
    ["previewLinks.revoke", { id: "any" }],
  ] as const)
    await expect(s.f.call(action, input, principal), action).rejects.toThrow();
  for (const expiresInHours of [0, 721, "24"])
    await expect(s.share({ expiresInHours })).rejects.toThrow("expiry hours");
  const first = await s.share();
  expect(first.link.expiresAt - first.link.createdAt).toBe(168 * HOUR);
  for (let count = 1; count < 20; count++) await s.share();
  await expect(s.share()).rejects.toThrow("20 open preview links");
  await s.f.call("previewLinks.revoke", { id: first.link.id });
  await s.share();
  const links = await s.f.call<PreviewLink[]>("previewLinks.list", { campaignId: s.campaign.id });
  expect(links).toHaveLength(21);
  expect(links.filter((link) => link.revokedAt)).toHaveLength(1);
});
