import { ruleAccess, turnRuleOn } from "../rules/ruleActions";
import type { RuleRow } from "../rules/ruleRows";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SocialService, type SocialPrincipal } from "../../../../../host/social/social";
import { HostStore } from "../../../../../host/store";
import type { SocialAdapters } from "../../../../integrations/social/adapter";
import { platformRequirements } from "../../../../integrations/social/capabilities";
import type { CampaignVariant, SocialAccount, SocialJob } from "../../model/social";
import { nextProgramPost, type ProgramDetail } from "../../model/socialProgram";
import {
  DEFAULT_REPEAT,
  mediaOf,
  scheduledMs,
  type ContentDraft,
  type RepeatDraft,
} from "./contentDraft";
import { programConfigFromProgram } from "../../model/socialProgramForm";
import { draftFromProgram } from "./contentProgramDraft";
import {
  activateRepeatProgram,
  repeatRevisionChanged,
  saveRepeatProgram,
  startRepeatProgram,
  storeRepeatPost,
  type PublishClient,
} from "./contentPublish";
import { buildVariants, draftProblems } from "./contentRules";
import { repeatStart } from "./contentRepeat";

const owner: SocialPrincipal = { kind: "owner", actorId: "test-owner", provider: "owner" };
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** The real Host service with test adapters; `generate` stands for its text model. */
async function host(
  generate: (agent: unknown, prompt: string, signal: AbortSignal) => Promise<string>,
) {
  const directory = mkdtempSync(join(tmpdir(), "social-repeat-test-"));
  const store = new HostStore(join(directory, "host.db"));
  const project = await store.addProject(directory, "Test project");
  const clock = { at: Date.parse("2026-10-14T09:00:00Z") };
  const send = vi.fn(async (_account: SocialAccount, _job: SocialJob) => ({
    platformId: "external-test-id",
  }));
  const adapters = Object.fromEntries(
    ["facebook", "linkedin"].map((id) => [id, { send, poll: async () => ({ events: [] }) }]),
  ) as unknown as SocialAdapters;
  const tokens = new Map<string, never>();
  const service = new SocialService(
    store,
    {
      get: async (id) => tokens.get(id),
      set: async (id, value) => void tokens.set(id, value as never),
      delete: async (id) => void tokens.delete(id),
    },
    adapters,
    directory,
    undefined,
    () => clock.at,
    generate as never,
  );
  cleanups.push(async () => {
    await service.dispose();
    await service.programs.idle();
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const client = {
    request: (action: string, input: Record<string, unknown> = {}) =>
      service.call(owner, action, input),
  } as unknown as PublishClient;
  const account = async (platform: "facebook" | "linkedin") => {
    const created = await client.request<SocialAccount>("accounts.create", {
      platform,
      name: `${platform} account`,
      accountType: platform === "facebook" ? "page" : "member",
      projectIds: [project.id],
    });
    const scopes = Object.values(platformRequirements(platform, created.accountType)).flatMap(
      (requirement) => requirement.scopes,
    );
    await service.connectAccount(
      created.id,
      {
        // A Page is known by its number; a Reel needs one.
        platformId: platform === "facebook" ? "61595536696896" : `${platform}-test`,
        name: created.name,
        scopes: [...new Set(scopes)],
        accessApproved: true,
      },
      { accessToken: "fixture-token", expiresAt: clock.at + 365 * 86_400_000 },
    );
    await client.request("accounts.grants", {
      accountId: created.id,
      projectId: project.id,
      permissions: ["read", "draft", "publish"],
    });
    return created.id;
  };
  const accountIds = [await account("facebook"), await account("linkedin")];
  await client.request("execution.enable", { confirm: "ENABLE_EXTERNAL_SENDS" });
  await client.request("policy.save", {
    policies: {
      global: { agent: { provider: "codex", model: "selected-test-model" } },
      platforms: {},
    },
  });
  const save = (program?: { id: string; revision: number }, repeat: Partial<RepeatDraft> = {}) =>
    saveRepeatProgram(client, {
      projectId: project.id,
      name: "Weekly tip",
      text: "The owner's exact words",
      accountIds,
      factIds: [],
      media: [],
      repeat: {
        ...DEFAULT_REPEAT,
        every: "custom",
        minMinutes: 2,
        maxMinutes: 2,
        totalPosts: 2,
        ...repeat,
      },
      startsAt: clock.at,
      language: "en",
      program,
    });
  const variants: CampaignVariant[] = accountIds.map((accountId) => ({
    accountId,
    text: "The owner's exact words",
    media: [],
    scheduledAt: clock.at,
    factIds: [],
  }));
  return { service, client, clock, send, save, variants, projectId: project.id, accountIds };
}

const aiPost = JSON.stringify({ text: "Words AI made up", factIds: [] });
type Fixture = Awaited<ReturnType<typeof host>>;

/** Ticks the Host for a while; it prepares one target at a time. */
async function run({ service, clock }: Fixture, ticks: number, step = 0) {
  for (let tick = 0; tick < ticks; tick += 1) {
    clock.at += step;
    await service.tick();
    await service.programs.idle();
  }
}
const status = ({ client }: Fixture, id: string) =>
  client.request<ProgramDetail>("programs.status", { id });

const texts = ({ send }: Fixture) => send.mock.calls.map(([, job]) => job.payload.text);

/** Opens the saved post the way Edit does, with the clock of the Host. */
async function reopen(fixture: Fixture, id: string) {
  const accounts = await fixture.client.request<SocialAccount[]>("accounts.list");
  const draft = draftFromProgram(await status(fixture, id), accounts, fixture.clock.at)!;
  /** What the editor sends for the draft: the saved identity travels in `program`. */
  const save = async (edited: ContentDraft) => ({
    saved: await saveRepeatProgram(fixture.client, {
      projectId: edited.projectIds![0]!,
      name: edited.name,
      text: edited.text,
      accountIds: edited.accountIds,
      factIds: edited.factIds,
      media: mediaOf(edited.media),
      repeat: edited.repeat,
      startsAt: repeatStart(edited, fixture.clock.at),
      language: "en",
      program: edited.program,
    }),
    variants: buildVariants({ draft: edited, accounts, now: fixture.clock.at }),
  });
  return { draft, save };
}

describe("startRepeatProgram on the real Host", () => {
  it("starts no draft for the next account once the owner stopped the post", async () => {
    const generate = vi.fn(async () => aiPost);
    const f = await host(generate);
    const saved = await f.save();
    const programs = f.service.programs as unknown as {
      kick: (...args: unknown[]) => Promise<void>;
    };
    const kick = programs.kick.bind(programs);
    // The first account's draft is ready; going on to the next account waits until after the stop.
    let reached!: () => void;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => (reached = resolve));
    const stopped = new Promise<void>((resolve) => (release = resolve));
    let kicks = 0;
    programs.kick = async (...args) => {
      kicks += 1;
      if (kicks === 2) {
        reached();
        await stopped;
      }
      return kick(...args);
    };
    await f.client.request("programs.generate", { id: saved.id });
    await waiting;
    await f.client.request("programs.pause", { id: saved.id });
    release();
    await vi.waitFor(async () => {
      await f.service.programs.idle();
      expect(kicks).toBe(2);
    });
    await f.service.tick();
    await f.service.programs.idle();
    expect(generate).toHaveBeenCalledOnce();

    // Asking for the draft again goes on with the account that is left.
    await f.client.request("programs.generate", { id: saved.id });
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(2));
  });
  it("reviews only missing grants on a read-only project and sends the approved first post", async () => {
    const f = await host(async () => aiPost);
    const accountId = f.accountIds[0]!;
    const target = { projectId: f.projectId, accountId };
    await f.client.request("accounts.grants", { ...target, permissions: ["read"] });
    const saved = await f.save();
    const confirmAccess = vi.fn(async () => {
      expect((await f.service.account(accountId)).grants[f.projectId]).toEqual(["read"]);
      return true;
    });
    await startRepeatProgram(f.client, saved, f.variants, { confirmAccess });
    expect(confirmAccess).toHaveBeenCalledWith([{ ...target, add: ["draft", "publish"] }]);
    expect((await status(f, saved.id)).program.enabled).toBe(true);
    await run(f, 5);
    expect(texts(f)).toEqual(["The owner's exact words", "The owner's exact words"]);
    await f.client.request("programs.pause", { id: saved.id });
    expect((await f.service.account(accountId)).grants[f.projectId]).toEqual(
      expect.arrayContaining(["draft", "publish"]),
    );
  });
  it("refuses a separately edited and reapproved sample before granting activation access", async () => {
    const f = await host(async () => aiPost);
    const accountId = f.accountIds[0]!;
    await f.client.request("accounts.grants", {
      projectId: f.projectId,
      accountId,
      permissions: ["read"],
    });
    const saved = await f.save();
    const detail = await storeRepeatPost(f.client, saved, f.variants);
    const first = detail.occurrences[0]!;
    const approve = (id: string, revision: number) =>
      f.client.request("programs.approve", {
        id: saved.id,
        occurrenceId: first.id,
        expectedRevision: revision,
        accountId: id,
        steps: detail.program.approval.steps,
        confirm: true,
      });
    for (const target of first.targets) await approve(target.accountId, first.revision);
    const row = {
      id: saved.id,
      kind: "repeat",
      rule: saved,
      projectId: f.projectId,
      accountIds: f.accountIds,
    } as RuleRow;
    const review = await ruleAccess(f.client.request, row, []);
    expect(review.activation.input).toMatchObject({
      expectedOccurrenceId: first.id,
      expectedOccurrenceRevision: first.revision,
    });
    const changed = await f.client.request<ProgramDetail>("programs.edit", {
      id: saved.id,
      occurrenceId: first.id,
      accountId,
      expectedRevision: first.revision,
      variant: { ...f.variants[0], text: "Changed after consent opened" },
    });
    await approve(accountId, changed.occurrences[0]!.revision);
    await expect(turnRuleOn(f.client.request, row, review)).rejects.toThrow("first sample changed");
    expect((await f.service.account(accountId)).grants[f.projectId]).toEqual(["read"]);
    await run(f, 5);
    expect(texts(f)).toEqual([]);
    await turnRuleOn(f.client.request, row, await ruleAccess(f.client.request, row, []));
    await run(f, 5);
    expect(texts(f)).toContain("Changed after consent opened");
  });
  it("binds the assistant's activation to the first occurrence before asking", async () => {
    const f = await host(async () => aiPost);
    const accountId = f.accountIds[0]!;
    await f.client.request("accounts.grants", {
      projectId: f.projectId,
      accountId,
      permissions: ["read"],
    });
    const saved = await f.save();
    const detail = await storeRepeatPost(f.client, saved, f.variants);
    const first = detail.occurrences[0]!;
    for (const t of first.targets)
      await f.client.request("programs.approve", {
        id: saved.id,
        occurrenceId: first.id,
        expectedRevision: first.revision,
        accountId: t.accountId,
        steps: detail.program.approval.steps,
        confirm: true,
      });
    f.service.setAssistantThreadResolver(async (id) => ({ id }));
    const ask = vi.fn<NonNullable<typeof f.service.ownerChatApproval>>(async () => true);
    f.service.ownerChatApproval = ask;
    const action = "programs.activate";
    const call = (input: object, key: string) =>
      f.service.callRoomOwnerTool(
        "room",
        "owner.run",
        { operations: [{ action, input }] },
        key,
        async () => true,
      );
    await expect(call({ id: saved.id }, "missing")).rejects.toThrow("publish");
    expect(ask).not.toHaveBeenCalled();
    const access = await f.client.request("rules.access", {
      action,
      input: { id: saved.id, expectedRevision: saved.revision },
    });
    expect(await call({ id: saved.id, access }, "approved")).toMatchObject({ completed: true });
    expect(ask.mock.calls[0]![1].fields.operations).toMatchObject([
      {
        input: {
          expectedOccurrenceId: first.id,
          expectedOccurrenceRevision: first.revision,
          access,
        },
      },
    ]);
    expect((await status(f, saved.id)).program.enabled).toBe(true);
  });
  it("limits paused preparation to the owner and accounts linked to the project", async () => {
    const f = await host(async () => aiPost);
    const target = { projectId: f.projectId, accountId: f.accountIds[0]! };
    await f.client.request("accounts.grants", { ...target, permissions: ["read"] });
    const saved = await f.save();
    const session: SocialPrincipal = {
      kind: "session",
      actorId: "test",
      sessionId: "test",
      provider: "codex",
      projectId: f.projectId,
    };
    await expect(
      f.service.programs.call(session, "programs.generate", { id: saved.id }),
    ).rejects.toThrow("Project account access is missing.");
    await f.client.request("accounts.grants", { ...target, permissions: [] });
    await expect(f.save()).rejects.toThrow("Project account access is missing.");
    expect(f.send).not.toHaveBeenCalled();
  });
  it("skips confirmation for a project with access", async () => {
    const f = await host(async () => aiPost);
    const saved = await f.save();
    const confirmAccess = vi.fn(async () => false);
    await startRepeatProgram(f.client, saved, f.variants, { confirmAccess });
    expect(confirmAccess).not.toHaveBeenCalled();
    expect((await status(f, saved.id)).program.enabled).toBe(true);
  });
  it("refuses the old review if the saved post now targets another account", async () => {
    const f = await host(async () => aiPost);
    const selected = f.accountIds[0]!;
    await f.client.request("accounts.grants", {
      projectId: f.projectId,
      accountId: selected,
      permissions: ["read"],
    });
    const saved = await f.save();
    const { program } = await status(f, saved.id);
    const update = async () => {
      await f.client.request("programs.configure", {
        id: saved.id,
        expectedRevision: saved.revision,
        config: {
          ...programConfigFromProgram(program),
          accountIds: [f.accountIds[1]!],
        },
      });
      return true;
    };
    const activation = activateRepeatProgram(f.client, saved, update);
    await expect(activation).rejects.toThrow("exact repeating post revision");
    await expect(activation.catch(repeatRevisionChanged)).resolves.toBe(true);
    const latest = (await status(f, saved.id)).program;
    expect(latest.enabled).toBe(false);
    expect(latest.accountIds).toEqual([f.accountIds[1]]);
    expect((await f.service.account(selected)).grants[f.projectId]).toEqual(["read"]);
  });
  it("keeps the owner's exact post paused and grants nothing if another account changes during review", async () => {
    const f = await host(async () => aiPost);
    const restrict = (accountId: string) =>
      f.client.request("accounts.grants", {
        projectId: f.projectId,
        accountId,
        permissions: ["read"],
      });
    await restrict(f.accountIds[0]!);
    const saved = await f.save();
    await expect(
      startRepeatProgram(f.client, saved, f.variants, {
        confirmAccess: async () => {
          await restrict(f.accountIds[1]!);
          return true;
        },
      }),
    ).rejects.toThrow("RULE_ACCESS_CHANGED");
    const detail = await status(f, saved.id);
    expect(detail.program.enabled).toBe(false);
    expect(detail.occurrences[0]?.targets.map((t) => t.variant?.text)).toEqual(
      f.variants.map((v) => v.text),
    );
    for (const id of f.accountIds)
      expect((await f.service.account(id)).grants[f.projectId]).toEqual(["read"]);
    expect(f.send).not.toHaveBeenCalled();
  });
  it.each([
    {
      name: "a model that is still writing",
      generate: (_agent: unknown, _prompt: string, signal: AbortSignal) =>
        new Promise<string>((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(new Error("stopped"))),
        ),
    },
    { name: "a model that answers at once", generate: async () => aiPost },
  ])("turns the post on with the owner's text and never the draft of $name", async (model) => {
    const f = await host(model.generate);
    const saved = await f.save();
    await startRepeatProgram(f.client, saved, f.variants);
    const detail = await f.client.request<ProgramDetail>("programs.status", { id: saved.id });
    expect(detail.program.enabled).toBe(true);
    expect(detail.occurrences[0]!.targets.map((target) => target.variant?.text)).toEqual([
      "The owner's exact words",
      "The owner's exact words",
    ]);

    await f.service.tick();
    await f.service.programs.idle();
    for (let step = 0; step < 4; step += 1) {
      f.clock.at += 120_000;
      await f.service.tick();
      await f.service.programs.idle();
    }
    expect(f.send).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(f.send.mock.calls)).not.toContain("Words AI made up");
  });

  it("revises the same post when the first try saved it but could not turn it on", async () => {
    const f = await host(async () => aiPost);
    const saved = await f.save();
    await startRepeatProgram(f.client, saved, f.variants.slice(1)).then(
      () => expect.unreachable(),
      () => undefined,
    );
    const again = await f.save({ id: saved.id, revision: saved.revision });
    expect(again).toMatchObject({ id: saved.id, revision: saved.revision + 1 });
    await startRepeatProgram(f.client, again, f.variants);
    const programs = await f.client.request<{ enabled: boolean }[]>("programs.list");
    expect(programs.map((program) => program.enabled)).toEqual([true]);
  });
});

