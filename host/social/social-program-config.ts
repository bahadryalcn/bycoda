import type { ProgramConfig } from "../../src/features/social/model/socialProgram";
import { PROGRAM_STEPS } from "../../src/features/social/model/socialProgram";
import { parseSocialAgent } from "../../src/features/social/model/socialPolicy";
import { parseProgramSchedule } from "./social-program-schedule";

const SAFE_FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
function unknownFieldsHint(record: Record<string, unknown>, allowed: readonly string[]): string {
  const unexpected = Object.keys(record).filter((key) => !allowed.includes(key));
  const safeNames = unexpected.filter((key) => SAFE_FIELD_NAME.test(key));
  const named = safeNames.length
    ? ` Unexpected: ${safeNames.slice(0, 5).join(", ")}${safeNames.length > 5 ? ", ..." : ""}.`
    : "";
  return `${named} Allowed fields: ${allowed.join(", ")}.`;
}

function text(
  value: unknown,
  maximum = 20000,
  required = false,
  field = "repeating post text field",
): string {
  if (
    typeof value !== "string" ||
    value.length > maximum ||
    /\0/.test(value) ||
    (required && !value.trim())
  )
    throw new Error(
      `Invalid ${field}. Expected a ${required ? "non-blank " : ""}string of at most ${maximum} characters without NUL bytes.`,
    );
  return value.trim();
}
function strings(raw: unknown, max = 30, field = "repeating post selection"): string[] {
  if (!Array.isArray(raw) || raw.length > max)
    throw new Error(`Invalid ${field}. Expected a list of at most ${max} non-blank strings.`);
  return [...new Set(raw.map((x) => text(x, 300, true, field)))];
}
export function parseProgramConfig(raw: unknown): ProgramConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Invalid repeating post configuration. Expected a JSON object.");
  const c = raw as ProgramConfig;
  const allowed = [
    "name",
    "projectId",
    "accountIds",
    "brief",
    "textAgent",
    "image",
    "strategy",
    "poolCampaignIds",
    "approval",
    "schedule",
    "totalPosts",
    "limits",
    "youtube",
    "mediaOverrides",
  ];
  if (Object.keys(c).some((k) => !allowed.includes(k)))
    throw new Error(
      `Unknown or protected repeating post field.${unknownFieldsHint(c as unknown as Record<string, unknown>, allowed)}`,
    );
  const name = text(c.name, 200, true, "repeating post name"),
    projectId = text(c.projectId, 300, true, "repeating post projectId"),
    accountIds = strings(c.accountIds, 30, "accountIds");
  if (!accountIds.length) throw new Error("Select at least one account.");
  const missingSections = (["brief", "image", "approval", "limits"] as const).filter(
    (key) => !c[key],
  );
  if (missingSections.length)
    throw new Error(
      `Complete the repeating post configuration. Missing required section(s): ${missingSections.join(", ")}.`,
    );
  const briefAllowed = [
    "topic",
    "title",
    "description",
    "audience",
    "language",
    "voice",
    "cta",
    "link",
    "factIds",
    "angles",
  ];
  if (Object.keys(c.brief).some((k) => !briefAllowed.includes(k)))
    throw new Error(
      `Unknown brief field.${unknownFieldsHint(c.brief as unknown as Record<string, unknown>, briefAllowed)}`,
    );
  const brief = {
    topic: text(c.brief.topic, 1000, true, "brief.topic"),
    title: text(c.brief.title, 1000, false, "brief.title"),
    description: text(c.brief.description, 20000, false, "brief.description"),
    audience: text(c.brief.audience, 1000, false, "brief.audience"),
    language: text(c.brief.language, 100, true, "brief.language"),
    voice: text(c.brief.voice, 2000, false, "brief.voice"),
    cta: text(c.brief.cta, 1000, false, "brief.cta"),
    factIds: strings(c.brief.factIds, 100, "brief.factIds"),
    ...(c.brief.angles ? { angles: strings(c.brief.angles, 20, "brief.angles") } : {}),
    ...(c.brief.link ? { link: text(c.brief.link, 2048, false, "brief.link") } : {}),
  };
  if (brief.link) {
    const u = new URL(brief.link);
    if (u.protocol !== "https:" || u.username || u.password)
      throw new Error("Use an HTTPS public link without credentials.");
  }
  if (!["unique", "repeat", "pool"].includes(c.strategy))
    throw new Error('Choose a content strategy. Expected one of: "unique", "repeat", "pool".');
  const poolCampaignIds = strings(c.poolCampaignIds, 100, "poolCampaignIds");
  if (c.strategy === "pool" && !poolCampaignIds.length)
    throw new Error("Select an approved content pool.");
  const imageAllowed = ["mode", "provider", "model", "aspectRatio", "media"];
  if (Object.keys(c.image).some((k) => !imageAllowed.includes(k)))
    throw new Error(
      `Invalid image configuration.${unknownFieldsHint(c.image as unknown as Record<string, unknown>, imageAllowed)}`,
    );
  if (!["none", "existing", "generate"].includes(c.image.mode))
    throw new Error(
      'Invalid image configuration. Expected image.mode to be one of: "none", "existing", "generate".',
    );
  if (!["automatic", "codex", "gemini", "comfyui", "openai-api"].includes(c.image.provider))
    throw new Error(
      'Invalid image configuration. Expected image.provider to be one of: "automatic", "codex", "gemini", "comfyui", "openai-api".',
    );
  if (!["1:1", "4:5", "16:9"].includes(c.image.aspectRatio))
    throw new Error(
      'Invalid image configuration. Expected image.aspectRatio to be one of: "1:1", "4:5", "16:9".',
    );
  if (!Array.isArray(c.image.media) || c.image.media.length > 4)
    throw new Error("Select up to four media files.");
  const mediaAllowed = ["kind", "url", "uploadId", "alt"];
  const media = c.image.media.map((m) => {
    if (!m || typeof m !== "object" || Array.isArray(m))
      throw new Error("Invalid media. Expected a media object with kind and url or uploadId.");
    if (Object.keys(m).some((k) => !mediaAllowed.includes(k)))
      throw new Error(
        `Invalid media.${unknownFieldsHint(m as unknown as Record<string, unknown>, mediaAllowed)}`,
      );
    if (!["image", "video"].includes(m.kind))
      throw new Error('Invalid media. Expected kind to be "image" or "video".');
    if (!m.url && !m.uploadId) throw new Error("Choose a media source.");
    if (m.url) {
      const u = new URL(text(m.url, 2048, true, "media.url"));
      if (u.protocol !== "https:" || u.username || u.password)
        throw new Error("Use HTTPS media URLs.");
    }
    return {
      kind: m.kind,
      ...(m.url ? { url: m.url } : { uploadId: text(m.uploadId, 300, true, "media.uploadId") }),
      ...(m.alt ? { alt: text(m.alt, 2000, false, "media.alt") } : {}),
    };
  });
  if (c.image.mode === "existing" && !media.length) throw new Error("Select existing media.");
  const approvalAllowed = ["mode", "steps"];
  if (Object.keys(c.approval).some((k) => !approvalAllowed.includes(k)))
    throw new Error(
      `Invalid approval steps.${unknownFieldsHint(c.approval as unknown as Record<string, unknown>, approvalAllowed)}`,
    );
  if (!["approved", "semi", "automatic"].includes(c.approval.mode))
    throw new Error(
      'Invalid approval steps. Expected approval.mode to be one of: "approved", "semi", "automatic".',
    );
  if (!Array.isArray(c.approval.steps) || c.approval.steps.some((s) => !PROGRAM_STEPS.includes(s)))
    throw new Error(
      `Invalid approval steps. Expected an array of values from: ${PROGRAM_STEPS.map((s) => JSON.stringify(s)).join(", ")}.`,
    );
  if (
    c.totalPosts !== null &&
    (!Number.isSafeInteger(c.totalPosts) || c.totalPosts < 1 || c.totalPosts > 10000)
  )
    throw new Error("Choose 1–10000 posts or explicit continuous mode.");
  const limitsAllowed = [
    "dailyPosts",
    "dailyGenerations",
    "totalGenerations",
    "maxImageGenerations",
  ];
  if (
    Object.keys(c.limits).some((k) => !limitsAllowed.includes(k)) ||
    Object.values(c.limits).length !== 4 ||
    Object.values(c.limits).some((v) => !Number.isSafeInteger(v) || v < 1 || v > 100000)
  )
    throw new Error(
      `Set positive publishing and generation budgets. Required integer fields (1 to 100000): ${limitsAllowed.join(", ")}.`,
    );
  let youtube: ProgramConfig["youtube"];
  if (c.youtube) {
    const youtubeAllowed = ["title", "privacy", "madeForKids", "containsSyntheticMedia", "format"];
    if (Object.keys(c.youtube).some((k) => !youtubeAllowed.includes(k)))
      throw new Error(
        `Set explicit YouTube declarations.${unknownFieldsHint(c.youtube as unknown as Record<string, unknown>, youtubeAllowed)}`,
      );
    if (
      !["private", "unlisted", "public"].includes(c.youtube.privacy) ||
      typeof c.youtube.madeForKids !== "boolean" ||
      typeof c.youtube.containsSyntheticMedia !== "boolean" ||
      (c.youtube.format !== undefined &&
        c.youtube.format !== "video" &&
        c.youtube.format !== "short")
    )
      throw new Error(
        'Set explicit YouTube declarations. Expected privacy ("private", "unlisted", "public"), booleans madeForKids and containsSyntheticMedia, and optional format ("video" or "short").',
      );
    youtube = { ...c.youtube, title: text(c.youtube.title, 100, true, "youtube.title") };
  }
  let mediaOverrides: ProgramConfig["mediaOverrides"];
  if (c.mediaOverrides) {
    if (
      typeof c.mediaOverrides !== "object" ||
      Array.isArray(c.mediaOverrides) ||
      Object.keys(c.mediaOverrides).some((id) => !accountIds.includes(id))
    )
      throw new Error("Media override requires a selected account.");
    mediaOverrides = {};
    for (const [id, assets] of Object.entries(c.mediaOverrides)) {
      if (!Array.isArray(assets) || assets.length > 4)
        throw new Error(
          "Invalid account media override. Expected an array of at most 4 media entries.",
        );
      mediaOverrides[id] = assets.map((m) => {
        if (!m || typeof m !== "object" || Array.isArray(m))
          throw new Error(
            "Invalid account media. Expected a media object with kind and url or uploadId.",
          );
        if (Object.keys(m).some((k) => !mediaAllowed.includes(k)))
          throw new Error(
            `Invalid account media.${unknownFieldsHint(m as unknown as Record<string, unknown>, mediaAllowed)}`,
          );
        if (!["image", "video"].includes(m.kind) || (!m.url && !m.uploadId))
          throw new Error(
            'Invalid account media. Expected kind ("image" or "video") and either url or uploadId.',
          );
        if (m.url) {
          const u = new URL(m.url);
          if (u.protocol !== "https:" || u.username || u.password)
            throw new Error("Use HTTPS account media.");
        }
        return {
          kind: m.kind,
          ...(m.url ? { url: text(m.url, 2048, true, "mediaOverride.url") } : {}),
          ...(m.uploadId
            ? { uploadId: text(m.uploadId, 300, true, "mediaOverride.uploadId") }
            : {}),
          ...(m.alt ? { alt: text(m.alt, 1000, false, "mediaOverride.alt") } : {}),
        };
      });
    }
  }
  return {
    name,
    projectId,
    accountIds,
    brief,
    ...(c.textAgent ? { textAgent: parseSocialAgent(c.textAgent) } : {}),
    image: {
      mode: c.image.mode,
      provider: c.image.provider,
      aspectRatio: c.image.aspectRatio,
      media,
      ...(c.image.model ? { model: text(c.image.model, 200, true) } : {}),
    },
    strategy: c.strategy,
    poolCampaignIds,
    approval: { mode: c.approval.mode, steps: [...new Set(c.approval.steps)] },
    schedule: parseProgramSchedule(c.schedule),
    totalPosts: c.totalPosts,
    limits: { ...c.limits },
    ...(youtube ? { youtube } : {}),
    ...(mediaOverrides ? { mediaOverrides } : {}),
  };
}

