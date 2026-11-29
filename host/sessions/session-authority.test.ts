import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "../store";
import { SocialService } from "../social/social";
import type { SocialAdapters } from "../../src/integrations/social/adapter";
import { RuntimeLogAccess } from "../execution/runtime-log-tools";
import { createSessionAuthorityResolver } from "./session-authority";
import { HostDomainRefusalError } from "../domains/context";
import type { HostSession } from "../../src/features/connections/model/protocol";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const gate = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-session-authority-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  cleanup.push(() => store.close());
  await store.ready;
  const project = await store.addProject(directory, "Fixture");
  const clock = 1_000;
  const native: HostSession = {
    projectId: project.id,
    revision: 1,
    status: "idle",
    updatedAt: 1,
    session: {
      id: "native",
      cwd: directory,
      title: "Fixture",
      harness: "codex",
      model: "test",
      modelSettings: {},
      runtimeMode: "auto",
      blocks: [],
    },
  };
  await store.save(native, {});
  const resolver = createSessionAuthorityResolver(store);
  const identity = {
    store,
    prepareSessionIdentity: resolver.prepare,
    sessionAuthority: resolver.current,
  };
  const access = new RuntimeLogAccess(identity, () => clock);
  return {
    store,
    project,
    directory,
    native,
    resolver,
    identity,
    access,
  };
}

async function socialFixture() {
  const s = await fixture();
  const social = new SocialService(
    s.store,
    {
      get: async () => undefined,
      set: async () => {},
      delete: async () => {},
    },
    {} as SocialAdapters,
    s.directory,
  );
  await social.ready;
  social.setSessionAuthorityResolver(s.resolver);
  cleanup.push(() => social.dispose());
  return { ...s, social };
}

it("keeps Social grant publication commit-bound and refuses scope-changing renewal", async () => {
  const s = await socialFixture();
  const initial = await s.social.issueSessionGrant("native");
  const renewed = await s.social.issueSessionGrant("native", undefined, initial.scope);
  expect(renewed.scope).toEqual(initial.scope);
  for (const expected of [
    { ...initial.scope, provider: "claude" },
    { ...initial.scope, environmentId: "other" },
    {},
  ])
    await expect(s.social.issueSessionGrant("native", undefined, expected)).rejects.toThrow(
      "scope changed",
    );
  let token = "";
  await s.resolver.prepare("native");
  await expect(
    s.store.transaction(async () => {
      const issued = await s.social.issueSessionGrant("native");
      token = issued.token;
      expect(await s.social.principalForToken(token)).toBeUndefined();
      throw new Error("rollback social fixture");
    }),
  ).rejects.toThrow("rollback social fixture");
  expect(await s.social.principalForToken(token)).toBeUndefined();
  expect(await s.social.principalForToken(initial.token)).toBeTruthy();
});

it("refuses a grant for a session nobody stores as not sent, with the message clients match", async () => {
  const s = await socialFixture();
  for (const issue of [
    () => s.access.issueSessionGrant("missing"),
    () => s.social.issueSessionGrant("missing"),
  ]) {
    const error = await issue().catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(HostDomainRefusalError);
    expect(error).toMatchObject({
      message: "Session not found on this machine",
      code: "COMMAND_INVALID",
      category: "validation",
      retryable: false,
      delivery: "not-sent",
    });
  }
  expect(await s.access.hasSession("missing")).toBe(false);
});

it("never admits a missing grant, even while an unrelated SQL owner is held", async () => {
  const s = await fixture();
  const entered = gate(),
    release = gate();
  const held = s.store.db.scope(async () => {
    entered.resolve();
    await release.promise;
  });
  await entered.promise;
  try {
    const admissions = s.store.db.admissionVersion;
    expect(await s.access.principalForToken("unknown")).toBeUndefined();
    expect(s.store.db.admissionVersion).toBe(admissions);
  } finally {
    release.resolve();
    await held;
  }
});

it("never publishes an issuing transaction's grant before commit or after rollback", async () => {
  const s = await fixture();
  await s.resolver.prepare("native");
  let rolledBack = "";
  await expect(
    s.store.transaction(async () => {
      const grant = await s.access.issueSessionGrant("native");
      rolledBack = grant.token;
      expect(await s.access.principalForToken(grant.token)).toBeUndefined();
      throw new Error("rollback fixture");
    }),
  ).rejects.toThrow("rollback fixture");
  expect(await s.access.principalForToken(rolledBack)).toBeUndefined();
  let committed = "";
  await s.store.transaction(async () => {
    const grant = await s.access.issueSessionGrant("native");
    committed = grant.token;
    expect(await s.access.principalForToken(grant.token)).toBeUndefined();
  });
  expect(await s.access.principalForToken(committed)).toBeTruthy();
});

it("binds renewed grants to the exact session/project/provider/environment scope", async () => {
  const s = await fixture();
  const grant = await s.access.issueSessionGrant("native");
  expect((await s.access.issueSessionGrant("native", undefined, grant.scope)).scope).toEqual(
    grant.scope,
  );
  for (const expected of [
    { ...grant.scope, sessionId: "other" },
    { ...grant.scope, projectId: "other" },
    { ...grant.scope, provider: "claude" },
    { ...grant.scope, environmentId: "other" },
    { ...grant.scope, extra: true },
    null,
  ])
    await expect(s.access.issueSessionGrant("native", undefined, expected)).rejects.toThrow(
      "scope changed",
    );
  await s.store.save(
    { ...s.native, revision: 2, session: { ...s.native.session, harness: "claude" } },
    {},
  );
  await expect(s.access.issueSessionGrant("native", undefined, grant.scope)).rejects.toThrow(
    "scope changed",
  );
  expect(await s.access.principalForToken(grant.token)).toBeUndefined();
});

it("reads cold Host authority from indexed metadata without loading transcript blocks", async () => {
  const s = await fixture();
  const value: HostSession = {
    projectId: s.project.id,
    revision: 1,
    status: "idle",
    updatedAt: 1,
    session: {
      id: "host",
      cwd: s.directory,
      title: "Fixture",
      harness: "codex",
      model: "test",
      modelSettings: {},
      runtimeMode: "auto",
      blocks: [],
    },
  };
  await s.store.save(value, {});
  const session = vi.spyOn(s.store, "session");
  const grant = await s.access.issueSessionGrant("host");
  expect(await s.access.principalForToken(grant.token)).toMatchObject({ projectId: s.project.id });
  expect(session).not.toHaveBeenCalled();
  await s.store.save(
    { ...value, revision: 2, session: { ...value.session, harness: "claude" } },
    {},
  );
  expect(await s.access.principalForToken(grant.token)).toBeUndefined();
});
