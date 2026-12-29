// @vitest-environment happy-dom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withQueryClient } from "../../../../../tests/browser/support/queryTest";
import {
  bodyText,
  buttonByText,
  clickButton,
  clickMenuItem,
  fieldByLabel,
  flush,
  isBlocked,
  menuItem,
  mountHost,
  openErrorDetails,
  pickOption,
  setFieldValue,
  type MountedHost,
} from "../audience/audienceTestKit";
import type { SocialRulesTarget, SocialScreenProps } from "../shell/screens";
import { rulesHost } from "./rulesHostStub";
import { RulesScreen } from "./RulesScreen";
import {
  account,
  collectRule,
  feed,
  list,
  policy,
  repeat,
  replyRule,
  series,
} from "./rulesTestKit";

vi.mock("../library/AiSettings", () => ({
  AiSettings: () => createElement("section", { "data-testid": "ai-settings" }),
}));
vi.mock("../content/ContentProgramReview", () => ({
  ContentProgramReview: ({ id, onEdit }: { id: string; onEdit?: (draft: unknown) => void }) =>
    createElement("button", { onClick: () => onEdit?.({ programId: id }) }, "Edit in Posts"),
}));
const pickers = vi.hoisted(() => ({
  last: undefined as undefined | ((harness: string, model: string) => void),
}));
vi.mock("../../../sessions/public/ModelPicker", () => ({
  ModelPicker: ({ onChange }: { onChange: (harness: string, model: string) => void }) => {
    pickers.last = onChange;
    return createElement("div", { "data-testid": "model-picker" });
  },
}));

const Screen = withQueryClient(RulesScreen);
const projects = [
  { id: "p1", name: "Shop" },
  { id: "p2", name: "Blog" },
] as SocialScreenProps["projects"];
const online = { hostOnline: true, unreachable: false, aiStopped: false, sendingOn: true };
let mounted: MountedHost;
const onNavigate = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  onNavigate.mockReset();
  pickers.last = undefined;
  mounted = mountHost();
});
afterEach(() => {
  mounted.unmount();
  vi.unstubAllGlobals();
});

type Host = ReturnType<typeof rulesHost>;
const settle = async () => {
  for (let round = 0; round < 4; round += 1) await flush();
};
async function open(host: Host, props: Partial<SocialScreenProps> = {}) {
  mounted.render(
    createElement(Screen, {
      client: host.client,
      machineId: "local",
      projects,
      shellState: online,
      active: true,
      onNavigate,
      ...props,
    }),
  );
  await settle();
}
const ruleSwitch = (name: string) =>
  document.querySelector<HTMLElement>(`[role="switch"][aria-label="${name}"]`)!;
const row = (key: string) => document.querySelector<HTMLElement>(`[data-rule="${key}"]`);
const clickRow = async (title: string) => {
  const button = Array.from(document.querySelectorAll("button")).find((item) =>
    item.textContent?.startsWith(title),
  );
  if (!button) throw new Error(`No row "${title}"`);
  act(() => button.click());
  await settle();
};
const openMenu = (name: string) => {
  const trigger = document.querySelector<HTMLButtonElement>(
    `button[aria-label="Actions for ${name}"]`,
  );
  if (!trigger) throw new Error(`No actions for "${name}"`);
  act(() => trigger.click());
};
const press = async (text: string) => {
  clickButton(text);
  await settle();
};
const writes = (host: Host) => host.calls.map((call) => call.action);

