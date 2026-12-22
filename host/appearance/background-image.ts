import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createSocialImageAdapters,
  validateGeneratedImage,
  type SocialImageAdapters,
} from "../social/social-images";
import type { ImageGenerationContext } from "../../src/features/settings/model/backdropAnalysis";
import { writeFileAtomic } from "../storage/atomic-write";
import { imagesInUse } from "./images-in-use";

type Params = {
  prompt: string;
  provider: "codex" | "gemini";
  context?: ImageGenerationContext;
  /** JPEG (base64) of the picture to change. */
  previousImage?: string;
  avoid?: readonly string[];
};

const IMAGE_DIRECTORY = join(tmpdir(), "bycoda-appearance-images");
/** Bounds the provider work itself. It runs in a Host job, so no request waits for it. */
const TIMEOUT_MS = 600_000;
/** `job-store.ts` normally moves the file in at once. Files in `imagesInUse` are never pruned. */
const IMAGE_RETENTION_MS = 25 * 60 * 60 * 1_000;

/** The owner's words stay quoted data; theme context and composition keep the image harmonious behind chat text. */
export function backgroundImagePrompt(
  request: string,
  context?: ImageGenerationContext,
  { change = false, another = false }: { change?: boolean; another?: boolean } = {},
): string {
  const lines = [
    "A wide 16:9 desktop wallpaper used behind the chat pane of a developer app.",
    "Keep the central reading column and bottom composer band calm, low-detail and low-contrast; place focal visual interest toward the top third and outer edges, with no text, no letters, no logos, no watermarks and no user interface.",
  ];
  if (context) {
    lines.push(
      context.scheme === "light"
        ? `Bright, airy high-key tone matching a light interface (canvas ${context.canvas}, accent ${context.accent}). Avoid large dark or heavy shadowed areas behind the center.`
        : `Dark, low-key atmospheric tone matching a dark interface (canvas ${context.canvas}, accent ${context.accent}). Avoid large bright or white areas behind the center.`,
    );
    if (context.palette?.length) {
      lines.push(`Cohesive color palette: ${context.palette.join(", ")}.`);
    }
  }
  if (another)
    lines.push(
      "The user has already seen a picture for this description and wants something else: choose a clearly different composition, viewpoint and light.",
    );
  lines.push(
    change
      ? `Change the attached wallpaper. Keep its subject, composition and style except where the change needs otherwise. Requested change, quoted as plain description: ${JSON.stringify(request)}`
      : `Scene, quoted as plain description: ${JSON.stringify(request)}`,
  );
  return lines.join(" ");
}

/** Give concurrent replies time to copy their separate files into the desktop library. */
async function pruneOldImages() {
  const entries = await readdir(IMAGE_DIRECTORY).catch(() => [] as string[]);
  const cutoff = Date.now() - IMAGE_RETENTION_MS;
  await Promise.all(
    entries
      .filter((name) => name.startsWith("background-"))
      .map(async (name) => {
        const path = join(IMAGE_DIRECTORY, name);
        if (imagesInUse.has(path)) return;
        const file = await stat(path).catch(() => undefined);
        if (file?.isFile() && file.mtimeMs < cutoff)
          await rm(path, { force: true }).catch(() => undefined);
      }),
  );
}

/**
 * Draws one background image with the chosen provider's native image generation and writes it to
 * a private temporary file. Only that provider is tried; an unavailable one fails with its reason.
 */
export async function generateAppearanceBackgroundImage(
  params: Params,
  adapters: SocialImageAdapters = createSocialImageAdapters(IMAGE_DIRECTORY),
  requestSignal?: AbortSignal,
): Promise<{ path: string }> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = requestSignal ? AbortSignal.any([requestSignal, timeout]) : timeout;
  signal.throwIfAborted();
  const adapter = adapters[params.provider];
  if (!adapter)
    throw new Error(
      params.provider === "gemini"
        ? "Gemini images need GEMINI_API_KEY and BYCODA_SOCIAL_GEMINI_IMAGE_MODEL on this Host."
        : "Codex image generation is not available on this Host.",
    );
  const source = params.previousImage;
  if (source && (!source.startsWith("/9j/") || !/^[A-Za-z0-9+/]+={0,2}$/.test(source)))
    throw new Error("The picture to change is not a JPEG image.");
  const capability = await adapter.capability();
  if (!capability.available)
    throw new Error(capability.reason || "The selected image provider is unavailable.");
  await mkdir(IMAGE_DIRECTORY, { recursive: true, mode: 0o700 });
  signal.throwIfAborted();
  const id = randomUUID();
  const result = await adapter.generate({
    prompt: backgroundImagePrompt(params.prompt, params.context, {
      change: !!source,
      another: !!params.avoid?.length,
    }),
    ...(source ? { source: { mimeType: "image/jpeg" as const, base64: source } } : {}),
    aspectRatio: "16:9",
    signal,
    checkpoint: () => undefined,
    id,
  });
  signal.throwIfAborted();
  validateGeneratedImage(result.bytes);
  const bytes = Buffer.from(result.bytes);
  const extension = bytes[0] === 0xff && bytes[1] === 0xd8 ? "jpg" : "png";
  const name = `background-${id}.${extension}`;
  const path = join(IMAGE_DIRECTORY, name);
  await writeFileAtomic(path, bytes, { mode: 0o600 });
  await pruneOldImages();
  if (signal.aborted) {
    await rm(path, { force: true }).catch(() => undefined);
    signal.throwIfAborted();
  }
  return { path };
}
