import { afterEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listHostSkillCandidates, listHostSkillCandidatesAsync } from "./skills";

const hook = vi.hoisted(() => ({
  beforeRead: undefined as undefined | ((path: unknown) => void),
  /** Set to make every metadata read wait for a turn of a busy event loop. */
  turn: undefined as undefined | (() => Promise<void>),
}));
vi.mock("node:fs/promises", async (load) => {
  const actual = await load<typeof import("node:fs/promises")>();
  return {
    ...actual,
    lstat: async (path: string) => {
      await hook.turn?.();
      return actual.lstat(path);
    },
    readFile: async (path: unknown, ...args: unknown[]) => {
      hook.beforeRead?.(path);
      return (actual.readFile as unknown as (...args: unknown[]) => unknown)(path, ...args);
    },
  };
});
const roots: string[] = [];
afterEach(() => {
  hook.beforeRead = undefined;
  hook.turn = undefined;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "bycoda-async-skills-"));
  roots.push(root);
  const home = join(root, "home"),
    cwd = join(root, "project");
  for (const base of [home, cwd]) {
    const folder = join(base, ".agents/skills/audit-example");
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "SKILL.md"),
      "---\nname: audit-example\ndescription: isolated fixture\n---\nFixture body",
    );
  }
  const registry = join(home, ".claude/plugins/installed_plugins.json");
  mkdirSync(join(home, ".claude/plugins"), { recursive: true });
  writeFileSync(registry, '{"plugins":{}}');
  return { home, cwd, registry };
}
it("preserves ordered active/shadowed copies while yielding to other Host work", async () => {
  const { home, cwd } = fixture();
  const pending = listHostSkillCandidatesAsync(cwd, home);
  let settled = false;
  void pending.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(await pending).toEqual(listHostSkillCandidates(cwd, home));
});
function changeInventory(cwd: string, name: string) {
  const folder = join(cwd, ".agents/skills", name);
  mkdirSync(folder);
  writeFileSync(join(folder, "SKILL.md"), "new skill");
  const future = new Date(
    Date.now() + 86_400_000 * (1 + readdirSync(join(cwd, ".agents/skills")).length),
  );
  utimesSync(join(cwd, ".agents/skills"), future, future);
}
it("retries discovery when the inventory changes once, so parallel child starts succeed", async () => {
  const { home, cwd, registry } = fixture();
  let changed = false;
  hook.beforeRead = (path) => {
    if (path !== registry || changed) return;
    changed = true;
    changeInventory(cwd, "new-example");
  };
  const found = await listHostSkillCandidatesAsync(cwd, home);
  expect(found.skills.map((skill) => skill.name)).toContain("new-example");
});
it("refuses metadata that keeps changing while asynchronous discovery is pending", async () => {
  const { home, cwd, registry } = fixture();
  let count = 0;
  hook.beforeRead = (path) => {
    if (path === registry) changeInventory(cwd, `new-example-${count++}`);
  };
  await expect(listHostSkillCandidatesAsync(cwd, home)).rejects.toThrow("changed during discovery");
  expect(count).toBe(3);
});
it("does not wait for the event loop once per skill, so a busy Host still starts an agent", async () => {
  const { home, cwd } = fixture();
  for (let index = 0; index < 150; index++) {
    const folder = join(home, ".agents/skills", `many-${String(index).padStart(3, "0")}`);
    mkdirSync(folder);
    writeFileSync(join(folder, "SKILL.md"), `---\nname: many-${index}\n---\n`);
  }
  let turns = 0;
  let turn: Promise<void> | undefined;
  hook.turn = () =>
    (turn ??= new Promise((resolve) =>
      setImmediate(() => {
        turns++;
        turn = undefined;
        resolve();
      }),
    ));
  const found = await listHostSkillCandidatesAsync(cwd, home);
  expect(found).toEqual(listHostSkillCandidates(cwd, home));
  expect(found.skills).toHaveLength(152);
  // One at a time this took more than 900 turns.
  expect(turns).toBeLessThan(120);
});

it("discovers synced-only generation 2 and renamed namespace plugins identically in sync and async scans", async () => {
  const root = mkdtempSync(join(tmpdir(), "bycoda-async-synced-"));
  roots.push(root);
  const home = join(root, "home");
  const cwd = join(root, "project");
  mkdirSync(join(cwd, ".git"), { recursive: true });
  // No installed_plugins.json at all — synced-only owner profile.
  const bucket = join(home, ".claude/plugins/synced/org_bucket");
  const gen2 = join(bucket, "design~g2");
  mkdirSync(join(gen2, ".claude-plugin"), { recursive: true });
  mkdirSync(join(gen2, "skills/layout"), { recursive: true });
  writeFileSync(join(gen2, ".claude-plugin/plugin.json"), JSON.stringify({ name: "studio-kit" }));
  writeFileSync(
    join(gen2, "skills/layout/SKILL.md"),
    "---\nname: layout\ndescription: Layout guide\n---\nBody",
  );
  const turnedOff = join(bucket, "muted");
  mkdirSync(join(turnedOff, "skills/quiet"), { recursive: true });
  writeFileSync(
    join(turnedOff, "skills/quiet/SKILL.md"),
    "---\nname: quiet\ndescription: Muted guide\n---\nBody",
  );
  writeFileSync(
    join(bucket, "manifest.json"),
    JSON.stringify({ plugins: [{ name: "design", generation: 2 }, { name: "muted" }] }),
  );
  // User disables both, but project-local re-enables studio-kit@synced.
  writeFileSync(
    join(home, ".claude/settings.json"),
    JSON.stringify({
      enabledPlugins: { "studio-kit@synced": false, "muted@synced": false },
    }),
  );
  mkdirSync(join(cwd, ".claude"), { recursive: true });
  writeFileSync(
    join(cwd, ".claude/settings.local.json"),
    JSON.stringify({ enabledPlugins: { "studio-kit@synced": true } }),
  );

  const syncResult = listHostSkillCandidates(cwd, home);
  const asyncResult = await listHostSkillCandidatesAsync(cwd, home);
  expect(asyncResult).toEqual(syncResult);
  expect(asyncResult.skills.map((skill) => skill.name)).toEqual(["studio-kit:layout"]);
  expect(asyncResult.skills[0]).toMatchObject({ scope: "user", source: "claude" });
});
