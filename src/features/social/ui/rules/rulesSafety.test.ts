// @vitest-environment happy-dom
/** What a rule write may touch, what it says before it does, and what stays when it fails. */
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
  mountHost,
  optionLabels,
  pickOption,
  selectedLabel,
  setFieldValue,
  type MountedHost,
} from "../audience/audienceTestKit";
import type { SocialScreenProps } from "../shell/screens";
import { rulesHost } from "./rulesHostStub";
import { RulesScreen } from "./RulesScreen";
import { account, collectRule, email, feed, list, policy, replyRule, series } from "./rulesTestKit";

vi.mock("../library/AiSettings", () => ({ AiSettings: () => null }));
vi.mock("../content/ContentProgramReview", () => ({ ContentProgramReview: () => null }));
vi.mock("../../../sessions/public/ModelPicker", () => ({ ModelPicker: () => null }));

const Screen = withQueryClient(RulesScreen);
const projects = [
  { id: "p1", name: "Shop" },
  { id: "p2", name: "Blog" },
] as SocialScreenProps["projects"];
let mounted: MountedHost;
const onNavigate = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  onNavigate.mockReset();
  mounted = mountHost();
});
afterEach(() => {
  mounted.unmount();
  vi.unstubAllGlobals();
});

type Host = ReturnType<typeof rulesHost>;
const settle = async () => {
  for (let round = 0; round < 6; round += 1) await flush();
};
async function open(host: Host, props: Partial<SocialScreenProps> = {}) {
  mounted.render(
    createElement(Screen, {
      client: host.client,
      machineId: "local",
      projects,
      shellState: { hostOnline: true, unreachable: false, aiStopped: false, sendingOn: true },
      active: true,
      onNavigate,
      ...props,
    }),
  );
  await settle();
}
const press = async (text: string) => {
  clickButton(text);
  await settle();
};
const row = (key: string) => document.querySelector<HTMLElement>(`[data-rule="${key}"]`);
const isOn = (name: string) =>
  document.querySelector(`[role="switch"][aria-label="${name}"]`)?.getAttribute("aria-checked") ===
  "true";
const menu = async (name: string, item: string) => {
  act(() =>
    document.querySelector<HTMLButtonElement>(`button[aria-label="Actions for ${name}"]`)?.click(),
  );
  clickMenuItem(item);
  await settle();
};
const choose = async (title: string) => {
  const button = Array.from(document.querySelectorAll("button")).find((item) =>
    item.textContent?.startsWith(title),
  );
  if (!button) throw new Error(`No choice "${title}"`);
  act(() => button.click());
  await settle();
};
const newRule = async (title: string) => {
  await press("New rule");
  await choose(title);
};
const writes = (host: Host) => host.calls.map((call) => call.action);
const inSeries = (count: number, status: "active" | "done" = "active") =>
  Array.from({ length: count }, (_, index) => ({
    id: `${status}${index}`,
    sequenceId: "s1",
    personId: `p${index}`,
    stepIndex: 0,
    status,
    updatedAt: 1,
  }));
const otherList = list({ id: "l2", name: "Buyers" });

describe("people a series holds back", () => {
  const held = (id: string, deliveryUncertain: boolean, reviewReason: string) => ({
    ...inSeries(1)[0],
    id,
    personId: id,
    status: "failed" as const,
    reviewId: `review-${id}`,
    reviewMessage: `Text for ${id}`,
    reviewReason,
    deliveryUncertain,
  });
  const holding = async () => {
    const host = rulesHost({
      series: [series()],
      // The held ones are on the Host's second page. `failed` ended for good.
      enrollments: [
        ...inSeries(1),
        { ...inSeries(1)[0], id: "failed", personId: "gone", status: "failed" as const },
        held("e1", true, "Delivery could not be verified. Check before continuing."),
        held("e2", false, "The account was signed out."),
      ],
    });
    await open(host);
    act(() => row("series:s1")?.querySelector<HTMLElement>("button")?.click());
    await settle();
    return host;
  };
  const pressFor = async (label: string) => {
    act(() => document.querySelector<HTMLElement>(`button[aria-label="${label}"]`)?.click());
    await settle();
  };

  it("explains missing steps and unknown delivery without offering an invalid decision", async () => {
    const host = rulesHost({
      series: [series()],
      enrollments: [
        {
          ...held("e1", true, "Delivery could not be verified"),
          reviewState: "missing",
          reviewMessage: undefined,
        },
        { ...held("e2", false, "Before send"), reviewPersonalize: true },
      ],
    });
    await open(host);
    act(() => row("series:s1")?.querySelector<HTMLElement>("button")?.click());
    await settle();
    const missing = document.querySelector('[data-held="e1"]')!;
    expect(missing.textContent).toContain("The original message is unknown.");
    expect(missing.textContent).toContain("This step was removed.");
    expect(Array.from(missing.querySelectorAll("button"), (el) => el.textContent)).toEqual([
      "Remove from series",
    ]);
    expect(document.querySelector('[data-held="e2"]')?.textContent).toContain("AI may rewrite");
  });

  it("are told apart, with the message and the reason, without those whose series is over", async () => {
    await holding();
    expect(bodyText()).toContain("On hold: 2");
    expect(bodyText()).toContain("Person e1 (@e1)");
    expect(bodyText()).toContain("“Text for e1”");
    expect(bodyText()).toContain("This message may have been sent already.");
    expect(bodyText()).toContain("Person e2 (@e2)");
    expect(bodyText()).toContain("“Text for e2”");
    expect(bodyText()).toContain("The account was signed out.");
    expect(bodyText()).not.toContain("Person gone");
  });

  it("cannot be decided about while it is not clear who they are", async () => {
    const host = rulesHost({ series: [series()], enrollments: [held("e1", false, "")] });
    host.failing.set("people.get", "Offline.");
    await open(host);
    act(() => row("series:s1")?.querySelector<HTMLElement>("button")?.click());
    await settle();
    const inRow = () =>
      Array.from(document.querySelectorAll('[data-held="e1"] button')).map(
        (item) => item.textContent,
      );
    expect(bodyText()).toContain("This person could not be read.");
    expect(inRow()).not.toContain("Continue");
    expect(inRow()).not.toContain("Remove from series");
    host.failing.clear();
    await press("Try again");
    expect(bodyText()).toContain("Person e1 (@e1)");
    expect(inRow()).toEqual(["Continue", "Remove from series"]);
  });

  it("go on at once, or after a question when the message may have been sent", async () => {
    const host = await holding();
    await pressFor("Continue for Person e2 (@e2)");
    expect(host.calls).toEqual([
      { action: "enrollments.continue", input: { id: "e2", reviewId: "review-e2" } },
    ]);
    host.calls.length = 0;
    await pressFor("Continue for Person e1 (@e1)");
    expect(host.calls).toEqual([]);
    expect(bodyText()).toContain("it is not sent again");
    const question = Array.from(
      document.querySelectorAll('[role="alertdialog"], [role="dialog"]'),
    ).at(-1);
    act(() =>
      Array.from(question?.querySelectorAll("button") ?? [])
        .find((item) => item.textContent === "Continue")
        ?.click(),
    );
    await settle();
    expect(host.calls).toEqual([
      {
        action: "enrollments.continue",
        input: { id: "e1", reviewId: "review-e1", confirm: true },
      },
    ]);
    expect(bodyText()).not.toContain("On hold");
  });

  it("are taken out, and read again when someone else decided first", async () => {
    const host = await holding();
    await pressFor("Remove Person e1 (@e1) from the series");
    expect(host.state.enrollments.map((item) => item.status)).toContain("stopped");
    expect(bodyText()).toContain("On hold: 1");
    host.state.enrollments = host.state.enrollments.map((item) =>
      item.id === "e2" ? { ...item, reviewId: "review-new", reviewMessage: "New text" } : item,
    );
    // The old decision was about the old text.
    await pressFor("Continue for Person e2 (@e2)");
    expect(bodyText()).toContain("The series changed. Check the message and the person again.");
    expect(bodyText()).toContain("“New text”");
    expect(bodyText()).not.toContain("Text for e2");
    expect(host.state.enrollments.find((item) => item.id === "e2")?.status).toBe("failed");
    await pressFor("Remove Person e2 (@e2) from the series");
    expect(bodyText()).not.toContain("Person e2");
  });
});

