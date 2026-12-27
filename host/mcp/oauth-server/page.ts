import { randomBytes } from "node:crypto";
import { OAUTH_PAGE_STYLE, oauthPageLang } from "../hub/oauth/page";
import type { OAuthScope } from "./scopes";

// Pages of the Host's authorization endpoint. The consent page shows the match code the owner
// types into bycoda and polls for the decision; it has no approve control of its own. Text is
// English or Turkish by `Accept-Language`, like the Hub's sign-in pages.

type Lang = ReturnType<typeof oauthPageLang>;

const SCOPE_LABELS: Record<Lang, Record<OAuthScope, string>> = {
  en: {
    "conversation:read": "Conversation: Read",
    "conversation:write": "Conversation: Write",
    "runtime-logs:read": "Runtime logs: Read",
    "social:read": "Social media: Read",
    "social:write": "Social media: Write",
    "hub:read": "MCP servers: Read",
  },
  tr: {
    "conversation:read": "Konuşma: Okuma",
    "conversation:write": "Konuşma: Yazma",
    "runtime-logs:read": "Çalışma zamanı logları: Okuma",
    "social:read": "Sosyal medya: Okuma",
    "social:write": "Sosyal medya: Yazma",
    "hub:read": "MCP sunucuları: Okuma",
  },
};

const TEXTS = {
  en: {
    title: "Approve in bycoda",
    unnamed: "An MCP client",
    wants: "wants to connect to bycoda on this computer.",
    access: "Requested access",
    returns: "Returns to",
    code: "Match code",
    hint: "Open bycoda, go to Settings > MCP > External MCP access and enter this code to approve. Enter it only in bycoda.",
    waiting: "Waiting for approval…",
    approved: "Approved. Returning to the app…",
    denied: "Not approved. You can close this tab.",
    closed: "This request is closed. Start the connection again from the app.",
    retry: "Can't reach bycoda. Retrying…",
    invalidTitle: "This connection link isn't valid",
    invalidHint: "Start the connection again from the app.",
    busyTitle: "Too many connection requests",
    busyHint: "Wait a minute, then start the connection again from the app.",
  },
  tr: {
    title: "bycoda'da onayla",
    unnamed: "Bir MCP istemcisi",
    wants: "bu bilgisayardaki bycoda'ya bağlanmak istiyor.",
    access: "İstenen erişim",
    returns: "Dönüş adresi",
    code: "Eşleşme kodu",
    hint: "bycoda'yı açın, Ayarlar > MCP > Dış MCP erişimi bölümüne gidin ve onaylamak için bu kodu girin. Bu kodu yalnızca bycoda'ya girin.",
    waiting: "Onay bekleniyor…",
    approved: "Onaylandı. Uygulamaya dönülüyor…",
    denied: "Onaylanmadı. Bu sekmeyi kapatabilirsiniz.",
    closed: "Bu istek kapandı. Bağlantıyı uygulamadan yeniden başlatın.",
    retry: "bycoda'ya ulaşılamıyor. Yeniden deneniyor…",
    invalidTitle: "Bu bağlantı geçerli değil",
    invalidHint: "Bağlantıyı uygulamadan yeniden başlatın.",
    busyTitle: "Çok fazla bağlantı isteği",
    busyHint: "Bir dakika bekleyin, sonra bağlantıyı uygulamadan yeniden başlatın.",
  },
} satisfies Record<Lang, Record<string, string>>;

const EXTRA_STYLE =
  ".who{margin:0 0 20px}.who strong{color:var(--ink);overflow-wrap:anywhere}" +
  "h2{margin:20px 0 6px;font-size:13px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}" +
  "ul{margin:0;padding:0;list-style:none}li{margin:2px 0}" +
  ".code{margin:4px 0 12px;font:600 32px/1.2 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.18em}" +
  ".host{overflow-wrap:anywhere}.status{margin-top:20px;color:var(--ink)}";

export function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!,
  );
}

/** A fresh nonce per page for its inline style and script. */
export const pageNonce = () => randomBytes(16).toString("base64");

/** No framing, no external loads, no form posts; the script may only call this origin. */
export function pageHeaders(nonce: string): Record<string, string> {
  return {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  };
}

function htmlDocument(lang: Lang, nonce: string, body: string, script = "") {
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>bycoda</title><style nonce="${nonce}">${OAUTH_PAGE_STYLE}${EXTRA_STYLE}</style></head><body><main><div class="brand">bycoda</div>${body}</main>${script}</body></html>`;
}

export function authorizeErrorPage(
  kind: "invalid" | "busy",
  acceptLanguage: string | undefined,
  nonce: string,
): string {
  const lang = oauthPageLang(acceptLanguage);
  const text = TEXTS[lang];
  const [title, hint] =
    kind === "busy" ? [text.busyTitle, text.busyHint] : [text.invalidTitle, text.invalidHint];
  return htmlDocument(lang, nonce, `<h1>${title}</h1><p>${hint}</p>`);
}

export function consentPage(input: {
  consentId: string;
  browserNonce: string;
  code: string;
  clientName: string | undefined;
  redirectHost: string;
  scopes: readonly OAuthScope[];
  acceptLanguage: string | undefined;
  nonce: string;
}): string {
  const lang = oauthPageLang(input.acceptLanguage);
  const text = TEXTS[lang];
  const scopes = input.scopes
    .map((scope) => `<li>${escapeHtml(SCOPE_LABELS[lang][scope])}</li>`)
    .join("");
  const body =
    `<h1>${text.title}</h1>` +
    `<p class="who"><strong>${escapeHtml(input.clientName ?? text.unnamed)}</strong> ${text.wants}</p>` +
    `<h2>${text.code}</h2><div class="code" id="code">${escapeHtml(input.code)}</div><p>${text.hint}</p>` +
    `<h2>${text.access}</h2><ul>${scopes}</ul>` +
    `<h2>${text.returns}</h2><p class="host">${escapeHtml(input.redirectHost)}</p>` +
    `<p class="status" id="status" role="status">${text.waiting}</p>`;
  // `<` is escaped so no value can close the script element.
  const config = JSON.stringify({
    id: input.consentId,
    nonce: input.browserNonce,
    t: {
      waiting: text.waiting,
      approved: text.approved,
      denied: text.denied,
      closed: text.closed,
      retry: text.retry,
    },
  }).replace(/</g, "\\u003c");
  const script = `<script nonce="${input.nonce}">(()=>{const c=${config};const s=document.getElementById("status");async function poll(){try{const r=await fetch("/oauth/consent",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:c.id,nonce:c.nonce}),cache:"no-store",credentials:"omit"});if(r.status===404){s.textContent=c.t.closed;return}const d=await r.json();if(d.status==="pending"){s.textContent=c.t.waiting;setTimeout(poll,1500);return}if(typeof d.redirect==="string"){s.textContent=d.status==="approved"?c.t.approved:c.t.denied;location.replace(d.redirect);return}s.textContent=c.t.closed}catch{s.textContent=c.t.retry;setTimeout(poll,3000)}}poll()})();</script>`;
  return htmlDocument(lang, input.nonce, body, script);
}
