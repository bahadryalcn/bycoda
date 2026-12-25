import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validateOpenTarget } from "./bypilot-windows";
import { validateMacOpenTarget } from "./bypilot-macos";

const file = async () => ({ isFile: () => true, isDirectory: () => false, mode: 0o644 });
const directory = async () => ({ isFile: () => false, isDirectory: () => true });

describe("desktop.open opens only types that are not run", () => {
  it.each([
    "x.py",
    "x.pyw",
    "x.url",
    "x.chm",
    "x.ahk",
    "x.msix",
    "x.appinstaller",
    "x.scf",
    "x.sh",
    "x.settingcontent-ms",
    "x.ps1",
    "x.exe",
    "x.lnk",
    "x.html",
    "x.svg",
    "x.docm",
    "run",
  ])("refuses %s on Windows", async (name) => {
    await expect(validateOpenTarget("C:\\t\\" + name, file)).rejects.toThrow(
      /desktop\.launch.*desktop\.files/s,
    );
  });

  it.each([
    "C:\\t\\a.bat::$DATA",
    "C:\\t\\a.txt:hidden.exe",
    "C:\\t\\a.txt::$DATA",
    "C:\\t\\a.bat.",
    "C:\\t\\a.txt.",
    "C:\\t\\folder .\\a.txt",
    "C:\\t\\a.txt. ",
  ])("refuses the Windows name trick %s", async (target) => {
    await expect(validateOpenTarget(target, file)).rejects.toThrow();
  });

  it.each([
    "run",
    "x.terminal",
    "x.py",
    "x.jar",
    "x.fileloc",
    "x.inetloc",
    "x.prefPane",
    "x.command",
  ])("refuses %s on macOS", async (name) => {
    await expect(validateMacOpenTarget("/t/" + name, file)).rejects.toThrow(/desktop\.launch/);
  });

  it("refuses a macOS document with an execute bit and application bundles", async () => {
    await expect(
      validateMacOpenTarget("/t/notes.txt", async () => ({ ...(await file()), mode: 0o755 })),
    ).rejects.toThrow(/execut/i);
    for (const name of ["Calculator.app", "Calculator.app/", "Sound.prefPane", "Run.workflow"])
      await expect(validateMacOpenTarget("/t/" + name, directory)).rejects.toThrow();
  });

  it.each([
    "report.pdf",
    "Book.XLSX",
    "a.csv",
    "notes.md",
    "data.json",
    "main.ts",
    "photo.heic",
    "song.flac",
    "clip.mkv",
    "bundle.zip",
  ])("opens %s on both platforms", async (name) => {
    await expect(validateOpenTarget("C:\\t\\" + name, file)).resolves.toMatchObject({
      kind: "path",
    });
    await expect(validateMacOpenTarget("/t/" + name, file)).resolves.toMatchObject({
      kind: "path",
    });
  });

  it("opens real folders and documents on disk", async () => {
    const root = await mkdtemp(join(tmpdir(), "bypilot-open-"));
    try {
      await mkdir(join(root, "My.Project"));
      await writeFile(join(root, "a.txt"), "a");
      await chmod(join(root, "a.txt"), 0o644);
      await expect(validateOpenTarget(join(root, "My.Project"))).resolves.toMatchObject({
        kind: "path",
      });
      await expect(validateOpenTarget(join(root, "a.txt"))).resolves.toMatchObject({
        kind: "path",
      });
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