describe("a series with people in it", () => {
  it("says how many people a new list stops, before anything is saved", async () => {
    const host = rulesHost({
      series: [series()],
      lists: [list(), otherList],
      enrollments: [...inSeries(3), ...inSeries(2, "done")],
    });
    await open(host);
    await menu("Welcome", "Edit");
    expect(bodyText()).not.toContain("stop getting this series");
    pickOption("Send to", "Buyers");
    await settle();
    expect(bodyText()).toContain("3 people stop getting this series.");
    expect(host.calls).toEqual([]);
    pickOption("Send to", "Fans");
    await settle();
    expect(bodyText()).not.toContain("stop getting this series");
  });

  it("goes on after an edit without adding anyone, and after a refused edit too", async () => {
    const host = rulesHost({ series: [series()] });
    await open(host);
    await menu("Welcome", "Edit");
    setFieldValue(fieldByLabel("Text"), "Hello");
    host.failing.set("sequences.save", "Refused.");
    await press("Save");
    expect(writes(host)).toEqual(["sequences.pause", "sequences.save", "sequences.resume"]);
    expect(host.state.series[0].status).toBe("active");
    host.failing.clear();
    host.calls.length = 0;
    await press("Save");
    expect(writes(host)).toEqual(["sequences.pause", "sequences.save", "sequences.resume"]);
    expect(host.state.series[0]).toMatchObject({
      status: "active",
      steps: [{ template: "Hello" }],
    });
  });

  it("is not turned on again when the answer of a save that worked got lost", async () => {
    const host = rulesHost({ series: [series()] });
    host.lost.add("sequences.save");
    await open(host);
    await menu("Welcome", "Edit");
    setFieldValue(fieldByLabel("Text"), "Hello");
    await press("Save");
    expect(host.state.series[0].status).toBe("paused");
    // The list behind the form shows what the Host really holds.
    expect(isOn("Welcome")).toBe(false);
    expect(bodyText()).toContain("This series is turned off now.");
  });
});

describe("delete", () => {
  it("is one step for a running series, and a refusal starts nothing", async () => {
    const host = rulesHost({ series: [series({ version: 4 })] });
    host.failing.set("sequences.delete", 'The rule "Senders" adds people to this sequence.');
    await open(host);
    await menu("Welcome", "Delete");
    await press("Delete");
    expect(host.calls).toEqual([
      { action: "sequences.delete", input: { sequenceId: "s1", expectedVersion: 4 } },
    ]);
    expect(isOn("Welcome")).toBe(true);
  });

  it("shows the rule gone when only the answer got lost", async () => {
    const host = rulesHost({ reply: [replyRule(), replyRule({ id: "r2", name: "Other" })] });
    host.lost.add("automations.delete");
    await open(host);
    await menu("Other", "Delete");
    await press("Delete");
    expect(row("reply:r2")).toBeNull();
    expect(row("reply:r1")).not.toBeNull();
  });
});

