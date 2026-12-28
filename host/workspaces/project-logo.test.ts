import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, realpath, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  detectHostProjectLogo,
  extractDocumentIcons,
  HOST_LOGO_CACHE_TTL_MS,
  invalidateHostProjectLogo,
  MAX_HOST_LOGO_BYTES,
  readHostLogoFile,
  validateHostLogoBytes,
} from "./project-logo";

const dirs: string[] = [];

async function tempDir(label: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), `bycoda-host-logo-${label}-`)));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  invalidateHostProjectLogo();
  while (dirs.length) {
    await rm(dirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

// Minimal valid 1x1 PNG (IHDR + IDAT + IEND)
const VALID_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

// Minimal valid 16x16 ICO header + 16-byte directory entry + minimal 1-byte payload
function makeIco(): Buffer {
  const buf = Buffer.alloc(23);
  buf.writeUInt16LE(0, 0); // reserved
  buf.writeUInt16LE(1, 2); // type = icon
  buf.writeUInt16LE(1, 4); // count = 1
  buf[6] = 16; // width
  buf[7] = 16; // height
  buf.writeUInt32LE(1, 14); // size = 1
  buf.writeUInt32LE(22, 18); // offset = 22
  buf[22] = 0x28;
  return buf;
}

describe("host project logo detection", () => {
  it("extracts icon links from HTML and route heads", () => {
    expect(
      extractDocumentIcons('<head><LINK href="/brand/mark.svg?v=2" rel="icon"></head>'),
    ).toEqual([["/brand/mark.svg?v=2", 840]]);
    expect(
      extractDocumentIcons(
        `<link rel="stylesheet" href="a.css"><link rel='shortcut icon' href='f.png'><link rel="apple-touch-icon" href="a.png">`,
      ),
    ).toEqual([
      ["f.png", 820],
      ["a.png", 760],
    ]);
    expect(
      extractDocumentIcons(
        'links: [{ rel: "stylesheet", href: css }, { rel: "icon", href: "/logo.png" }]',
      ),
    ).toEqual([["/logo.png", 840]]);
  });

  it("prefers declared manifest SVG over fallback favicon.ico", async () => {
    const root = await tempDir("manifest");
    await mkdir(join(root, "public/brand"), { recursive: true });
    await writeFile(join(root, "favicon.ico"), makeIco());
    await writeFile(join(root, "public/brand/mark.svg"), "<svg><rect/></svg>");
    await writeFile(
      join(root, "public/manifest.webmanifest"),
      JSON.stringify({ icons: [{ src: "/brand/mark.svg", sizes: "any" }] }),
    );

    const logo = await detectHostProjectLogo(root);
    expect(logo).toEqual({
      ext: "svg",
      mimeType: "image/svg+xml",
      dataBase64: Buffer.from("<svg><rect/></svg>").toString("base64"),
    });
  });

  it("discovers Tauri, Expo, and package.json extensionless icons", async () => {
    const tauriRoot = await tempDir("tauri");
    await mkdir(join(tauriRoot, "src-tauri/icons"), { recursive: true });
    await writeFile(join(tauriRoot, "src-tauri/icons/32x32.png"), VALID_PNG);
    await writeFile(join(tauriRoot, "src-tauri/icons/128x128.png"), VALID_PNG);
    await writeFile(join(tauriRoot, "src-tauri/icons/icon.ico"), makeIco());
    await writeFile(
      join(tauriRoot, "src-tauri/tauri.conf.json"),
      JSON.stringify({
        bundle: { icon: ["icons/32x32.png", "icons/128x128.png", "icons/icon.ico"] },
      }),
    );
    expect(await detectHostProjectLogo(tauriRoot)).toMatchObject({
      ext: "png",
      mimeType: "image/png",
      dataBase64: VALID_PNG.toString("base64"),
    });

    const pkgRoot = await tempDir("pkg");
    await mkdir(join(pkgRoot, "build"), { recursive: true });
    await writeFile(join(pkgRoot, "build/icon.svg"), "<svg/>");
    await writeFile(
      join(pkgRoot, "package.json"),
      JSON.stringify({ build: { icon: "build/icon" } }),
    );
    expect(await detectHostProjectLogo(pkgRoot)).toMatchObject({
      ext: "svg",
      mimeType: "image/svg+xml",
    });
  });

  it("rejects invalid, oversized, DOCTYPE, and path-escaping logo files", async () => {
    expect(validateHostLogoBytes(Buffer.from("plain text"), "png")).toBe(false);
    expect(
      validateHostLogoBytes(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "png"),
    ).toBe(false);
    expect(validateHostLogoBytes(VALID_PNG, "png")).toBe(true);
    expect(validateHostLogoBytes(Buffer.from("<svg/>"), "svg")).toBe(true);
    expect(validateHostLogoBytes(Buffer.from("<!DOCTYPE svg><svg/>"), "svg")).toBe(false);
    expect(validateHostLogoBytes(Buffer.from("<html/>"), "svg")).toBe(false);
    expect(validateHostLogoBytes(Buffer.from("<svg/><svg/>"), "svg")).toBe(false);
    expect(validateHostLogoBytes(Buffer.alloc(MAX_HOST_LOGO_BYTES + 1), "png")).toBe(false);

    const outer = await tempDir("escape-outer");
    const root = join(outer, "project");
    await mkdir(root);
    await writeFile(join(outer, "secret.svg"), "<svg/>");
    await writeFile(join(root, "index.html"), '<link rel="icon" href="../secret.svg">');
    expect(await detectHostProjectLogo(root)).toBeNull();

    // Symlink pointing outside project root is also refused
    const linkPath = join(root, "favicon.svg");
    await symlink(join(outer, "secret.svg"), linkPath).catch(() => undefined);
    invalidateHostProjectLogo();
    expect(await detectHostProjectLogo(root)).toBeNull();
  });

  it("caches detected logos and re-detects when the file changes or disappears", async () => {
    const root = await tempDir("cache");
    const svgPath = join(root, "favicon.svg");
    await writeFile(svgPath, "<svg><circle/></svg>");
    const first = await detectHostProjectLogo(root);
    const second = await detectHostProjectLogo(root);
    expect(second).toBe(first);

    await writeFile(svgPath, "<svg><rect width='10' height='10'/></svg>");
    const updated = await detectHostProjectLogo(root);
    expect(updated?.dataBase64).toBe(
      Buffer.from("<svg><rect width='10' height='10'/></svg>").toString("base64"),
    );

    await unlink(svgPath);
    expect(await detectHostProjectLogo(root)).toBeNull();
  });

  it("expires cached found logos after TTL without renewing the timestamp on hits", async () => {
    let now = 10_000;
    const spy = vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      const root = await tempDir("cache-ttl");
      await writeFile(join(root, "favicon.ico"), makeIco());
      const first = await detectHostProjectLogo(root);
      expect(first?.ext).toBe("ico");

      // Add a higher-priority manifest logo while favicon.ico stays untouched.
      await writeFile(join(root, "brand.svg"), "<svg><rect/></svg>");
      await writeFile(
        join(root, "manifest.webmanifest"),
        JSON.stringify({ icons: [{ src: "/brand.svg", sizes: "any" }] }),
      );

      // A cache hit halfway through TTL must not extend the expiry window.
      now += HOST_LOGO_CACHE_TTL_MS / 2;
      expect((await detectHostProjectLogo(root))?.ext).toBe("ico");

      now += HOST_LOGO_CACHE_TTL_MS / 2 + 1;
      const refreshed = await detectHostProjectLogo(root);
      expect(refreshed?.ext).toBe("svg");
    } finally {
      spy.mockRestore();
    }
  });

  it("refuses files swapped after open or outside the canonical root", async () => {
    const outer = await tempDir("toctou");
    const root = join(outer, "project");
    await mkdir(root);
    const original = join(root, "favicon.svg");
    const replacement = join(root, "replacement.svg");
    const outside = join(outer, "outside.svg");
    await writeFile(original, "<svg><circle/></svg>");
    await writeFile(replacement, "<svg><rect/></svg>");
    await writeFile(outside, "<svg><line/></svg>");

    // Path outside canonicalRoot is rejected even if opened directly.
    expect(await readHostLogoFile(root, outside)).toBeNull();

    // Swapping the path to another file after open fails dev/ino verification.
    const swapped = await readHostLogoFile(root, original, MAX_HOST_LOGO_BYTES, async () => {
      await rename(replacement, original);
    });
    expect(swapped).toBeNull();
  });

  it("uses ASCII-only lowercasing so characters like Turkish İ never shift link offsets", () => {
    const html =
      '<head><title>İstanbul İİİ</title><LINK REL="icon" HREF="/brand/İ-mark.svg" data-title="İ"></head>';
    expect(extractDocumentIcons(html)).toEqual([["/brand/İ-mark.svg", 840]]);
  });
});
