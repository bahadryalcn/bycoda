import { describe, expect, it, vi } from "vitest";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
vi.mock("../../src/shared/lib/processExecution.node", () => ({ execFileAsync: vi.fn() }));
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { GenericAcpService, windowsNpmCli } from "./generic-acp";
describe("host-owned ACP configuration", () => {
  it("finds npm on PATH when the packaged host ships only node.exe", async () => {
    const root = await mkdtemp(join(tmpdir(), "bycoda-npm-cli-"));
    try {
      const nodejs = join(root, "nodejs");
      const cli = join(nodejs, "node_modules", "npm", "bin", "npm-cli.js");
      await mkdir(join(cli, ".."), { recursive: true });
      await writeFile(cli, "");
      const packaged = join(root, "runtime", "node.exe");
      expect(windowsNpmCli({ PATH: [join(root, "empty"), nodejs].join(delimiter) }, packaged)).toBe(
        cli,
      );
      expect(windowsNpmCli({ PATH: join(root, "empty") }, packaged)).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("cancels during registry preparation before starting an installation", async () => {
    const service = new GenericAcpService("unused-cancelled-acp-directory");
    let finish!: (entries: Awaited<ReturnType<typeof service.registry>>) => void;
    const registry = vi.spyOn(service, "registry").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const installing = service.install("one", "1.0.0");
    await expect(service.install("one", "1.0.0")).rejects.toThrow("already running");
    service.cancelInstall("one");
    expect(registry.mock.calls[0]?.[1]?.aborted).toBe(true);
    finish([
      {
        id: "one",
        name: "One",
        version: "1.0.0",
        description: "",
        package: "test-agent@1.0.0",
        args: [],
        supported: true,
      },
    ]);
    await expect(installing).rejects.toThrow(/abort/i);
    expect(execFileAsync).not.toHaveBeenCalled();
    registry.mockResolvedValueOnce([]);
    await expect(service.install("one", "1.0.0")).rejects.toThrow("Pinned npm distribution");
  });
  it("preserves secret environment on edit, redacts lists and serializes concurrent saves", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bycoda-acp-test-"));
    try {
      const service = new GenericAcpService(directory);
      await service.save({
        id: "one",
        name: "One",
        command: "node",
        args: [],
        env: { API_KEY: "test-secret" },
      });
      await Promise.all([
        service.save({ id: "one", name: "Edited", command: "node", args: ["one.js"] }),
        service.save({ id: "two", name: "Two", command: "node", args: [] }),
      ]);
      const summaries = await service.list();
      expect(summaries).toHaveLength(2);
      expect(JSON.stringify(summaries)).not.toContain("test-secret");
      expect(summaries.find((config) => config.id === "one")?.envKeys).toEqual(["API_KEY"]);
      expect((await service.get("one")).env?.API_KEY).toBe("test-secret");
      await service.remove("one");
      await expect(service.get("one")).rejects.toThrow("not configured");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("preserves custom name, contextWindow, authMethodId and owner env on registry update", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bycoda-acp-update-"));
    try {
      const service = new GenericAcpService(directory);
      await service.save({
        id: "auggie",
        name: "Team agent",
        command: process.execPath,
        args: ["old-script.js"],
        env: { API_KEY: "owner-secret", AUTO_UPDATE: "0" },
        contextWindow: 200_000,
        authMethodId: "oauth-device",
      });
      vi.spyOn(service, "registry").mockResolvedValueOnce([
        {
          id: "auggie",
          name: "Auggie Registry Name",
          version: "2.0.0",
          description: "",
          package: "@acme/auggie@2.0.0",
          args: ["--stdio"],
          env: { AUTO_UPDATE: "false", REGISTRY_FLAG: "1" },
          supported: true,
        },
      ]);
      vi.mocked(execFileAsync).mockImplementationOnce((async (_cmd: unknown, args: unknown) => {
        const list = args as string[];
        const prefix = list[list.indexOf("--prefix") + 1];
        const pkgDir = join(prefix, "node_modules", "@acme", "auggie");
        await mkdir(pkgDir, { recursive: true });
        await Promise.all([
          writeFile(join(pkgDir, "package.json"), JSON.stringify({ bin: "bin.js" })),
          writeFile(join(pkgDir, "bin.js"), ""),
        ]);
        return { stdout: "", stderr: "" };
      }) as typeof execFileAsync);

      await service.install("auggie", "2.0.0");
      expect(execFileAsync).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Array),
        expect.objectContaining({ lane: "background", windowsHide: true }),
      );

      const updated = await service.get("auggie");
      expect(updated.name).toBe("Team agent");
      expect(updated.contextWindow).toBe(200_000);
      expect(updated.authMethodId).toBe("oauth-device");
      expect(updated.env).toEqual({
        REGISTRY_FLAG: "1",
        AUTO_UPDATE: "0",
        API_KEY: "owner-secret",
      });
      expect(updated.args[1]).toBe("--stdio");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
