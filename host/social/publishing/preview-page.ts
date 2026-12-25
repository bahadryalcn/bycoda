import { SOCIAL_PLATFORM_NAMES } from "../../../src/features/social/model/social";
import { dateTimeFormat } from "../../../src/shared/lib/intl";
import { oauthPageLang } from "../../mcp/hub/oauth/page";
import { escapeHtml } from "../../mcp/oauth-server/page";
import type { PreviewMedia, PreviewPost } from "./preview-links";

// The public preview page: inline CSS, no scripts and no external requests. Text is English or
// Turkish by `Accept-Language`, like the Host's other pages. Every stored value is escaped.

type Lang = ReturnType<typeof oauthPageLang>;

export const FEEDBACK_NAME_MAX = 80;
export const FEEDBACK_TEXT_MAX = 2000;

const TEXTS = {
  en: {
    title: "Post preview",
    intro: "Shared with you for review. Viewing this page changes nothing.",
    planned: "Planned for",
    firstComment: "First comment",
    missing: "This file can't be shown here.",
    document: "Download document",
    feedback: "Your feedback",
    feedbackHint:
      "It goes to the person who shared this page. It does not approve or publish the post.",
    name: "Your name",
    decision: "Your view",
    comment: "Just a comment",
    approve: "Looks good",
    changes: "Needs changes",
    text: "Comment",
    send: "Send feedback",
    sent: "Feedback sent. Thank you.",
    full: "This page can't take more feedback. Contact the person who shared it.",
    invalid: `Enter your name (up to ${FEEDBACK_NAME_MAX} characters) and a comment (up to ${FEEDBACK_TEXT_MAX}) or a view.`,
    busy: "Too many requests. Wait a minute, then send it again.",
    goneTitle: "This preview isn't available",
    goneHint: "The link may be wrong, expired or turned off. Ask the person who shared it.",
    busyTitle: "Too many requests",
    busyHint: "Wait a minute, then reload the page.",
    largeTitle: "This feedback is too long",
    largeHint: "Go back, shorten it and send it again.",
  },
  tr: {
    title: "Gönderi önizlemesi",
    intro: "İncelemeniz için paylaşıldı. Bu sayfayı görüntülemek hiçbir şeyi değiştirmez.",
    planned: "Planlanan zaman:",
    firstComment: "İlk yorum",
    missing: "Bu dosya burada gösterilemiyor.",
    document: "Belgeyi indir",
    feedback: "Geri bildiriminiz",
    feedbackHint: "Bu sayfayı paylaşan kişiye iletilir. Gönderiyi onaylamaz veya yayınlamaz.",
    name: "Adınız",
    decision: "Görüşünüz",
    comment: "Yalnızca yorum",
    approve: "Uygun",
    changes: "Değişiklik gerekli",
    text: "Yorum",
    send: "Geri bildirim gönder",
    sent: "Geri bildirim gönderildi. Teşekkürler.",
    full: "Bu sayfa daha fazla geri bildirim alamıyor. Paylaşan kişiye ulaşın.",
    invalid: `Adınızı (en fazla ${FEEDBACK_NAME_MAX} karakter) ve bir yorum (en fazla ${FEEDBACK_TEXT_MAX}) veya görüş girin.`,
    busy: "Çok fazla istek var. Bir dakika bekleyip yeniden gönderin.",
    goneTitle: "Bu önizleme kullanılamıyor",
    goneHint: "Bağlantı yanlış, süresi dolmuş veya kapatılmış olabilir. Paylaşan kişiye danışın.",
    busyTitle: "Çok fazla istek var",
    busyHint: "Bir dakika bekleyip sayfayı yenileyin.",
    largeTitle: "Bu geri bildirim çok uzun",
    largeHint: "Geri dönüp kısaltın ve yeniden gönderin.",
  },
} satisfies Record<Lang, Record<string, string>>;

