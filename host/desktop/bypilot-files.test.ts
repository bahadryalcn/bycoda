import { createHash } from "node:crypto";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { read, utils } from "xlsx";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConversationDesktopControlTools } from "../conversation/conversation-desktop-control-tools";
import { validateConversationTool } from "../conversation/conversation-tools";
import { HostStore } from "../store";
import { HostDesktopControl } from "./desktop-control-host";
import { DesktopNotDelivered } from "./desktop-not-delivered";
import { manageByPilotFile } from "./bypilot-files";

let dir: string;
const check = async () => {};
const file = (name: string) => join(dir, name);
const base = { op: "files.manage" as const, requestId: "document" };
beforeEach(async () => {
  dir = await mkdtemp(join(await realpath(tmpdir()), "bypilot-files-"));
});
afterEach(async () => {
  await rm(dir, { force: true, recursive: true, maxRetries: 5 });
});

it.runIf(process.platform === "win32")(
  "accepts forward slashes without accepting traversal",
  async () => {
    const path = file("rapor.txt").replaceAll("\\", "/");
    const command = { ...base, action: "create" as const, text: "Rapor", path };
    await expect(
      manageByPilotFile({ ...command, path: path + "/../other.txt" }, check),
    ).rejects.toThrow("absolute local");
    await manageByPilotFile(command, check);
    expect(await readFile(file("rapor.txt"), "utf8")).toBe("Rapor");
  },
);

it.each(["rename", "move"] as const)(
  "%s keeps the same file, so its times and streams stay",
  async (action) => {
    const source = file("invoice.txt");
    const destination =
      action === "rename" ? file("invoice-2.txt") : join(dir, "kept", "invoice.txt");
    if (action === "move") await mkdir(join(dir, "kept"));
    await writeFile(source, "1");
    const old = new Date("2020-01-02T00:00:00Z");
    await utimes(source, old, old);
    if (process.platform === "win32") await writeFile(source + ":origin", "mail");
    await utimes(source, old, old);
    const before = await stat(source);
    await manageByPilotFile({ ...base, action, path: source, destination }, check);
    const after = await stat(destination);
    expect(after.mtime.toISOString()).toBe(old.toISOString());
    expect(after.ino).toBe(before.ino);
    if (process.platform === "win32")
      expect(await readFile(destination + ":origin", "utf8")).toBe("mail");
    await expect(access(source)).rejects.toThrow();
  },
);