describe("what a series may use", () => {
  const twoProjects = {
    accounts: [account({ grants: { p1: ["read"] } })],
    lists: [list(), list({ id: "l2", name: "Readers", projectIds: ["p2"] })],
    // Any visible rule, so that the toolbar offers New rule.
    reply: [replyRule({ enabled: false })],
  };
  const write = async () => {
    await newRule("Send a message series");
    setFieldValue(fieldByLabel("Text"), "Hi");
  };

  it("offers only the lists of the chosen project", async () => {
    await open(rulesHost(twoProjects), { projectId: "p1" });
    await write();
    expect(optionLabels("Send to")).toEqual(["Fans"]);
  });

  it("names the project that sends and what it may do then", async () => {
    await open(rulesHost(twoProjects));
    await write();
    pickOption("Send to", "Readers (Blog)");
    await settle();
    expect(bodyText()).toContain("Blog sends this series.");
    expect(bodyText()).toContain(
      "Turned on, Blog may also use Studio to: Read, Prepare drafts, Start messages.",
    );
  });

  it("gives nothing away when it is saved turned off", async () => {
    const host = rulesHost({ ...twoProjects, lists: [list({ projectIds: [] })] });
    await open(host, { projectId: "p1" });
    await write();
    await press("Save turned off");
    expect(writes(host)).toEqual(["sequences.save"]);
    expect(host.state.accounts[0].grants).toEqual({ p1: ["read"] });
    // Turning it on later needs a project for the list, so the form asks for it.
    host.calls.length = 0;
    act(() =>
      document
        .querySelector<HTMLElement>('[role="switch"][aria-label="Messages to Fans"]')
        ?.click(),
    );
    await settle();
    expect(host.calls).toEqual([]);
    expect(buttonByText("Save and turn on")).toBeDefined();
  });

  it("gives access only together with the start of the series", async () => {
    const host = rulesHost(twoProjects);
    host.failing.set("sequences.save", "Refused.");
    await open(host, { projectId: "p1" });
    await write();
    await press("Save and turn on");
    expect(writes(host)).toEqual(["sequences.save"]);
    host.failing.clear();
    host.calls.length = 0;
    await press("Save and turn on");
    expect(writes(host)).toEqual(["sequences.save", "sequences.start"]);
    expect(host.state.accounts[0].grants.p1).toEqual(["read", "draft", "message"]);
  });
});