describe("a repeating post whose first post is Now", () => {
  it.each(["day", "week", "month"] as const)(
    "is sent at once when it repeats every %s",
    async (every) => {
      const f = await host(async () => aiPost);
      f.clock.at += 45_000; // The Host plans whole minutes, and this one has already begun.
      const start = f.clock.at;
      const { id } = await f.save();
      const { draft, save } = await reopen(f, id);
      const now = await save({
        ...draft,
        when: "now",
        scheduledAt: "",
        repeat: { ...DEFAULT_REPEAT, every, totalPosts: 3 },
      });
      f.clock.at += 20_000;
      await startRepeatProgram(f.client, now.saved, now.variants);
      while (!f.send.mock.calls.length && f.clock.at < start + 5 * 60_000) await run(f, 1, 15_000);
      expect(f.send).toHaveBeenCalled();
    },
  );
});

describe("a repeating post saved turned off", () => {
  it("reopens as the same Facebook Reel, unapproved and with nothing sent", async () => {
    const f = await host(async () => aiPost);
    await f.client.request("execution.stop");
    const { id } = await f.save();
    const { draft, save } = await reopen(f, id);
    const page = draft.accountIds[0]!;
    const probe = { durationSeconds: 12, width: 1080, height: 1920 };
    const reel: ContentDraft = {
      ...draft,
      accountIds: [page],
      media: [
        {
          localId: "clip",
          name: "clip.mp4",
          media: { kind: "video", uploadId: "00000000-0000-4000-8000-000000000001" },
          probe,
        },
      ],
      platform: { [page]: { facebook: { target: "reel", frameRate: 29.97 } } },
    };
    const { saved, variants } = await save(reel);
    expect(variants[0]!.facebook).toEqual({ target: "reel", frameRate: 29.97, ...probe });
    await storeRepeatPost(f.client, saved, variants);

    const again = await reopen(f, id);
    expect(again.draft.platform[page]!.facebook).toEqual({ target: "reel", frameRate: 29.97 });
    // Saving what was reopened stores the same post once more.
    const resaved = await again.save(again.draft);
    expect(resaved.variants).toEqual([
      { ...variants[0], scheduledAt: resaved.variants[0]!.scheduledAt },
    ]);

    const { program, occurrences } = await status(f, id);
    expect(program.enabled).toBe(false);
    expect(occurrences.flatMap(({ targets }) => targets.map((t) => t.approvals))).toEqual([{}]);
    await f.client.request("execution.enable", { confirm: "ENABLE_EXTERNAL_SENDS" });
    await run(f, 4, 3_600_000);
    expect(f.send).not.toHaveBeenCalled();
  });
});