describe("a new rule", () => {
  it("answers every message with AI in four clicks, access included", async () => {
    const host = rulesHost({ accounts: [account({ grants: { p1: ["read"] } })] });
    await open(host, { projectId: "p1" });
    await press("New rule");
    await clickRow("Answer people");
    expect(bodyText()).toContain("Turned on, Shop may also use Studio to: Prepare drafts.");
    await press("Save and turn on");
    expect(host.calls).toEqual([
      {
        action: "automations.create",
        input: {
          name: "Answer messages on Studio",
          accountId: "a1",
          projectId: "p1",
          mode: "approval",
          trigger: "message",
          dailyLimit: 100,
          stopWords: [],
          replyTo: "all",
        },
      },
      {
        action: "automations.activate",
        input: {
          id: "r1",
          expectedVersion: 1,
          access: [{ accountId: "a1", projectId: "p1", add: ["draft"] }],
        },
      },
    ]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(row("reply:r1")?.textContent).toContain("Answer every message with AI");
    expect(ruleSwitch("Answer messages on Studio").getAttribute("aria-checked")).toBe("true");
  });

  it("sends by itself only when the person chose that, and says so to the Host", async () => {
    const host = rulesHost();
    await open(host);
    await press("New rule");
    await clickRow("Answer people");
    const byItself = Array.from(document.querySelectorAll("label")).find((item) =>
      item.textContent?.startsWith("By itself"),
    );
    act(() => byItself?.click());
    await press("Save and turn on");
    expect(host.calls[host.calls.length - 1]).toEqual({
      action: "automations.activate",
      input: { id: "r1", confirm: "ENABLE_AUTOMATIC_REPLIES", expectedVersion: 1 },
    });
  });

  it("asks for the AI model in the form while none is chosen", async () => {
    const host = rulesHost({ policies: { global: {}, platforms: {} } });
    await open(host);
    await press("New rule");
    await clickRow("Answer people");
    expect(document.querySelector('[data-testid="model-picker"]')).not.toBeNull();
    expect(bodyText()).toContain("Choose the AI model that writes the answers.");
    expect(isBlocked(buttonByText("Save and turn on"))).toBe(true);
  });

  it("keeps the rule and says so when only turning it on failed", async () => {
    const host = rulesHost();
    host.failing.set("automations.activate", "The provider is signed out.");
    await open(host);
    await press("New rule");
    await clickRow("Answer people");
    await press("Save and turn on");
    expect(bodyText()).toContain(
      "Answer messages on Studio was saved, but it could not be turned on.",
    );
    expect(openErrorDetails()).toContain("The provider is signed out.");
    expect(ruleSwitch("Answer messages on Studio").getAttribute("aria-checked")).toBe("false");
  });

  it("keeps what was typed when the save fails", async () => {
    const host = rulesHost();
    host.failing.set("automations.create", "Refused.");
    await open(host);
    await press("New rule");
    await clickRow("Answer people");
    setFieldValue(fieldByLabel("Instructions for AI (optional)"), "Be brief");
    await press("Save and turn on");
    expect(bodyText()).toContain("The rule could not be saved. Try again.");
    expect(fieldByLabel("Instructions for AI (optional)").value).toBe("Be brief");
    host.failing.clear();
    await press("Save and turn on");
    expect(host.state.reply[0].instructions).toBe("Be brief");
  });

  it("collects into a new list of the project", async () => {
    const host = rulesHost();
    await open(host, { projectId: "p1" });
    await press("New rule");
    await clickRow("Collect people");
    await press("Save and turn on");
    expect(host.calls).toEqual([
      {
        action: "lists.save",
        input: { name: "Commenters of Studio", kind: "static", projectIds: ["p1"] },
      },
      {
        action: "captureRules.save",
        input: {
          name: "Collect: Commenters of Studio",
          enabled: true,
          source: { kind: "own_post_comments", accountId: "a1" },
          filter: {},
          targetListId: "l-new",
        },
      },
    ]);
  });

  it("turns on the built-in rule for commenters of every account", async () => {
    const host = rulesHost({
      collect: [
        collectRule({
          id: "sys",
          system: "commenters",
          enabled: false,
          source: { kind: "own_post_comments", accountId: "" },
        }),
      ],
    });
    await open(host);
    await press("New rule");
    await clickRow("Collect people");
    pickOption("Account", "All accounts");
    await press("Save and turn on");
    expect(host.calls).toEqual([
      {
        action: "captureRules.setEnabled",
        input: { id: "sys", enabled: true, expectedVersion: 1 },
      },
    ]);
    expect(ruleSwitch("Collect everyone who comments").getAttribute("aria-checked")).toBe("true");
  });

  it("goes to the post editor for a repeating post", async () => {
    await open(rulesHost());
    await press("New rule");
    await clickRow("Repeat a post");
    expect(onNavigate).toHaveBeenCalledWith("posts", {
      view: "calendar",
      openNew: true,
      repeat: true,
    });
  });
});

describe("a rule in the list", () => {
  it("is switched on with its confirm value and off without one", async () => {
    const host = rulesHost({ reply: [replyRule({ enabled: false })] });
    await open(host);
    const name = "Answer messages on Studio";
    act(() => ruleSwitch(name).click());
    await settle();
    expect(ruleSwitch(name).getAttribute("aria-checked")).toBe("true");
    act(() => ruleSwitch(name).click());
    await settle();
    expect(ruleSwitch(name).getAttribute("aria-checked")).toBe("false");
    expect(host.calls).toEqual([
      {
        action: "automations.activate",
        input: { id: "r1", confirm: "ENABLE_AUTOMATIC_REPLIES", expectedVersion: 1 },
      },
      { action: "automations.pause", input: { id: "r1", expectedVersion: 2 } },
    ]);
  });

  it("shows a refused change on its own row and keeps the stored state", async () => {
    const host = rulesHost({ reply: [replyRule(), replyRule({ id: "r2", name: "Other" })] });
    host.failing.set("automations.pause", "Host is busy.");
    await open(host);
    act(() => ruleSwitch("Other").click());
    await settle();
    expect(row("reply:r2")?.textContent).toContain("The rule could not be changed. Try again.");
    expect(row("reply:r1")?.textContent).not.toContain("could not be changed");
    expect(ruleSwitch("Other").getAttribute("aria-checked")).toBe("true");
  });

  it("is deleted only after the person confirms", async () => {
    const host = rulesHost({ reply: [replyRule()] });
    await open(host);
    openMenu("Answer messages on Studio");
    clickMenuItem("Delete");
    await settle();
    expect(writes(host)).toEqual([]);
    expect(bodyText()).toContain("Delete Answer messages on Studio?");
    await press("Delete");
    expect(writes(host)).toEqual(["automations.delete"]);
    expect(row("reply:r1")).toBeNull();
  });

  it("lets a waiting series send with one button", async () => {
    const host = rulesHost({
      series: [series()],
      levels: { a1: policy("a1", "suggest") },
      accounts: [account({ grants: { p1: ["read", "draft"] } })],
    });
    await open(host);
    expect(row("series:s1")?.textContent).toContain("Its project may not use Studio for this.");
    host.state.accounts = [account()];
    await press("Allow it");
    expect(row("series:s1")?.textContent).toContain(
      "Waiting: AI may not send messages from Studio by itself.",
    );
    await press("Let it send");
    expect(host.state.levels.a1?.levels.message).toBe("autonomous");
    expect(host.state.levels.a1?.levels.publish).toBe("suggest");
    expect(row("series:s1")?.textContent).not.toContain("Waiting");
  });

  it("checks a feed and says what came of it", async () => {
    const host = rulesHost({ feeds: [feed()] });
    host.answers.set("feeds.check", { feed: feed(), created: 2 });
    await open(host);
    openMenu("Blog");
    clickMenuItem("Check now");
    await settle();
    expect(bodyText()).toContain("Blog: new drafts 2");
  });

  it("dates a repeating post by its next post, not by the planning behind it", async () => {
    const day = 86_400_000;
    const program = repeat({ nextAt: Date.now() + 40 * day, nextSequence: 3, totalPosts: 9 });
    const host = rulesHost({ repeats: [program] });
    host.answers.set("programs.status", {
      program,
      occurrences: [
        {
          programRevision: program.revision,
          scheduledAt: Date.now() + 2 * day + 60_000,
          targets: [{ status: "queued", jobId: "j1" }],
        },
      ],
    });
    await open(host);
    expect(row("repeat:g1")?.textContent).toMatch(/Next post in 2 days/);
  });

  it("opens a repeating post for editing, and ends it from its row", async () => {
    const host = rulesHost({ repeats: [repeat()] });
    await open(host);
    await clickRow("Morning tip");
    await press("Edit in Posts");
    expect(onNavigate).toHaveBeenCalledWith("posts", {
      view: "calendar",
      draft: { programId: "g1" },
    });
    // Whether or not the editor can hold it, the row turns it off and ends it.
    act(() => ruleSwitch("Morning tip").click());
    await settle();
    openMenu("Morning tip");
    clickMenuItem("Delete");
    await settle();
    await press("Delete");
    expect(writes(host)).toEqual(["programs.pause", "programs.cancel"]);
    expect(row("repeat:g1")).toBeNull();
  });

  it("shows what a reply rule sent, and edits it from there", async () => {
    const host = rulesHost({
      reply: [replyRule({ instructions: "Be kind" })],
      jobs: [
        {
          id: "j1",
          ruleId: "r1",
          createdAt: 5,
          status: "succeeded",
          payload: { text: "Thanks for asking" },
        } as never,
      ],
    });
    await open(host);
    await clickRow("Answer messages on Studio");
    expect(bodyText()).toContain("Thanks for asking");
    await press("Edit");
    expect(fieldByLabel("Instructions for AI (optional)").value).toBe("Be kind");
    setFieldValue(fieldByLabel("Instructions for AI (optional)"), "Be brief");
    // A rule that is on has one way to save, and stays on.
    expect(buttonByText("Save turned off")).toBeUndefined();
    await press("Save");
    expect(writes(host)).toEqual(["automations.update", "automations.activate"]);
    expect(host.state.reply[0]).toMatchObject({ instructions: "Be brief", enabled: true });
  });

  it("offers only the switch for a rule that belongs to the app", async () => {
    const host = rulesHost({
      collect: [
        collectRule({
          id: "sys",
          system: "commenters",
          source: { kind: "own_post_comments", accountId: "" },
        }),
      ],
    });
    await open(host);
    expect(
      document.querySelector('button[aria-label="Actions for Collect everyone who comments"]'),
    ).toBeNull();
    expect(row("collect:sys")?.textContent).toContain("All accounts");
  });
});

describe("AI check of the reply rules", () => {
  it("applies one proposal, keeps what it does not name and keeps the rule on", async () => {
    const host = rulesHost({
      reply: [replyRule({ instructions: "Be kind" }), replyRule({ id: "r2", name: "Other" })],
    });
    host.answers.set("rules.simplify", {
      proposals: [
        {
          ruleId: "r1",
          ruleName: "Answer messages on Studio",
          ruleVersion: 1,
          reason: "The limit is higher than needed.",
          proposed: { name: "Answer messages on Studio", dailyLimit: 20 },
          changes: [{ field: "dailyLimit", before: 100, after: 20 }],
        },
      ],
      notes: [],
    });
    await open(host);
    await press("Check these rules with AI");
    expect(host.calls[0]).toEqual({
      action: "rules.simplify",
      input: { accountId: "a1", projectId: "p1", ruleIds: ["r1", "r2"] },
    });
    expect(bodyText()).toContain("The limit is higher than needed.");
    await press("Apply");
    expect(host.state.reply[0]).toMatchObject({
      dailyLimit: 20,
      replyTo: "all",
      instructions: "Be kind",
      enabled: true,
    });
    expect(bodyText()).not.toContain("The limit is higher than needed.");
  });
});

describe("what the screen claims", () => {
  it("offers one way on when there are no rules, and hides the filters", async () => {
    await open(rulesHost({ accounts: [account(), account({ id: "a2", name: "Shop" })] }));
    expect(bodyText()).toContain("Nothing runs by itself yet");
    expect(
      Array.from(document.querySelectorAll("button")).filter(
        (button) => button.textContent?.trim() === "New rule",
      ),
    ).toHaveLength(1);
    expect(bodyText()).not.toContain("All accounts");
  });

  it("asks for an account first", async () => {
    await open(rulesHost({ accounts: [], lists: [] }));
    await press("Connect account");
    expect(onNavigate).toHaveBeenCalledWith("accounts", { connect: true });
  });

  it("keeps the other rules when one read fails and never calls the list empty", async () => {
    const host = rulesHost({ reply: [replyRule()], feeds: [feed()] });
    host.failing.set("feeds.list", "Feed store is damaged.");
    await open(host);
    expect(bodyText()).toContain("The feeds could not be read.");
    expect(row("reply:r1")).not.toBeNull();
  });

  it("calls a sender removed only after the email accounts were read", async () => {
    const steps = [
      { ...series().steps[0]!, id: "st1", accountId: "gone" },
      { ...series().steps[0]!, id: "st2", channel: "email" as const, accountId: "m1" },
    ];
    const host = rulesHost({ series: [series({ steps, status: "draft" })] });
    host.failing.set("email.accounts.list", "Offline.");
    await open(host);
    expect(row("series:s1")?.textContent).toContain("Removed account, Email account");
    await clickRow("Welcome");
    const sheet = () => document.querySelector('[role="dialog"]')!.textContent;
    expect(sheet()).toContain("Removed account, Email account");
    expect(sheet()?.match(/Removed account/g)).toHaveLength(2);

    host.failing.clear();
    await press("Try again");
    expect(sheet()).toContain("Removed account, Removed account");
  });

  it("offers another try when nothing could be read", async () => {
    const host = rulesHost({ feeds: [feed()] });
    host.failing.set("snapshot", "Offline.");
    await open(host);
    expect(bodyText()).toContain("The rules could not be read.");
    expect(bodyText()).not.toContain("Nothing runs by itself yet");
    host.failing.clear();
    await press("Try again");
    expect(row("feed:f1")).not.toBeNull();
  });

  it("changes nothing while the computer is unreachable", async () => {
    await open(rulesHost({ reply: [replyRule()] }), {
      shellState: { ...online, hostOnline: false },
    });
    expect(isBlocked(buttonByText("New rule"))).toBe(true);
    expect((ruleSwitch("Answer messages on Studio") as HTMLButtonElement).disabled).toBe(true);
    openMenu("Answer messages on Studio");
    expect(isBlocked(menuItem("Delete"))).toBe(true);
  });

  it("says that rules only prepare while sending is off, with the button that solves it", async () => {
    const turnOnSending = vi.fn(async () => undefined);
    await open(rulesHost({ reply: [replyRule()] }), {
      shellState: { ...online, sendingOn: false },
      turnOnSending,
    });
    expect(bodyText()).toContain("Sending is off, so rules only prepare.");
    await press("Turn on sending");
    expect(turnOnSending).toHaveBeenCalledOnce();
  });
});

describe("arriving from another section", () => {
  const go = (target: SocialRulesTarget, host = rulesHost({ lists: [list()] })) =>
    open(host, { target });

  it("opens the form it names", async () => {
    await go({ kind: "series", openNew: true });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Message series");
    expect(fieldByLabel("Send to").textContent).toContain("Fans");
  });

  it("opens one rule, or filters to a kind the person can clear", async () => {
    const host = rulesHost({ reply: [replyRule()], feeds: [feed()] });
    await go({ ruleId: "f1" }, host);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "https://example.com/feed.xml",
    );
    await go({ kind: "collect" }, host);
    expect(bodyText()).toContain("No rules match");
    await press("Show all rules");
    expect(row("reply:r1")).not.toBeNull();
  });

  it("opens What AI may do", async () => {
    await go({ view: "ai", accountId: "a1" });
    expect(document.querySelector('[data-testid="ai-settings"]')).not.toBeNull();
    expect(bodyText()).toContain("Who can use this account");
  });

  it("shows the rules of the account it names", async () => {
    const host = rulesHost({
      accounts: [account(), account({ id: "a2", name: "Second" })],
      reply: [replyRule(), replyRule({ id: "r2", name: "Other", accountId: "a2" })],
    });
    await go({ view: "rules", accountId: "a2" }, host);
    expect(row("reply:r2")).not.toBeNull();
    expect(row("reply:r1")).toBeNull();
    // The same screen, asked for another account while it is open.
    await go({ view: "ai", accountId: "a1" }, host);
    expect(document.querySelector("h3")?.textContent).toBe("Studio");
  });
});