describe("turning a rule on for a project that lacks the access", () => {
  const reader = [account({ grants: { p1: ["read"] } })];
  const toggle = async (name: string) => {
    act(() =>
      document.querySelector<HTMLElement>(`[role="switch"][aria-label="${name}"]`)?.click(),
    );
    await settle();
  };
  const allow = () => press("Allow and turn on");
  const off = { accounts: reader, reply: [replyRule({ enabled: false })] };

  it("says first which project may do what with which account, and for how long", async () => {
    const host = rulesHost(off);
    await open(host);
    await toggle("Answer messages on Studio");
    expect(bodyText()).toContain("Turn on Answer messages on Studio?");
    expect(bodyText()).toContain("Shop may also use Studio to: Prepare drafts, Answer.");
    expect(bodyText()).toContain("The project keeps this when the rule is off.");
    await press("Cancel");
    expect(host.calls).toEqual([]);
    expect(isOn("Answer messages on Studio")).toBe(false);
    await toggle("Answer messages on Studio");
    await allow();
    expect(writes(host)).toEqual(["automations.activate"]);
    expect(host.state.accounts[0].grants).toEqual({ p1: ["read", "draft", "reply"] });
    expect(isOn("Answer messages on Studio")).toBe(true);
    // Nothing new is allowed from now on, so the switch is one click.
    await toggle("Answer messages on Studio");
    await toggle("Answer messages on Studio");
    expect(isOn("Answer messages on Studio")).toBe(true);
  });

  it("asks the same for “Allow it”, in the list and in the sheet", async () => {
    const host = rulesHost({ accounts: reader, reply: [replyRule()] });
    await open(host);
    await press("Allow it");
    expect(bodyText()).toContain("Allow what Answer messages on Studio needs?");
    expect(bodyText()).toContain("Shop may also use Studio to: Prepare drafts, Answer.");
    await press("Cancel");
    expect(host.calls).toEqual([]);
    act(() => row("reply:r1")?.querySelector<HTMLElement>("button")?.click());
    await settle();
    const last = (text: string) =>
      Array.from(document.querySelectorAll("button"))
        .filter((item) => item.textContent === text)
        .at(-1);
    act(() => last("Allow it")?.click());
    await settle();
    expect(bodyText()).toContain("Shop may also use Studio to: Prepare drafts, Answer.");
    act(() => last("Allow it")?.click());
    await settle();
    expect(writes(host)).toEqual(["accounts.grants"]);
    expect(host.state.accounts[0].grants).toEqual({ p1: ["read", "draft", "reply"] });
  });

  it("allows nothing when the list went to another project meanwhile", async () => {
    const shared = [account({ grants: { p1: ["read"], p2: ["read"] } })];
    const host = rulesHost({ accounts: shared, series: [series({ status: "paused" })] });
    await open(host);
    await toggle("Welcome");
    expect(bodyText()).toContain("Shop may also use Studio to:");
    host.state.lists = host.state.lists.map((item) => ({ ...item, projectIds: ["p2"] }));
    await allow();
    expect(host.state.accounts[0].grants).toEqual({ p1: ["read"], p2: ["read"] });
    expect(isOn("Welcome")).toBe(false);
    const text = row("series:s1")?.textContent;
    expect(text).toContain("This rule or what it needs changed in the meantime.");
    expect(text).toContain("Its project's access did not change.");
    expect(text).not.toContain("could not be changed");
    // The next try is about the project it sends for now.
    await toggle("Welcome");
    expect(bodyText()).toContain("Blog may also use Studio to:");
    await allow();
    expect(host.state.accounts[0].grants).toEqual({
      p1: ["read"],
      p2: ["read", "draft", "message"],
    });
  });

  it("does not repair a rule that needs something else by now", async () => {
    const shared = [account({ grants: { p1: ["read"], p2: ["read"] } })];
    const host = rulesHost({ accounts: shared, series: [series()] });
    await open(host);
    await press("Allow it");
    host.state.lists = host.state.lists.map((item) => ({ ...item, projectIds: ["p2"] }));
    const confirm = Array.from(document.querySelectorAll("button"))
      .filter((item) => item.textContent === "Allow it")
      .at(-1);
    act(() => confirm?.click());
    await settle();
    expect(host.calls).toEqual([]);
    expect(bodyText()).toContain("This rule or what it needs changed in the meantime.");
  });

  it("does not put back the settings of a feed that was changed elsewhere", async () => {
    const host = rulesHost({ feeds: [feed({ enabled: false })] });
    await open(host);
    host.state.feeds = [feed({ enabled: false, name: "Replaced", updatedAt: 99 })];
    await toggle("Blog");
    expect(host.state.feeds[0]).toMatchObject({ name: "Replaced", enabled: false });
    expect(row("feed:f1")?.textContent).toContain("Replaced");
    expect(row("feed:f1")?.textContent).toContain("changed in the meantime");
    await toggle("Replaced");
    expect(host.state.feeds[0]).toMatchObject({ name: "Replaced", enabled: true });
  });

  it("does not allow more on a save than the form showed", async () => {
    const host = rulesHost();
    await open(host, { projectId: "p1" });
    await newRule("Answer people");
    expect(bodyText()).not.toContain("may also use");
    host.state.accounts = reader;
    await press("Save and turn on");
    expect(writes(host)).toEqual(["automations.create"]);
    expect(host.state.accounts[0].grants).toEqual({ p1: ["read"] });
    expect(bodyText()).toContain("was saved, but it could not be turned on.");
    expect(bodyText()).toContain("This rule or what it needs changed in the meantime.");
  });

  it("shows and gives a collect rule the reading it needs", async () => {
    const host = rulesHost({ accounts: [account({ grants: { p2: ["read"] } })] });
    await open(host, { projectId: "p1" });
    await newRule("Collect people");
    expect(bodyText()).toContain("Turned on, Shop may also use Studio to: Read.");
    await press("Save and turn on");
    expect(writes(host)).toEqual(["lists.save", "captureRules.save"]);
    expect(host.state.accounts[0].grants).toEqual({ p1: ["read"], p2: ["read"] });
  });

  it("asks for the reading when a collect rule is switched on", async () => {
    const host = rulesHost({
      accounts: [account({ grants: {} })],
      collect: [collectRule({ enabled: false })],
    });
    await open(host);
    await toggle("Collect: Fans");
    expect(bodyText()).toContain("Shop may also use Studio to: Read.");
    await allow();
    expect(host.state.collect[0].enabled).toBe(true);
    expect(host.state.accounts[0].grants).toEqual({ p1: ["read"] });
  });

  it("leaves the access as it was when the rule is gone, and says so", async () => {
    const host = rulesHost({ accounts: reader, reply: [replyRule({ enabled: false })] });
    host.failing.set("automations.activate", "Automation not found.");
    await open(host);
    await toggle("Answer messages on Studio");
    await allow();
    expect(writes(host)).toEqual(["automations.activate"]);
    expect(host.state.accounts[0].grants).toEqual({ p1: ["read"] });
    expect(row("reply:r1")?.textContent).toContain("Its project's access did not change.");
  });

  it("does not claim that after an answer that got lost", async () => {
    const host = rulesHost({ accounts: reader, reply: [replyRule({ enabled: false })] });
    host.lost.add("automations.activate");
    await open(host);
    await toggle("Answer messages on Studio");
    await allow();
    expect(isOn("Answer messages on Studio")).toBe(true);
    expect(bodyText()).not.toContain("access did not change");
  });

  it.each([
    ["a reply rule", { reply: [replyRule({ enabled: false, version: undefined })] }],
    ["a series", { series: [series({ status: "paused", version: undefined })] }],
  ])(
    "is refused for %s by an older Host, which is given nothing on the side",
    async (_n, rules) => {
      const host = rulesHost({ accounts: reader, ...rules });
      host.mode.old = true;
      await open(host);
      await toggle("reply" in rules ? "Answer messages on Studio" : "Welcome");
      await allow();
      expect(writes(host)).toHaveLength(1);
      expect(host.state.accounts[0].grants).toEqual({ p1: ["read"] });
      expect(bodyText()).toContain("Update bycoda on this computer to use this feature.");
      expect(isOn("reply" in rules ? "Answer messages on Studio" : "Welcome")).toBe(false);
    },
  );

  it("says that a new rule is saved but off, and that the access did not change", async () => {
    const host = rulesHost({ accounts: reader });
    host.failing.set("automations.activate", "Refused.");
    await open(host, { projectId: "p1" });
    await newRule("Answer people");
    await press("Save and turn on");
    expect(bodyText()).toContain("was saved, but it could not be turned on.");
    expect(bodyText()).toContain("Its project's access did not change.");
    expect(host.state.accounts[0].grants).toEqual({ p1: ["read"] });
  });

  it("gives a new follow-up its access only when the Host turns it on", async () => {
    const host = rulesHost({ accounts: reader });
    host.failing.set("boosts.setEnabled", "Refused.");
    await open(host, { projectId: "p1" });
    await newRule("Follow up a post");
    setFieldValue(fieldByLabel("Number"), "10");
    setFieldValue(fieldByLabel("Comment"), "Thanks");
    await press("Save and turn on");
    expect(writes(host)).toEqual(["boosts.save", "boosts.setEnabled"]);
    expect(host.calls[1].input.access).toEqual([
      { accountId: "a1", projectId: "p1", add: ["publish", "comment"] },
    ]);
    expect(host.state.accounts[0].grants).toEqual({ p1: ["read"] });
    expect(bodyText()).toContain("Its project's access did not change.");
  });

  it("saves a feed that is on and its access in one call", async () => {
    const host = rulesHost({ accounts: reader, feeds: [feed()] });
    await open(host);
    await menu("Blog", "Edit");
    setFieldValue(fieldByLabel("Name"), "News");
    await press("Save");
    expect(writes(host)).toEqual(["feeds.save"]);
    expect(host.state.feeds[0].name).toBe("News");
    expect(host.state.accounts[0].grants).toEqual({ p1: ["read", "draft"] });
  });
});