export function validateGeneratedClaims(text: string, source: string) {
  const patterns = [
    /\d+(?:[.,]\d+)?\s*(?:%|USD|EUR|TRY|TL|€|\$|₺)/giu,
    /\bv\d+(?:\.\d+)+\b/giu,
    /\b20\d{2}(?:-\d{2}-\d{2})?\b/gu,
    /\b\d+\s*(?:days?|months?|years?|gün|ay|yıl)\b/giu,
  ];
  for (const pattern of patterns)
    for (const claim of text.match(pattern) ?? [])
      if (!source.toLocaleLowerCase().includes(claim.toLocaleLowerCase()))
        throw new Error(
          "A generated price, date, version or numeric promise is not supported by the owner brief/facts. Edit or review it.",
        );
  for (const link of text.match(/https?:\/\/[^\s)\]]+/giu) ?? [])
    if (!source.includes(link.replace(/[.,;!?]+$/, "")))
      throw new Error("AI generated an unapproved link. Edit the content before publishing.");
  if (/\bsk-[A-Za-z0-9_-]{20,}\b/.test(text))
    throw new Error("Generated content resembles a credential and requires owner review.");
}
export function nearDuplicate(a: string, b: string): boolean {
  const words = (s: string) =>
    new Set(
      s
        .toLocaleLowerCase()
        .replace(/https?:\/\/\S+/g, "")
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .split(/\s+/)
        .filter(Boolean),
    );
  const x = words(a),
    y = words(b);
  if (!x.size || !y.size) return a.trim() === b.trim();
  const common = [...x].filter((w) => y.has(w)).length;
  return common / (x.size + y.size - common) >= 0.8;
}