describe("a repeating post that is on and gets edited", () => {
  const hour = 3_600_000;
  /** On, with its first post sent and the next ones already planned by the Host. */
  async function sentOnce() {
    const f = await host(async () => aiPost);
    const saved = await f.save(undefined, { minMinutes: 120, maxMinutes: 120, totalPosts: 6 });
    await startRepeatProgram(f.client, saved, f.variants);
    await run(f, 8);
    expect(texts(f)).toEqual(["The owner's exact words", "The owner's exact words"]);
    return { f, saved, sentAt: f.clock.at };
  }

  it("stays the one saved post, is off after saving, and sends nothing until it is turned on", async () => {
    const { f, saved } = await sentOnce();
    const { draft, save } = await reopen(f, saved.id);
    expect(draft.program).toEqual({ id: saved.id, revision: saved.revision, sent: 1 });
    const again = await save({ ...draft, text: "The new words" });
    expect(again.saved.id).toBe(saved.id);
    const programs = await f.client.request<{ id: string; enabled: boolean }[]>("programs.list");
    expect(programs.map(({ id, enabled }) => ({ id, enabled }))).toEqual([
      { id: saved.id, enabled: false },
    ]);
    await run(f, 8, hour);
    expect(f.send).toHaveBeenCalledTimes(2);

    // Turning it on needs the new text approved: the approval of the old one does not count.
    await expect(
      f.client.request("programs.activate", {
        id: saved.id,
        expectedRevision: again.saved.revision,
        confirm: true,
      }),
    ).rejects.toThrow("sample");
  });

  it("names the next post the Host will send, and none after the last", async () => {
    const { f, saved, sentAt } = await sentOnce();
    const next = async () => nextProgramPost(await status(f, saved.id), f.clock.at);
    expect(await next()).toBe(sentAt + 2 * hour);
    await run(f, 60, hour / 2);
    expect(f.send).toHaveBeenCalledTimes(12);
    expect(await next()).toBeUndefined();
  });

  it("says that every post was sent before the Host refuses, and goes on with a higher number", async () => {
    const { f, saved } = await sentOnce();
    await run(f, 60, hour / 2);
    expect(f.send).toHaveBeenCalledTimes(12);
    const { draft, save } = await reopen(f, saved.id);
    const accounts = await f.client.request<SocialAccount[]>("accounts.list");
    const reasons = (edited: ContentDraft) =>
      draftProblems({ draft: edited, accounts, now: f.clock.at }).map(({ text, field }) => ({
        text,
        field,
      }));
    const done = {
      text: "All 6 posts were sent. Raise the number of posts to continue.",
      field: "posts",
    };
    expect(reasons(draft)).toContainEqual(done);
    const refused = await save(draft);
    await expect(storeRepeatPost(f.client, refused.saved, refused.variants)).rejects.toThrow(
      "post count is exhausted",
    );

    const { draft: again, save: saveAgain } = await reopen(f, saved.id);
    const more = { ...again, repeat: { ...again.repeat, totalPosts: 7 } };
    expect(reasons(more)).not.toContainEqual(done);
    const next = await saveAgain(more);
    await startRepeatProgram(f.client, next.saved, next.variants);
    await run(f, 26, hour); // A new day opens the hours in which it may post.
    expect(f.send).toHaveBeenCalledTimes(14);
  });

  it("goes on with the new text only, at the next planned time", async () => {
    const { f, saved, sentAt } = await sentOnce();
    const { draft, save } = await reopen(f, saved.id);
    expect(scheduledMs(draft)).toBe(sentAt + 2 * hour);
    const again = await save({ ...draft, text: "The new words" });
    await startRepeatProgram(f.client, again.saved, again.variants);
    await run(f, 16, hour);
    const sent = texts(f);
    expect(sent.slice(0, 2)).toEqual(["The owner's exact words", "The owner's exact words"]);
    expect(sent.length).toBeGreaterThan(4);
    expect(new Set(sent.slice(2))).toEqual(new Set(["The new words"]));
  });
});