describe("Let it send", () => {
  const blocked = () =>
    rulesHost({
      emails: [email()],
      levels: { a1: policy("a1", "suggest"), m1: policy("m1", "suggest") },
      series: [
        series({
          steps: [
            series().steps[0],
            { ...series().steps[0], id: "st2", channel: "email", accountId: "m1" },
          ],
        }),
      ],
    });

  it("names every account and action it changes, and changes only those", async () => {
    const host = blocked();
    await open(host);
    expect(row("series:s1")?.textContent).toContain(
      "Waiting: AI may not send these by itself: messages from Studio, email from Newsletter.",
    );
    await press("Let it send");
    expect(host.calls.map(({ action, input }) => [action, input.accountId, input.policy])).toEqual([
      ["autonomy.set", "a1", { levels: { message: "autonomous" } }],
      ["autonomy.set", "m1", { levels: { email: "autonomous" } }],
    ]);
  });

  it("shows what is still missing when the second change fails", async () => {
    const host = blocked();
    const request = host.client.request;
    Object.assign(host.client, {
      request: (action: string, fields: Record<string, unknown>) =>
        action === "autonomy.set" && fields.accountId === "m1"
          ? Promise.reject(new Error("Refused."))
          : request(action, fields),
    });
    await open(host);
    await press("Let it send");
    const text = row("series:s1")?.textContent;
    expect(text).toContain("The rule could not be changed. Try again.");
    expect(text).toContain("Waiting: AI may not send email from Newsletter by itself.");
    expect(text).not.toContain("Studio by itself");
  });
});

describe("an AI suggestion", () => {
  const suggested = (patch: Record<string, unknown> = {}) => {
    const host = rulesHost({
      reply: [replyRule({ dailyLimit: 50 }), replyRule({ id: "r2", name: "Other" })],
    });
    host.answers.set("rules.simplify", {
      proposals: [
        {
          ruleId: "r1",
          ruleName: "Answer messages on Studio",
          ruleVersion: 1,
          reason: "Too wide.",
          proposed: { name: "Answer messages on Studio", mode: "approval", dailyLimit: 40 },
          changes: [
            { field: "mode", before: "automatic", after: "approval" },
            { field: "dailyLimit", before: 50, after: 40 },
          ],
          ...patch,
        },
      ],
      notes: [],
    });
    return host;
  };

  it("shows the old and the new value of everything it changes", async () => {
    const host = suggested();
    await open(host);
    await press("Check these rules with AI");
    expect(bodyText()).toContain("How it sends: By itself → Asks me");
    expect(bodyText()).toContain("Most answers a day: 50 → 40");
    await press("Apply");
    expect(host.calls[1]).toMatchObject({
      action: "automations.update",
      input: { id: "r1", expectedVersion: 1, dailyLimit: 40 },
    });
  });

  it("cannot be applied once the rule changed, on screen or behind it", async () => {
    const host = suggested();
    await open(host);
    await press("Check these rules with AI");
    // Another client lowers the limit; this screen does not know yet.
    host.state.reply = host.state.reply.map((rule) => ({ ...rule, dailyLimit: 5, version: 2 }));
    await press("Apply");
    expect(host.state.reply[0].dailyLimit).toBe(5);
    expect(writes(host)).toEqual(["rules.simplify", "automations.update"]);
    // The refused change made the screen read the rules again.
    expect(bodyText()).toContain("The rule changed since. Check again.");
    expect(buttonByText("Apply")).toBeUndefined();
  });

  it("without a version is only shown", async () => {
    await open(suggested({ ruleVersion: undefined }));
    await press("Check these rules with AI");
    expect(bodyText()).toContain("Too wide.");
    expect(buttonByText("Apply")).toBeUndefined();
  });
});

describe("counting", () => {
  it("shows an old rule behind a hundred newer ones", async () => {
    const newer = Array.from({ length: 230 }, (_, index) =>
      replyRule({ id: `b${index}`, name: `B ${index}`, accountId: "a2" }),
    );
    const host = rulesHost({
      accounts: [account(), account({ id: "a2", name: "Second" })],
      reply: [...newer, replyRule({ id: "old", name: "Old rule" })],
    });
    await open(host, { target: { accountId: "a1" } });
    expect(row("reply:old")).not.toBeNull();
    expect(row("reply:b0")).toBeNull();
  });

  it("takes the waiting answers from the Host, and shows no number an older one lacks", async () => {
    const answered = { ruleId: "r1", createdAt: 1, status: "succeeded" } as never;
    const host = rulesHost({ reply: [replyRule()], jobs: [answered], waiting: { r1: 2 } });
    await open(host);
    expect(row("reply:r1")?.textContent).toContain("2 answers wait for you");
    const old = rulesHost({ reply: [replyRule()], jobs: [answered], waiting: { r1: 2 } });
    old.mode.old = true;
    mounted.unmount();
    mounted = mountHost();
    await open(old);
    expect(row("reply:r1")?.textContent).toContain("Last answer");
    expect(bodyText()).not.toContain("for you");
    // A number it cannot give is not a failure of the screen.
    expect(bodyText()).not.toContain("could not be read");
  });
});

describe("an owner with only an email sender", () => {
  it("can make a message series", async () => {
    const host = rulesHost({ accounts: [], emails: [email()] });
    await open(host, { projectId: "p1" });
    await press("New rule");
    expect(bodyText()).toContain("Connect an account first.");
    expect(
      isBlocked(
        Array.from(document.querySelectorAll("button")).find((item) =>
          item.textContent?.startsWith("Answer people"),
        ),
      ),
    ).toBe(true);
    await choose("Send a message series");
    setFieldValue(fieldByLabel("Subject"), "News");
    setFieldValue(fieldByLabel("Text"), "Hi");
    await press("Save and turn on");
    expect(writes(host)).toEqual(["sequences.save", "sequences.start"]);
  });
});

