import { open } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { pageNonce } from "../../mcp/oauth-server/page";
import { KeyedRateWindows, RateWindow } from "../../mcp/oauth-server/store";
import type { SocialService } from "../social";
import { SOCIAL_BUFFERED_VIDEO_BYTES } from "../social-media";
import { SocialAudienceStore } from "../store/social-audience-store";
import {
  addPreviewFeedback,
  findPreview,
  MAX_FEEDBACK,
  type StoredPreviewLink,
} from "./preview-links";
import {
  FEEDBACK_NAME_MAX,
  FEEDBACK_TEXT_MAX,
  previewNoticePage,
  previewPage,
  type PreviewForm,
  type PreviewNotice,
} from "./preview-page";

const ROUTE = /^\/social\/preview\/([A-Za-z0-9_-]{43})(?:\/(feedback)|\/media\/(\d{1,3}))?$/;
/** A full reply is at most about 19 KB once a browser has percent-encoded it. */
const MAX_FORM_BYTES = 32 * 1024;
const MAX_STREAMS = 16;
const STALLED_STREAM_MS = 30_000;
/** A page of many files asks for them at once and never asks again, so a file waits for its turn. */
const MAX_WAITING = 512;
const STREAM_WAIT_MS = 60_000;

/**
 * Requests per minute. Files are counted apart from pages: one page of 30 accounts can name
 * hundreds. Tokens without a live link have their own budget, so guesses never close real links.
 */
const LIMITS = {
  all: 600,
  link: 240,
  mediaAll: 12_000,
  mediaLink: 3000,
  unknown: 240,
  feedbackAll: 60,
  feedbackLink: 6,
  keys: 2000,
};

/** Places for running file streams. A caller past them waits in line for a bounded time. */
class StreamSlots {
  private used = 0;
  private readonly waiting = new Set<() => void>();

  /** False when the line is full, the wait took too long or the visitor left. */
  async take(response: ServerResponse): Promise<boolean> {
    if (this.used < MAX_STREAMS) {
      this.used++;
      return true;
    }
    if (this.waiting.size >= MAX_WAITING) return false;
    return new Promise((resolve) => {
      const settle = (admitted: boolean) => {
        clearTimeout(timer);
        response.off("close", leave);
        this.waiting.delete(admit);
        resolve(admitted);
      };
      const admit = () => settle(true);
      const leave = () => settle(false);
      const timer = setTimeout(leave, STREAM_WAIT_MS);
      timer.unref();
      response.once("close", leave);
      this.waiting.add(admit);
    });
  }

  /** Hands the place to the first in line, so later requests never overtake it. */
  release(): void {
    const [next] = this.waiting;
    if (next) next();
    else this.used--;
  }
}

/** Parses the form. Undefined for a body that no copy of our own form can produce. */
function readForm(body: string): PreviewForm | undefined {
  const form: PreviewForm = { name: "", decision: "", text: "" };
  const seen = new Set<string>();
  for (const [key, value] of new URLSearchParams(body)) {
    if (!Object.hasOwn(form, key) || seen.has(key)) return undefined;
    seen.add(key);
    form[key as keyof PreviewForm] = value;
  }
  // Direction overrides could make one name read as another in the owner's list.
  form.name = form.name.replace(/[\p{Cc}\p{Bidi_Control}]/gu, "").trim();
  form.text = form.text
    .replace(/\r\n?/g, "\n")
    .replace(/[^\P{Cc}\n\t]/gu, "")
    .trim();
  return form;
}

/** The body, or undefined past the cap. */
async function readBody(request: IncomingMessage): Promise<string | undefined> {
  if (Number(request.headers["content-length"] ?? 0) > MAX_FORM_BYTES) return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_FORM_BYTES) return undefined;
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** One `bytes=` range. "invalid" cannot be satisfied; undefined means the whole file. */
function readRange(header: string | undefined, size: number) {
  const match = header?.match(/^bytes=(\d{0,15})-(\d{0,15})$/);
  if (!match || (!match[1] && !match[2])) return undefined;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start > end ? ("invalid" as const) : { start, end };
}

/**
 * `/social/preview/<token>`: pages for people without an account. This is an unauthenticated
 * trust boundary. Everything that is not a live link gets the same 404, and no error, token or
 * address is logged.
 */