const STYLE =
  ":root{color-scheme:light dark;--bg:#f4f5f7;--card:#fff;--ink:#0f1115;--muted:#5c6370;--line:#e2e4e9;--field:#8a909c;--bad:#b91c1c}" +
  "@media(prefers-color-scheme:dark){:root{--bg:#08090b;--card:#121317;--ink:#f3f4f6;--muted:#a3acb8;--line:#23262d;--field:#6b7280;--bad:#f87171}}" +
  "*{box-sizing:border-box}" +
  "body{margin:0;padding:32px 16px;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif}" +
  "main{max-width:600px;margin:0 auto}main.many{max-width:1040px}" +
  "h1{margin:0;font-size:22px;font-weight:650;letter-spacing:-.01em}h2{margin:0;font-size:15px;font-weight:600}" +
  "p{margin:0;overflow-wrap:anywhere}.muted{color:var(--muted)}.small{font-size:13px}" +
  "header{margin:0 0 20px}" +
  ".posts{display:grid;gap:16px;align-items:start;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr))}" +
  ".card{display:grid;gap:12px;min-width:0;padding:16px;background:var(--card);border:1px solid var(--line);border-radius:12px}" +
  ".text{white-space:pre-wrap}a{color:inherit;overflow-wrap:anywhere}" +
  ".media{display:grid;gap:8px}.media.grid{grid-template-columns:1fr 1fr}" +
  ".media img,.media video{display:block;width:100%;max-height:70vh;object-fit:contain;background:var(--bg);border-radius:8px}" +
  ".media audio{width:100%}.missing{padding:16px;text-align:center;border:1px dashed var(--line);border-radius:8px}" +
  ".comment{padding-top:12px;border-top:1px solid var(--line)}" +
  "form,.notice{margin-top:16px}label,legend{font-weight:600}" +
  "input[type=text],textarea{display:block;width:100%;margin-top:4px;padding:8px 10px;color:inherit;background:transparent;border:1px solid var(--field);border-radius:8px;font:inherit;font-size:16px;font-weight:400}" +
  "textarea{min-height:96px;resize:vertical}fieldset{display:flex;flex-wrap:wrap;gap:4px 16px;margin:0;padding:0;border:0}" +
  "fieldset label{display:flex;gap:6px;align-items:center;min-height:32px;font-weight:400}" +
  "button{justify-self:start;min-height:40px;padding:8px 16px;color:var(--card);background:var(--ink);border:0;border-radius:8px;font:inherit;font-weight:600;cursor:pointer}" +
  ":focus-visible{outline:2px solid var(--ink);outline-offset:2px}.bad{color:var(--bad)}" +
  "footer{margin-top:24px;text-align:center}";

function htmlDocument(lang: Lang, nonce: string, title: string, body: string, wide = false) {
  return (
    `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="robots" content="noindex,nofollow"><title>${title}</title>` +
    `<style nonce="${nonce}">${STYLE}</style></head><body>` +
    `<main${wide ? ' class="many"' : ""}>${body}<footer class="muted small">Bycoda</footer></main></body></html>`
  );
}

export function previewNoticePage(
  kind: "gone" | "busy" | "large",
  acceptLanguage: string | undefined,
  nonce: string,
): string {
  const lang = oauthPageLang(acceptLanguage);
  const text = TEXTS[lang];
  const title = text[`${kind}Title`];
  return htmlDocument(
    lang,
    nonce,
    title,
    `<section class="card"><h1>${title}</h1><p class="muted">${text[`${kind}Hint`]}</p></section>`,
  );
}

export type PreviewForm = { name: string; decision: string; text: string };
export type PreviewNotice = "sent" | "invalid" | "busy" | "full";