describe("the list of a collect rule", () => {
  it("is kept while the lists cannot be read, and nothing is saved until they are", async () => {
    const host = rulesHost({ collect: [collectRule()] });
    host.failing.set("lists.list", "Store is busy.");
    await open(host);
    await menu("Collect: Fans", "Edit");
    expect(selectedLabel("Add them to")).toBe("The saved list");
    expect(isBlocked(buttonByText("Save"))).toBe(true);
    host.failing.clear();
    act(() =>
      Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
        .find((item) => item.textContent?.trim() === "Try again")
        ?.click(),
    );
    await settle();
    expect(selectedLabel("Add them to")).toBe("Fans");
    await press("Save");
    expect(host.state.collect[0].targetListId).toBe("l1");
    expect(host.state.lists).toHaveLength(1);
  });

  it("is made once, however often the save is tried", async () => {
    const host = rulesHost();
    host.failing.set("captureRules.save", "Refused.");
    await open(host, { projectId: "p1" });
    await newRule("Collect people");
    await press("Save and turn on");
    expect(bodyText()).toContain("The new list was made.");
    host.failing.clear();
    await press("Save and turn on");
    expect(writes(host)).toEqual(["lists.save", "captureRules.save", "captureRules.save"]);
    expect(host.state.collect[0].targetListId).toBe("l-new");
  });

  it("keeps the post it was limited to", async () => {
    const source = { kind: "own_post_comments", accountId: "a1", postRef: "post-9" } as const;
    const host = rulesHost({ collect: [collectRule({ source })] });
    await open(host);
    await menu("Collect: Fans", "Edit");
    expect(fieldByLabel("Post link or ID (optional)").value).toBe("post-9");
    await press("Save");
    expect(host.state.collect[0].source).toEqual(source);
    await menu("Collect: Fans", "Edit");
    setFieldValue(fieldByLabel("Post link or ID (optional)"), "");
    await press("Save");
    expect(host.state.collect[0].source).toEqual({ kind: "own_post_comments", accountId: "a1" });
    // Cleared by mistake, it can be written again.
    await menu("Collect: Fans", "Edit");
    setFieldValue(fieldByLabel("Post link or ID (optional)"), " post-9 ");
    await press("Save");
    expect(host.state.collect[0].source).toEqual(source);
  });

  it("can be limited to one post from the start, on one account", async () => {
    const builtIn = collectRule({
      id: "sys",
      system: "commenters",
      enabled: false,
      source: { kind: "own_post_comments", accountId: "" },
    });
    const host = rulesHost({
      accounts: [account(), account({ id: "a2", name: "Second" })],
      collect: [builtIn],
    });
    await open(host, { projectId: "p1" });
    await newRule("Collect people");
    const hasField = () => bodyText().includes("Post link or ID (optional)");
    const from = (label: string) =>
      act(() =>
        Array.from(document.querySelectorAll("label"))
          .find((item) => item.textContent?.startsWith(label))
          ?.click(),
      );
    setFieldValue(fieldByLabel("Post link or ID (optional)"), "https://x.com/shop/status/9");
    // A post belongs to one account, and nobody comments in a message.
    pickOption("Account", "All accounts");
    expect(hasField()).toBe(false);
    pickOption("Account", "Second (X)");
    expect(fieldByLabel("Post link or ID (optional)").value).toBe("");
    from("People who message me");
    expect(hasField()).toBe(false);
    from("People who comment on my posts");
    setFieldValue(fieldByLabel("Post link or ID (optional)"), "https://x.com/shop/status/9");
    await press("Save and turn on");
    expect(host.state.collect.find((rule) => rule.id === "c-new")?.source).toEqual({
      kind: "own_post_comments",
      accountId: "a2",
      postRef: "https://x.com/shop/status/9",
    });
  });

  it("says in the form that its post was not found, until another one is written", async () => {
    const host = rulesHost({
      collect: [
        collectRule({
          source: { kind: "own_post_comments", accountId: "a1", postRef: "https://x.com/lost" },
          statusReason: "Post could not be resolved. No one will be collected.",
        }),
      ],
    });
    await open(host);
    expect(row("collect:c1")?.textContent).toContain("The post it is limited to was not found.");
    await menu("Collect: Fans", "Edit");
    const inForm = () =>
      document
        .querySelector('[role="dialog"]')
        ?.textContent?.includes("The post it is limited to was not found.");
    expect(inForm()).toBe(true);
    setFieldValue(fieldByLabel("Post link or ID (optional)"), "post-9");
    // The message itself is still fading out.
    expect(fieldByLabel("Post link or ID (optional)").getAttribute("aria-invalid")).not.toBe(
      "true",
    );
  });
});