export class SocialPreviewRoutes {
  private readonly all = new RateWindow(LIMITS.all);
  private readonly link = new KeyedRateWindows(LIMITS.link, LIMITS.keys);
  private readonly mediaAll = new RateWindow(LIMITS.mediaAll);
  private readonly mediaLink = new KeyedRateWindows(LIMITS.mediaLink, LIMITS.keys);
  private readonly unknown = new RateWindow(LIMITS.unknown);
  private readonly feedbackAll = new RateWindow(LIMITS.feedbackAll);
  private readonly feedbackLink = new KeyedRateWindows(LIMITS.feedbackLink, LIMITS.keys);
  private readonly streams = new StreamSlots();

  constructor(private readonly service: SocialService) {}

  async http(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> {
    if (!/^\/social\/preview(?:\/|$)/.test(url.pathname)) return false;
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Robots-Tag", "noindex, nofollow");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    try {
      await this.route(request, response, url);
    } catch {
      // Never report the cause: it could name a file, an account or the link itself.
      if (response.headersSent) response.destroy();
      else this.notice(request, response, 404, "gone");
    }
    return true;
  }

  private async route(request: IncomingMessage, response: ServerResponse, url: URL) {
    const now = this.service.now();
    const [, token, feedback, media] = url.pathname.match(ROUTE) ?? [];
    const method = request.method ?? "";
    const allowed = feedback ? method === "POST" : method === "GET" || method === "HEAD";
    // Answered without a lookup, so it costs nothing and counts against nobody.
    if (!token || !allowed) return this.notice(request, response, 404, "gone");
    await this.service.ready;
    // One keyed read. It decides which budget the request uses.
    const link = await findPreview(this.store(), token, now);
    // The link's own budget comes first, so one busy link cannot use up the shared one.
    const admitted = !link?.posts
      ? this.unknown.admit(now)
      : media
        ? this.mediaLink.admit(link.id, now) && this.mediaAll.admit(now)
        : this.link.admit(link.id, now) && this.all.admit(now);
    if (!admitted) {
      response.setHeader("Retry-After", "60");
      return this.notice(request, response, 429, "busy");
    }
    if (!link?.posts) return this.notice(request, response, 404, "gone");
    if (media) return this.media(request, response, link, Number(media));
    if (feedback) return this.feedback(request, response, link, token, now);
    this.page(request, response, link, token, 200, {
      notice: link.allowFeedback && url.searchParams.get("sent") === "1" ? "sent" : undefined,
    });
  }

  private store() {
    return new SocialAudienceStore(this.service.store);
  }

  private html(request: IncomingMessage, response: ServerResponse, status: number, body: string) {
    response.statusCode = status;
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(request.method === "HEAD" ? undefined : body);
  }