export function previewPage(input: {
  posts: PreviewPost[];
  /** The page's own path; it holds the visitor's token and appears only in same-origin links. */
  path: string;
  allowFeedback: boolean;
  full: boolean;
  notice?: PreviewNotice;
  /** What the visitor typed, kept when a reply was refused. */
  form?: PreviewForm;
  acceptLanguage: string | undefined;
  nonce: string;
}): string {
  const lang = oauthPageLang(input.acceptLanguage);
  const text = TEXTS[lang];
  let index = 0;
  const file = (media: PreviewMedia): string => {
    const src = `${input.path}/media/${index++}`;
    const alt = escapeHtml(media.alt ?? "");
    if (!media.uploadId) return `<p class="missing muted small">${text.missing}</p>`;
    if (media.kind === "image") return `<img src="${src}" alt="${alt}" loading="lazy">`;
    if (media.kind === "video")
      return `<video src="${src}" aria-label="${alt}" controls preload="metadata" playsinline></video>`;
    if (media.kind === "audio")
      return `<audio src="${src}" aria-label="${alt}" controls preload="none"></audio>`;
    return `<p><a href="${src}">${text.document}</a></p>`;
  };
  const card = (post: PreviewPost): string => {
    const link = post.link && escapeHtml(post.link);
    const at = new Date(post.scheduledAt);
    const when = Number.isNaN(at.getTime())
      ? ""
      : `<p class="muted small">${text.planned} <time datetime="${at.toISOString()}">${escapeHtml(
          dateTimeFormat(lang, {
            day: "numeric",
            month: "long",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            timeZoneName: "short",
          }).format(at),
        )}</time></p>`;
    return (
      `<article class="card"><div><h2 dir="auto">${escapeHtml(post.account)}</h2>` +
      `<p class="muted small">${escapeHtml(SOCIAL_PLATFORM_NAMES[post.platform])}</p></div>` +
      (post.text ? `<p class="text" dir="auto">${escapeHtml(post.text)}</p>` : "") +
      (post.media.length
        ? `<div class="media${post.media.length > 1 ? " grid" : ""}">${post.media.map(file).join("")}</div>`
        : "") +
      // Only a web address becomes a link; any other scheme stays text.
      (link
        ? /^https?:\/\//i.test(post.link!)
          ? `<p><a href="${link}" rel="noopener noreferrer nofollow" target="_blank">${link}</a></p>`
          : `<p>${link}</p>`
        : "") +
      (post.firstComment
        ? `<div class="comment"><p class="muted small">${text.firstComment}</p><p class="text" dir="auto">${escapeHtml(post.firstComment)}</p></div>`
        : "") +
      `${when}</article>`
    );
  };
  const notice = input.notice ?? (input.allowFeedback && input.full ? "full" : undefined);
  const status = notice
    ? `<p class="card notice${notice === "sent" ? "" : " bad"}" role="status">${text[notice]}</p>`
    : "";
  const form = input.form ?? { name: "", decision: "", text: "" };
  const choice = (value: string, label: string) =>
    `<label><input type="radio" name="decision" value="${value}"${form.decision === value ? " checked" : ""}>${label}</label>`;
  const feedback =
    input.allowFeedback && !input.full && notice !== "sent"
      ? `<form class="card" method="post" action="${input.path}/feedback">` +
        `<div><h2>${text.feedback}</h2><p class="muted small">${text.feedbackHint}</p></div>` +
        `<label>${text.name}<input type="text" name="name" required maxlength="${FEEDBACK_NAME_MAX}" autocomplete="name" value="${escapeHtml(form.name)}"></label>` +
        `<fieldset><legend>${text.decision}</legend>${choice("", text.comment)}${choice("approve", text.approve)}${choice("changes", text.changes)}</fieldset>` +
        // The parser drops the first newline of a textarea, so one is always added.
        `<label>${text.text}<textarea name="text" maxlength="${FEEDBACK_TEXT_MAX}">\n${escapeHtml(form.text)}</textarea></label>` +
        `<button>${text.send}</button></form>`
      : "";
  const posts = input.posts.map(card).join("");
  return htmlDocument(
    lang,
    input.nonce,
    text.title,
    // The notice comes first: a visitor who sent the form lands at the top of the page.
    `<header><h1>${text.title}</h1><p class="muted">${text.intro}</p>${status}</header>` +
      `<div class="posts">${posts}</div>${feedback}`,
    input.posts.length > 1,
  );
}