describe("a collect rule that starts a series", () => {
  const twoLists = () => ({
    lists: [list(), otherList, list({ id: "l3", name: "Visitors" })],
    series: [
      series(),
      series({ id: "s2", name: "For buyers", listId: "l2" }),
      series({ id: "s3", name: "Buyers again", listId: "l2" }),
    ],
  });
  const cannotStart = () => {
    act(() => fieldByLabel("Then").click());
    const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (item) => item.textContent?.startsWith("Start a message series"),
    );
    const blocked = option?.getAttribute("aria-disabled") === "true";
    act(() => fieldByLabel("Then").click());
    return blocked;
  };

  it("offers only the series of its list, and none for a list that does not exist yet", async () => {
    const host = rulesHost(twoLists());
    await open(host, { projectId: "p1" });
    await newRule("Collect people");
    expect(cannotStart()).toBe(true);
    expect(bodyText()).toContain("A series can be added once the list exists.");
    pickOption("Add them to", "Visitors");
    expect(cannotStart()).toBe(true);
    expect(bodyText()).not.toContain("A series can be added once the list exists.");
    pickOption("Add them to", "Buyers");
    expect(cannotStart()).toBe(false);
    pickOption("Then", "Start a message series");
    expect(optionLabels("Message series")).toEqual(["For buyers", "Buyers again"]);
    await press("Save and turn on");
    expect(host.state.collect[0]).toMatchObject({
      targetListId: "l2",
      action: { kind: "enroll", sequenceId: "s2" },
    });
  });

  it("drops the series when the list changes to one it does not write to", async () => {
    const host = rulesHost(twoLists());
    await open(host, { projectId: "p1" });
    await newRule("Collect people");
    pickOption("Add them to", "Fans");
    pickOption("Then", "Start a message series");
    expect(selectedLabel("Message series")).toBe("Welcome");
    pickOption("Add them to", "Buyers");
    expect(selectedLabel("Message series")).toBe("Choose a series");
    expect(isBlocked(buttonByText("Save and turn on"))).toBe(true);
    pickOption("Add them to", "Visitors");
    expect(selectedLabel("Then")).toBe("Nothing more");
    await press("Save and turn on");
    expect(host.state.collect[0].action).toBeUndefined();
  });

  it("says so in its row and form when a saved series writes to another list", async () => {
    const host = rulesHost({
      ...twoLists(),
      collect: [collectRule({ action: { kind: "enroll", sequenceId: "s2" } })],
    });
    await open(host);
    expect(row("collect:c1")?.textContent).toContain(
      "People are added, but For buyers writes to another list.",
    );
    await menu("Collect: Fans", "Edit");
    expect(selectedLabel("Message series")).toBe("For buyers");
    expect(bodyText()).toContain("It writes to another list, so nobody here gets it.");
    expect(isBlocked(buttonByText("Save"))).toBe(true);
    pickOption("Message series", "Welcome");
    await press("Save");
    expect(host.state.collect[0].action).toEqual({ kind: "enroll", sequenceId: "s1" });
    expect(row("collect:c1")?.textContent).not.toContain("another list");
  });
});

describe("a change the Host does not take", () => {
  it("does not make a rule twice when the answer of the first save got lost", async () => {
    const host = rulesHost();
    host.lost.add("automations.create");
    await open(host, { projectId: "p1" });
    await newRule("Answer people");
    await press("Save and turn on");
    host.lost.clear();
    await press("Save and turn on");
    expect(host.state.reply).toHaveLength(1);
    expect(host.state.reply[0].enabled).toBe(true);
  });

  it("is not started when the Host is too old for it", async () => {
    const host = rulesHost({ reply: [replyRule({ version: undefined })] });
    await open(host);
    await menu("Answer messages on Studio", "Edit");
    expect(bodyText()).toContain("Update bycoda on this computer to use this feature.");
    expect(isBlocked(buttonByText("Save"))).toBe(true);
    await press("Cancel");
    await menu("Answer messages on Studio", "Delete");
    expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();
    expect(host.calls).toEqual([]);
  });

  it.each(["Answer people", "Follow up a post"])(
    "saves %s turned off without account access",
    async (choice) => {
      const host = rulesHost({ accounts: [account({ grants: {} })] });
      await open(host, { projectId: "p1" });
      await newRule(choice);
      if (choice === "Answer people") {
        act(() =>
          Array.from(document.querySelectorAll("label"))
            .find((item) => item.textContent?.startsWith("By itself"))
            ?.click(),
        );
      } else {
        setFieldValue(fieldByLabel("Number"), "10");
        setFieldValue(fieldByLabel("Comment"), "Thanks");
      }
      await press("Save turned off");
      expect(writes(host)).toEqual([
        choice === "Answer people" ? "automations.create" : "boosts.save",
      ]);
      expect(host.state.accounts[0].grants).toEqual({});
    },
  );
});