  /** No scripts, no framing, nothing from another origin, and forms only post back here. */
  private policy(response: ServerResponse): string {
    const nonce = pageNonce();
    response.setHeader(
      "Content-Security-Policy",
      `default-src 'none'; style-src 'nonce-${nonce}'; img-src 'self'; media-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
    );
    return nonce;
  }

  private notice(
    request: IncomingMessage,
    response: ServerResponse,
    status: number,
    kind: Parameters<typeof previewNoticePage>[0],
  ) {
    const nonce = this.policy(response);
    this.html(
      request,
      response,
      status,
      previewNoticePage(kind, request.headers["accept-language"], nonce),
    );
  }

  private page(
    request: IncomingMessage,
    response: ServerResponse,
    link: StoredPreviewLink,
    token: string,
    status: number,
    state: { notice?: PreviewNotice; form?: PreviewForm },
  ) {
    const nonce = this.policy(response);
    this.html(
      request,
      response,
      status,
      previewPage({
        posts: link.posts!,
        path: `/social/preview/${token}`,
        allowFeedback: link.allowFeedback,
        full: link.feedback.length >= MAX_FEEDBACK,
        acceptLanguage: request.headers["accept-language"],
        nonce,
        ...state,
      }),
    );
  }

  private async feedback(
    request: IncomingMessage,
    response: ServerResponse,
    link: StoredPreviewLink,
    token: string,
    now: number,
  ) {
    const site = request.headers["sec-fetch-site"];
    // `Origin` is "null" here because of the no-referrer policy, so the fetch metadata decides.
    if (
      !link.allowFeedback ||
      (site !== undefined && site !== "same-origin") ||
      !/^application\/x-www-form-urlencoded\s*(?:;|$)/i.test(request.headers["content-type"] ?? "")
    )
      return this.notice(request, response, 404, "gone");
    const body = await readBody(request);
    if (body === undefined) {
      response.setHeader("Connection", "close");
      return this.notice(request, response, 413, "large");
    }
    const form = readForm(body);
    if (!form) return this.page(request, response, link, token, 400, { notice: "invalid" });
    const decision =
      form.decision === "approve" || form.decision === "changes" ? form.decision : undefined;
    if (
      !form.name ||
      form.name.length > FEEDBACK_NAME_MAX ||
      form.text.length > FEEDBACK_TEXT_MAX ||
      (form.decision && !decision) ||
      (!form.text && !decision)
    )
      return this.page(request, response, link, token, 400, { notice: "invalid", form });
    // Counted after validation, so a typing mistake does not use up the visitor's replies.
    if (!this.feedbackLink.admit(link.id, now) || !this.feedbackAll.admit(now)) {
      response.setHeader("Retry-After", "60");
      return this.page(request, response, link, token, 429, { notice: "busy", form });
    }
    const saved = await this.service.operation(() =>
      addPreviewFeedback(this.store(), token, this.service.now(), {
        name: form.name,
        text: form.text,
        ...(decision ? { decision } : {}),
      }),
    );
    if (saved === undefined) return this.notice(request, response, 404, "gone");
    if (saved === "full")
      return this.page(request, response, link, token, 409, { notice: "full", form });
    // A redirect, so reloading the page does not send the reply again.
    response.writeHead(303, { Location: `/social/preview/${token}?sent=1` }).end();
  }

  /** Files are addressed by position in the shared post, so no other file can be named. */
  private async media(
    request: IncomingMessage,
    response: ServerResponse,
    link: StoredPreviewLink,
    index: number,
  ) {
    const media = link.posts!.flatMap((post) => post.media)[index];
    if (!media?.uploadId || !media.mime) return this.notice(request, response, 404, "gone");
    if (!(await this.streams.take(response))) {
      if (response.destroyed) return;
      response.setHeader("Retry-After", "5");
      return this.notice(request, response, 429, "busy");
    }
    let streaming = false;
    try {
      const row = await this.service.store.db
        .prepare("SELECT path FROM social_media_files WHERE id=? AND state='active'")
        .get(media.uploadId);
      if (!row) return this.notice(request, response, 404, "gone");
      const file = await open(String(row.path), "r");
      try {
        const stat = await file.stat();
        if (!stat.isFile() || !stat.size || stat.size > SOCIAL_BUFFERED_VIDEO_BYTES)
          return this.notice(request, response, 404, "gone");
        response.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
        response.setHeader("Accept-Ranges", "bytes");
        const range = readRange(request.headers.range, stat.size);
        if (range === "invalid") {
          response.writeHead(416, { "Content-Range": `bytes */${stat.size}` }).end();
          return;
        }
        const { start, end } = range ?? { start: 0, end: stat.size - 1 };
        response.setHeader("Content-Type", media.mime);
        response.setHeader("Content-Length", end - start + 1);
        if (media.kind === "document")
          response.setHeader("Content-Disposition", 'attachment; filename="document.pdf"');
        if (range) response.setHeader("Content-Range", `bytes ${start}-${end}/${stat.size}`);
        response.statusCode = range ? 206 : 200;
        if (request.method === "HEAD") {
          response.end();
          return;
        }
        response.setTimeout(STALLED_STREAM_MS, () => response.destroy());
        streaming = true;
        // Not awaited: a slow visitor must not hold up a Host that is stopping.
        void pipeline(file.createReadStream({ start, end }), response)
          .catch(() => response.destroy())
          .finally(() => this.streams.release());
      } finally {
        if (!streaming) await file.close();
      }
    } finally {
      if (!streaming) this.streams.release();
    }
  }
}