it("never overwrites on rename and keeps the source when stopped after linking", async () => {
  const source = file("a.txt");
  const destination = file("b.txt");
  await writeFile(source, "source");
  await writeFile(destination, "other");
  const command = { ...base, action: "rename" as const, path: source, destination };
  await expect(manageByPilotFile(command, check)).rejects.toThrow("EEXIST");
  expect(await readFile(destination, "utf8")).toBe("other");
  await rm(destination);
  let calls = 0;
  await expect(
    manageByPilotFile(command, async () => {
      if (++calls === 3) throw new Error("stopped");
    }),
  ).rejects.toThrow("stopped");
  expect(await readFile(source, "utf8")).toBe("source");
  await expect(access(destination)).rejects.toThrow();

  // If either link disappears before rollback while stopping, keep the original error,
  // preserve surviving contents, and report uncertain delivery (not DesktopNotDelivered).
  for (const removeTarget of ["source", "destination"] as const) {
    const src = file(`src-${removeTarget}.txt`);
    const dst = file(`dst-${removeTarget}.txt`);
    await writeFile(src, `data-${removeTarget}`);
    let count = 0;
    let caught: unknown;
    try {
      await manageByPilotFile(
        { ...base, action: "rename", path: src, destination: dst },
        async () => {
          if (++count === 3) {
            await rm(removeTarget === "source" ? src : dst);
            throw new Error("stopped");
          }
        },
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(DesktopNotDelivered);
    expect((caught as Error).message).toBe("stopped");
    const survivor = removeTarget === "source" ? dst : src;
    expect(await readFile(survivor, "utf8")).toBe(`data-${removeTarget}`);
  }
});

it("checks destination first and source last before rollback unlink, keeping destination if source disappears between checks", async () => {
  const src = file("race-src.txt");
  const dst = file("race-dst.txt");
  await writeFile(src, "precious-data");
  const checkedPaths: string[] = [];
  let calls = 0;
  let caught: unknown;
  try {
    await manageByPilotFile(
      { ...base, action: "rename", path: src, destination: dst },
      async () => {
        if (++calls === 3) throw new Error("stopped");
      },
      {
        rollbackLstat: async (target) => {
          const targetPath = String(target);
          checkedPaths.push(targetPath);
          const info = await lstat(target);
          if (targetPath === dst) {
            // Source disappears after destination is verified and before source is checked.
            await rm(src);
          }
          return info;
        },
      },
    );
  } catch (error) {
    caught = error;
  }
  expect(checkedPaths).toEqual([dst, src]);
  expect(caught).toBeInstanceOf(Error);
  expect(caught).not.toBeInstanceOf(DesktopNotDelivered);
  expect((caught as Error).message).toBe("stopped");
  expect(await readFile(dst, "utf8")).toBe("precious-data");
});

it("reads a long text document to its end in pages", async () => {
  const path = file("journal.log");
  // Above the size an MCP media row is decoded at, and far above one page.
  const text = Array.from({ length: 150_000 }, (_, i) => `line ${i} ğ😀`).join("\n");
  await writeFile(path, text);
  const read = async (more: object) =>
    JSON.parse(
      (await manageByPilotFile({ ...base, action: "read", path, ...more }, check)).dataJson,
    );
  const first = await read({});
  expect(first).toMatchObject({ offset: 0, totalChars: text.length, nextOffset: 12_000 });
  let joined = first.text;
  for (let offset = first.nextOffset; offset !== null;) {
    const page = await read({ offset, maxChars: 100_000 });
    joined += page.text;
    offset = page.nextOffset;
  }
  expect(joined).toBe(text);
  expect(await read({ offset: text.length + 1 })).toMatchObject({ text: "", nextOffset: null });
  // Paging belongs to reading only.
  await expect(
    manageByPilotFile({ ...base, action: "create", path, text: "x", offset: 1 }, check),
  ).rejects.toThrow("do not match");
});

it.runIf(process.platform === "win32")(
  "normalizes only the Windows drive letter for reads and renames while rejecting redirected parents",
  async () => {
    const note = file("drive-case.txt");
    await writeFile(note, "hello drive");
    const lowerNote = note[0].toLowerCase() + note.slice(1);
    const upperDest = file("drive-case-renamed.txt");
    const normalizedUpperDest = upperDest[0].toUpperCase() + upperDest.slice(1);

    const readRes = await manageByPilotFile({ ...base, action: "read", path: lowerNote }, check);
    expect(JSON.parse(readRes.dataJson)).toMatchObject({ text: "hello drive" });

    await manageByPilotFile(
      { ...base, action: "rename", path: lowerNote, destination: normalizedUpperDest },
      check,
    );
    expect(await readFile(normalizedUpperDest, "utf8")).toBe("hello drive");

    const realTarget = file("real-folder");
    const junction = file("linked-folder");
    await mkdir(realTarget);
    await writeFile(join(realTarget, "inside.txt"), "secret");
    await symlink(realTarget, junction, "junction");
    await expect(
      manageByPilotFile({ ...base, action: "read", path: join(junction, "inside.txt") }, check),
    ).rejects.toThrow("redirected");
  },
);

it("checks three invoice amounts in the saved workbook and keeps formula-like strings as text", async () => {
  const path = file("Rapor.xlsx");
  const rows = [
    ["Fatura", "Tutar"],
    ["=not-a-formula", 0.1],
    ["İki", 0.2],
    ["Üç", 150.05],
  ];
  validateConversationTool("desktop.files.manage", {
    requestId: "test",
    action: "spreadsheet",
    rows,
    path,
    sumColumn: 2,
  });
  const result = await manageByPilotFile(
    { ...base, action: "spreadsheet", path, rows, sumColumn: 2 },
    check,
  );
  expect(JSON.parse(result.dataJson)).toMatchObject({ total: 150.35 });
  const sheet = read(await readFile(path), { type: "buffer" }).Sheets.Report;
  expect(sheet.A2.f).toBeUndefined();
  expect(utils.sheet_to_json(sheet, { header: 1 })).toEqual([...rows, ["Total", 150.35]]);
  await expect(
    manageByPilotFile(
      {
        ...base,
        action: "spreadsheet",
        path: file("bad.xlsx"),
        rows: [["Amount"], [0.001]],
        sumColumn: 1,
      },
      check,
    ),
  ).rejects.toThrow("decimal");
});

it("copies, renames and moves without overwriting, archives Turkish names and verifies the extracted contents", async () => {
  const path = file("İş.txt"),
    destination = file("günlük.txt"),
    folder = file("Reports");
  await manageByPilotFile({ ...base, action: "mkdir", path: folder }, check);
  await manageByPilotFile({ ...base, action: "create", path, text: "Tutar 20" }, check);
  await manageByPilotFile({ ...base, action: "copy", path, destination }, check);
  await expect(
    manageByPilotFile({ ...base, action: "move", path, destination }, check),
  ).rejects.toThrow(/exist/i);
  expect(await readFile(path, "utf8")).toBe("Tutar 20");
  await manageByPilotFile(
    { ...base, action: "rename", path: destination, destination: file("new.txt") },
    check,
  );
  const moved = join(folder, "günlük.txt");
  await manageByPilotFile(
    { ...base, action: "move", path: file("new.txt"), destination: moved },
    check,
  );
  await expect(access(file("new.txt"))).rejects.toThrow();
  await manageByPilotFile(
    { ...base, action: "archive", path: file("dosya.zip"), paths: [path, moved] },
    check,
  );
  const archive = unzipSync(await readFile(file("dosya.zip")));
  expect(Object.keys(archive).sort()).toEqual(["günlük.txt", "İş.txt"]);
  expect(Buffer.from(archive["günlük.txt"]).toString()).toBe("Tutar 20");
});

it("does not publish when stopped, accept a script destination or silently drop duplicate archive entries", async () => {
  const path = file("a.txt");
  const cancelled = vi
    .fn(check)
    .mockResolvedValueOnce()
    .mockResolvedValueOnce()
    .mockRejectedValue(new Error("stopped"));
  await expect(
    manageByPilotFile({ ...base, action: "create", path, text: "draft" }, cancelled),
  ).rejects.toThrow("stopped");
  await expect(access(path)).rejects.toThrow();
  await writeFile(path, "draft");
  await expect(
    manageByPilotFile({ ...base, action: "move", path, destination: file("a.exe") }, check),
  ).rejects.toThrow("extension");
  await expect(
    manageByPilotFile(
      { ...base, action: "archive", path: file("out.zip"), paths: [path, path] },
      check,
    ),
  ).rejects.toThrow("unique");
  await expect(
    manageByPilotFile({ ...base, action: "read", path, text: "ignored" }, check),
  ).rejects.toThrow("arguments");
});

it("routes through native consent and Host receipts without storing or repeating file text", async () => {
  const store = new HostStore(file("db.sqlite"));
  const binary = file("fixture.exe");
  await writeFile(binary, "test");
  const presence = async () => ({ supported: true, locked: false, ownerPresent: true });
  const desktop = new HostDesktopControl(store, { platform: "win32", presence });
  try {
    await desktop.request(
      {
        op: "configure",
        expectedVersion: 0,
        configuration: {
          enabled: true,
          binaryPath: binary,
          binarySha256: createHash("sha256").update("test").digest("hex"),
          allowedApps: [],
          allowPhysicalInput: true,
          permissionMode: "ask",
        },
      },
      { kind: "owner", id: "test" },
    );
    let approve = false;
    let prompts = 0;
    const tools = new ConversationDesktopControlTools({
      environmentId: "test",
      desktop,
      presence,
      approveOperation: async ({ operation, operationHash }) => {
        prompts++;
        expect(operation).toMatchObject({ kind: "files.manage" });
        expect(operationHash).toBe(
          createHash("sha256").update(JSON.stringify(operation)).digest("hex"),
        );
        return { approved: approve, operationHash };
      },
    });
    const path = file("invoice.txt");
    const run = (args: Record<string, unknown>) =>
      tools.call(
        "desktop.files.manage",
        { path, ...args },
        {
          kind: "assistant-thread",
          threadId: "thread",
          provider: "assistant",
          projectId: "project",
        },
        dir,
        () => true,
      );
    const input = { requestId: "create", action: "create", text: "private invoice data" };
    await expect(run(input)).rejects.toThrow("not approved");
    await expect(access(path)).rejects.toThrow();
    approve = true;
    const created = await run(input);
    expect(created.operation).toMatchObject({
      ok: true,
      delivery: "delivered_verified",
      elapsedMs: expect.any(Number),
    });
    expect((await run(input)).operation).toEqual(created.operation);
    await expect(run({ ...input, text: "different" })).rejects.toThrow("original request");
    const request = { action: "read", requestId: "read" };
    expect(JSON.parse((await run(request)).dataJson!)).toMatchObject({
      text: input.text,
      untrusted: true,
    });
    expect((await run(request)).dataJson).toBeUndefined();
    expect(prompts).toBe(3); // decline, approved creation and first read
    const receipts = await store.db.prepare("SELECT value FROM desktop_control_receipts").all();
    expect(JSON.stringify(receipts)).not.toContain(input.text);
  } finally {
    await desktop.close();
    await store.close();
  }
});
