import { afterAll, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { HostNotesAdmission } from "./host-notes-admission";

const folder = mkdtempSync(join(tmpdir(), "bycoda-host-admission-"));
afterAll(() => {
  const target = resolve(folder);
  if (
    dirname(target) !== resolve(tmpdir()) ||
    !basename(target).startsWith("bycoda-host-admission-")
  )
    throw new Error("Unexpected owned fixture directory");
  rmSync(target, { recursive: true, force: true });
});
it("keeps only absent startup manifests explicitly unjoined", () => {
  expect(new HostNotesAdmission({}, folder).status).toEqual({
    mode: "unjoined",
    reason: "host-notes-admission-unjoined",
    detail: "missing",
  });
});
it("holds an explicitly configured missing artifact instead of downgrading", () => {
  const admission = new HostNotesAdmission({ admissionArtifact: join(folder, "missing.node") });
  expect(admission.status.mode).toBe("fault");
  expect(() => admission.accept([], true)).toThrow("physical admission is unavailable");
});
it("holds an existing manifest's missing artifact and malformed target without creating a database", () => {
  const bundle = join(folder, "incomplete-bundle");
  mkdirSync(bundle);
  const sha = "a".repeat(64);
  const manifest = {
    schemaVersion: 2,
    mechanicalAbiVersion: 2,
    target: `${process.platform}-${process.arch}`,
    artifact: `admission-${sha}.node`,
    sha256: sha,
  };
  writeFileSync(join(bundle, "physical-store-admission.json"), JSON.stringify(manifest));
  expect(new HostNotesAdmission({}, bundle).status.mode).toBe("fault");
  writeFileSync(
    join(bundle, "physical-store-admission.json"),
    JSON.stringify({ ...manifest, target: "wrong-architecture" }),
  );
  expect(new HostNotesAdmission({}, bundle).status.mode).toBe("fault");
});
it("does not downgrade a configured dangling manifest link to absent startup", () => {
  const bundle = join(folder, "dangling-manifest");
  mkdirSync(bundle);
  symlinkSync(
    join(bundle, "missing-target"),
    join(bundle, "physical-store-admission.json"),
    process.platform === "win32" ? "junction" : "file",
  );
  expect(new HostNotesAdmission({}, bundle).status.mode).toBe("fault");
});