describe("the answers of a rule in the project's knowledge", () => {
  const known = {
    id: "f1",
    topic: "address",
    text: "Main street 1.",
    source: "Owner",
    verifiedAt: 1,
  };
  const profiles = () =>
    [{ projectId: "p1", productName: "Shop", brandVoice: "Calm", facts: [known] }] as never;
  const write = async (host: Host) => {
    await open(host, { projectId: "p1" });
    await newRule("Answer people");
    act(() =>
      Array.from(document.querySelectorAll("label"))
        .find((item) => item.textContent?.startsWith("Only when they write exactly"))
        ?.click(),
    );
    setFieldValue(fieldByLabel("Message"), "price");
    setFieldValue(fieldByLabel("Answer"), "10 euros");
    await press("Add answer");
    setFieldValue(fieldByLabel("Message 2"), "where");
    setFieldValue(fieldByLabel("Answer 2"), "Main street 1.");
  };
  const facts = (host: Host) => host.state.profiles[0].facts.map(({ text }) => text);

  it("are sent with the rule, only the new ones, and never replace what is there", async () => {
    const host = rulesHost({ profiles: profiles() });
    await write(host);
    // Someone adds a fact while the form is open.
    host.state.profiles[0].facts.push({ ...known, id: "f2", text: "Closed on Sunday." });
    host.failing.set("automations.create", "Refused.");
    await press("Save turned off");
    expect(facts(host)).toEqual(["Main street 1.", "Closed on Sunday."]);
    host.failing.clear();
    host.calls.length = 0;
    await press("Save turned off");
    expect(writes(host)).toEqual(["automations.create"]);
    const { profileFacts, answers } = host.calls[0].input as Record<string, { id: string }[]>;
    expect(profileFacts).toEqual([
      { id: expect.any(String), topic: "price", text: "10 euros", source: "Reply rule" },
    ]);
    expect(answers).toEqual([
      { keyword: "price", factId: profileFacts[0].id },
      { keyword: "where", factId: "f1", expectedText: "Main street 1." },
    ]);
    expect(facts(host)).toEqual(["Main street 1.", "Closed on Sunday.", "10 euros"]);
  });

  it("make one rule when the answer of the save got lost", async () => {
    const host = rulesHost({ profiles: profiles() });
    await write(host);
    host.lost.add("automations.create");
    await press("Save turned off");
    host.lost.clear();
    await press("Save turned off");
    expect(host.state.reply).toHaveLength(1);
    expect(facts(host)).toEqual(["Main street 1.", "10 euros"]);
  });

  it("stay out of an older Host, which is not given a replaced profile instead", async () => {
    const host = rulesHost({ profiles: profiles() });
    host.mode.old = true;
    await write(host);
    await press("Save turned off");
    expect(writes(host)).toEqual(["automations.create"]);
    expect(facts(host)).toEqual(["Main street 1."]);
    expect(host.state.reply).toHaveLength(0);
    expect(bodyText()).toContain("Update bycoda on this computer to use this feature.");
  });

  describe("of a saved rule", () => {
    const edit = async () => {
      const host = rulesHost({
        profiles: profiles(),
        reply: [
          replyRule({
            name: "Address",
            replyTo: undefined,
            topics: ["address"],
            answers: [{ keyword: "where", factId: "f1" }],
          }),
        ],
      });
      await open(host);
      await menu("Address", "Edit");
      return host;
    };
    /** Someone changes the knowledge, and the open screen reads it again by the refused save. */
    const meanwhile = async (host: Host, changed: object[]) => {
      host.state.profiles = [{ ...host.state.profiles[0], facts: changed as never }];
      await press("Save");
    };
    const sent = (host: Host) =>
      host.calls.findLast(({ action }) => action === "automations.update")?.input;

    it("keep their fact when only the name changes", async () => {
      const host = await edit();
      setFieldValue(fieldByLabel("Name"), "Where we are");
      await press("Save");
      expect(sent(host)).toMatchObject({
        name: "Where we are",
        answers: [{ keyword: "where", factId: "f1", expectedText: "Main street 1." }],
      });
      expect(sent(host)).not.toHaveProperty("profileFacts");
    });

    it("are not brought back when their fact was deleted, until the person says so", async () => {
      const host = await edit();
      setFieldValue(fieldByLabel("Name"), "Where we are");
      await meanwhile(host, []);
      expect(facts(host)).toEqual([]);
      expect(bodyText()).toContain("This answer was deleted from the project's knowledge.");
      expect(isBlocked(buttonByText("Save"))).toBe(true);
      expect(buttonByText("Use the current text")).toBeUndefined();
      await press("Save this one as new");
      await press("Save");
      const { profileFacts } = sent(host) as { profileFacts: { id: string; text: string }[] };
      expect(profileFacts).toMatchObject([{ text: "Main street 1." }]);
      expect(profileFacts[0].id).not.toBe("f1");
    });

    it("take the text the project has now when the person picks it", async () => {
      const host = await edit();
      await meanwhile(host, [{ ...known, text: "New street 2." }]);
      expect(bodyText()).toContain("The project's knowledge now says: “New street 2.”");
      await press("Use the current text");
      expect(fieldByLabel("Answer").value).toBe("New street 2.");
      await press("Save");
      expect(sent(host)).toMatchObject({
        answers: [{ keyword: "where", factId: "f1", expectedText: "New street 2." }],
      });
      expect(facts(host)).toEqual(["New street 2."]);
    });

    it("become a new fact when the person edits them", async () => {
      const host = await edit();
      setFieldValue(fieldByLabel("Answer"), "Side street 3.");
      await press("Save");
      expect(facts(host)).toEqual(["Main street 1.", "Side street 3."]);
    });
  });
});

describe("what was typed", () => {
  const instructions = () => fieldByLabel("Instructions for AI (optional)").value;
  const type = (text: string) =>
    setFieldValue(fieldByLabel("Instructions for AI (optional)"), text);

  it("is there again after Back and after closing, until the person starts over", async () => {
    await open(rulesHost(), { projectId: "p1" });
    await newRule("Answer people");
    type("Be brief");
    await press("Back");
    await choose("Answer people");
    expect(instructions()).toBe("Be brief");
    expect(bodyText()).toContain("You did not save this last time.");
    await press("Start over");
    expect(instructions()).toBe("");
    expect(bodyText()).not.toContain("You did not save this last time.");
  });

  it("belongs to one rule and one project, and is gone once saved", async () => {
    const host = rulesHost({ reply: [replyRule(), replyRule({ id: "r2", name: "Other" })] });
    await open(host, { projectId: "p1" });
    await menu("Other", "Edit");
    type("Be brief");
    await press("Close");
    await menu("Answer messages on Studio", "Edit");
    expect(instructions()).toBe("");
    await press("Cancel");
    await open(host);
    await menu("Other", "Edit");
    expect(instructions()).toBe("");
    await press("Cancel");
    await open(host, { projectId: "p1" });
    await menu("Other", "Edit");
    expect(instructions()).toBe("Be brief");
    await press("Save");
    expect(host.state.reply[1].instructions).toBe("Be brief");
    await menu("Other", "Edit");
    expect(bodyText()).not.toContain("You did not save this last time.");
  });

  it("does not overwrite a rule that changed meanwhile unless the person says so", async () => {
    const host = rulesHost({ reply: [replyRule(), replyRule({ id: "r2", name: "Other" })] });
    await open(host);
    await menu("Answer messages on Studio", "Edit");
    type("Be brief");
    host.state.reply = host.state.reply.map((rule) => ({
      ...rule,
      instructions: "Be kind",
      version: 2,
    }));
    await press("Save");
    expect(host.state.reply[0].instructions).toBe("Be kind");
    expect(bodyText()).toContain("This rule changed since you opened it.");
    expect(isBlocked(buttonByText("Save"))).toBe(true);
    expect(instructions()).toBe("Be brief");
    await press("Keep mine");
    await press("Save");
    expect(host.state.reply[0].instructions).toBe("Be brief");
  });
});
