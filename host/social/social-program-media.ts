import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, extname, relative } from "node:path";
import { existingPath } from "../workspaces/workspace";

export type SocialMediaKind = "video" | "image" | "audio";

export const SOCIAL_MEDIA_MAX_BYTES: Record<SocialMediaKind, number> = {
  image: 25 * 1024 * 1024, // 25 MiB
  audio: 100 * 1024 * 1024, // 100 MiB
  video: 512 * 1024 * 1024, // 512 MiB
};

const MAX_CAPTION_CHARS = 10_000;
const HEADER_CAPTURE_BYTES = 16;

const ALLOWED_EXTENSIONS: Record<SocialMediaKind, Readonly<Record<string, string>>> = {
  video: {
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
  },
  image: {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
  },
  audio: {
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
  },
};

export type PrepareStudioMediaForSocialInput = {
  workspaceRoot: string;
  filePath: string;
  mediaKind: SocialMediaKind;
  caption?: string;
};

export type PreparedStudioSocialMedia = {
  filePath: string;
  relativePath: string;
  fileName: string;
  mediaKind: SocialMediaKind;
  mimeType: string;
  extension: string;
  sizeBytes: number;
  sha256: string;
  caption?: string;
  /** Preparing a Studio asset never grants Social publishing or sending authority. */
  requiresOwnerApproval: true;
  authorityGranted: false;
  synthIdDisclosureNote: string;
};

function matchesPng(header: Buffer): boolean {
  return (
    header.length >= 8 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a
  );
}

function matchesJpeg(header: Buffer): boolean {
  return header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
}

function matchesWebp(header: Buffer): boolean {
  return (
    header.length >= 12 &&
    header.subarray(0, 4).toString("ascii") === "RIFF" &&
    header.subarray(8, 12).toString("ascii") === "WEBP"
  );
}

function matchesWav(header: Buffer): boolean {
  return (
    header.length >= 12 &&
    header.subarray(0, 4).toString("ascii") === "RIFF" &&
    header.subarray(8, 12).toString("ascii") === "WAVE"
  );
}

function matchesMp3(header: Buffer): boolean {
  if (header.length >= 3 && header.subarray(0, 3).toString("ascii") === "ID3") {
    return true;
  }
  return header.length >= 2 && header[0] === 0xff && (header[1] & 0xe0) === 0xe0;
}

function matchesIsoVideo(header: Buffer, extension: string): boolean {
  if (header.length < 8) return false;
  const boxType = header.subarray(4, 8).toString("ascii");
  if (boxType === "ftyp") return true;
  if (extension === ".mov") {
    return boxType === "moov" || boxType === "wide" || boxType === "mdat" || boxType === "free";
  }
  return false;
}

function validateMagicBytes(
  header: Buffer,
  mediaKind: SocialMediaKind,
  extension: string,
): boolean {
  if (mediaKind === "image") {
    if (extension === ".png") return matchesPng(header);
    if (extension === ".jpg" || extension === ".jpeg") return matchesJpeg(header);
    if (extension === ".webp") return matchesWebp(header);
    return false;
  }
  if (mediaKind === "audio") {
    if (extension === ".wav") return matchesWav(header);
    if (extension === ".mp3") return matchesMp3(header);
    return false;
  }
  if (mediaKind === "video") {
    if (extension === ".mp4" || extension === ".mov") return matchesIsoVideo(header, extension);
    return false;
  }
  return false;
}

async function hashAndReadHeader(
  filePath: string,
): Promise<{ header: Buffer; sha256: string; bytesRead: number }> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const headerChunks: Buffer[] = [];
    let headerLen = 0;
    let bytesRead = 0;
    const stream = createReadStream(filePath);
    stream.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytesRead += buf.byteLength;
      hash.update(buf);
      if (headerLen < HEADER_CAPTURE_BYTES) {
        const slice = buf.subarray(0, HEADER_CAPTURE_BYTES - headerLen);
        headerChunks.push(slice);
        headerLen += slice.byteLength;
      }
    });
    stream.once("error", reject);
    stream.once("end", () => {
      resolve({
        header: Buffer.concat(headerChunks),
        sha256: hash.digest("hex"),
        bytesRead,
      });
    });
  });
}

/**
 * Validates and packages a Studio-produced workspace media file into a Social draft/campaign
 * custody descriptor without granting any publish/send authority.
 */
export async function prepareStudioMediaForSocial(
  input: PrepareStudioMediaForSocialInput,
): Promise<PreparedStudioSocialMedia> {
  if (!input.workspaceRoot || !input.workspaceRoot.trim()) {
    throw new Error("workspaceRoot is required.");
  }
  const allowedForKind = ALLOWED_EXTENSIONS[input.mediaKind];
  if (!allowedForKind) {
    throw new Error(`Unsupported social media kind: ${String(input.mediaKind)}`);
  }

  let caption: string | undefined;
  if (input.caption !== undefined) {
    if (typeof input.caption !== "string" || input.caption.includes("\0")) {
      throw new Error("Caption must be a valid string without NUL bytes.");
    }
    const trimmed = input.caption.trim();
    if (trimmed.length > MAX_CAPTION_CHARS) {
      throw new Error(`Caption exceeds maximum length of ${MAX_CAPTION_CHARS} characters.`);
    }
    if (trimmed.length > 0) caption = trimmed;
  }

  // existingPath enforces workspacePath containment and resolves symlinks against workspaceRoot.
  const resolvedPath = await existingPath(input.workspaceRoot, input.filePath);
  const info = await stat(resolvedPath);
  if (!info.isFile()) {
    throw new Error("Studio social media path must point to a regular file.");
  }
  if (info.size <= 0) {
    throw new Error("Studio social media file must not be empty.");
  }
  const maxBytes = SOCIAL_MEDIA_MAX_BYTES[input.mediaKind];
  if (info.size > maxBytes) {
    throw new Error(
      `Studio ${input.mediaKind} file (${info.size} bytes) exceeds social media limit (${maxBytes} bytes).`,
    );
  }

  const extension = extname(resolvedPath).toLowerCase();
  const mimeType = allowedForKind[extension];
  if (!mimeType) {
    const allowed = Object.keys(allowedForKind).join(", ");
    throw new Error(
      `Unsupported ${input.mediaKind} file extension "${extension || "(none)"}". Allowed: ${allowed}.`,
    );
  }

  const { header, sha256, bytesRead } = await hashAndReadHeader(resolvedPath);
  if (bytesRead <= 0) {
    throw new Error("Studio social media file must not be empty.");
  }
  if (!validateMagicBytes(header, input.mediaKind, extension)) {
    throw new Error(
      `File contents do not match expected ${input.mediaKind} (${extension}) magic bytes.`,
    );
  }

  return {
    filePath: resolvedPath,
    relativePath: relative(input.workspaceRoot, resolvedPath).split("\\").join("/"),
    fileName: basename(resolvedPath),
    mediaKind: input.mediaKind,
    mimeType,
    extension,
    sizeBytes: bytesRead,
    sha256,
    ...(caption ? { caption } : {}),
    requiresOwnerApproval: true,
    authorityGranted: false,
    synthIdDisclosureNote:
      "Google AI Studio outputs carry invisible SynthID watermarks; include platform synthetic-media disclosure where required before owner-approved publishing.",
  };
}
