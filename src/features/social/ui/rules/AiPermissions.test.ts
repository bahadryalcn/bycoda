// @vitest-environment happy-dom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withQueryClient } from "../../../../../tests/browser/support/queryTest";
import {
  bodyText,
  clickButton,
  fieldByLabel,
  flush,
  mountHost,
  openErrorDetails,
  setFieldValue,
  type MountedHost,
} from "../audience/audienceTestKit";
import type { SocialAccount } from "../../model/social";
import type { SocialScreenProps } from "../shell/screens";
import { rulesHost as stubHost } from "./rulesHostStub";
import { RulesScreen } from "./RulesScreen";
import { account, email, policy } from "./rulesTestKit";

vi.mock("../library/AiSettings", () => ({
  AiSettings: () => createElement("section", { "data-testid": "ai-settings" }),
}));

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

type Host = ReturnType<typeof stubHost>;
type Refusal = (action: string, accountId: unknown) => boolean;
/** The stub plus the Host's own account list, and a refusal for one account only. */
function rulesHost(records: Parameters<typeof stubHost>[0] = {}, refuses: Refusal = () => false) {
  const host = stubHost(records);
  const { request } = host.client;
  host.client.request = (async (action: string, input: Record<string, unknown> = {}) => {
    if (action === "accounts.list") return structuredClone(host.state.accounts);
    if (refuses(action, input.accountId)) throw new Error("Another write is running.");
    return await request(action, input);
  }) as typeof request;
  return host;
}
const settle = async () => {
  for (let round = 0; round < 4; round += 1) await flush();
};
async function open(host: Host, accountId?: string, props: Partial<SocialScreenProps> = {}) {
  mounted.render(
    createElement(Screen, {
      client: host.client,
      machineId: "local",
      projects,
      shellState: { hostOnline: true, unreachable: false, aiStopped: false, sendingOn: true },
      active: true,
      target: { view: "ai", accountId },
      onNavigate,
      ...props,
    }),
  );
  await settle();
}
// The rows of settings name their control, so its own label is not visible.
const control = <T extends HTMLElement = HTMLButtonElement>(label: string) => {
  // A select names itself together with its value, for example "Publish posts: Mixed".
  const found =
    document.querySelector<T>(`input[aria-label="${label}"]`) ??
    document.querySelector<T>(`button[aria-haspopup="listbox"][aria-label^="${label}"]`);
  if (!found) throw new Error(`No control "${label}"`);
  return found;
};
const selectedLabel = (label: string) => control(label).textContent?.trim() ?? "";
const options = () => Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
const optionLabels = (label: string) => {
  act(() => control(label).click());
  return options().map((item) => item.textContent?.trim());
};
const pick = async (label: string, option: string) => {
  act(() => control(label).click());
  const found = options().find((item) => item.textContent?.trim() === option);
  if (!found) throw new Error(`No option "${option}"`);
  act(() => found.click());
  await settle();
};
const calls = (host: Host, action: string) =>
  host.calls.filter((call) => call.action === action).map((call) => call.input);

describe("levels", () => {
  it("sets every account at once and gives the project what the level needs", async () => {
    const host = rulesHost({
      accounts: [account(), account({ id: "a2", name: "Second", grants: { p1: ["read"] } })],
      levels: { a1: policy("a1", "approve"), a2: policy("a2", "suggest") },
    });
    await open(host);
    expect(selectedLabel("Publish posts")).toBe("Mixed");
    await pick("Publish posts", "By itself");
    expect(calls(host, "accounts.grants")).toEqual([
      { accountId: "a2", projectId: "p1", permissions: ["read", "draft", "publish"] },
    ]);
    expect(calls(host, "autonomy.set")).toEqual(
      ["a1", "a2"].map((accountId) => ({
        accountId,
        policy: { levels: { publish: "autonomous" } },
        confirm: "ENABLE_AUTONOMY",
      })),
    );
    expect(selectedLabel("Publish posts")).toBe("By itself");
    expect(bodyText()).toContain("Saved. Its project may now do this on Second.");
    // The other levels were not touched.
    expect(host.state.levels.a1?.levels.reply).toBe("approve");
  });

  it("names the account whose change was refused and shows what is stored", async () => {
    const host = rulesHost({ levels: { a1: policy("a1", "suggest") } });
    host.failing.set("autonomy.set", "Another write is running.");
    await open(host);
    await pick("Publish posts", "Asks me");
    expect(bodyText()).toContain("Studio");
    expect(openErrorDetails()).toContain("Another write is running.");
    expect(selectedLabel("Publish posts")).toBe("Only prepares");
  });

  it("offers email accounts the email level alone, without a review that does not exist", async () => {
    const host = rulesHost({
      accounts: [],
      emails: [email()],
      levels: { m1: policy("m1", "suggest") },
    });
    await open(host);
    expect(optionLabels("Send email")).toEqual(["Only prepares", "By itself"]);
    expect(bodyText()).not.toContain("Publish posts");
  });

  it("says that a level works for nobody until a project may do it, and solves it", async () => {
    const host = rulesHost({
      accounts: [account({ grants: { p1: ["read", "draft", "reply", "message", "comment"] } })],
      levels: { a1: policy("a1", "autonomous") },
    });
    await open(host);
    expect(bodyText()).toContain("No project may do this on Studio yet.");
    clickButton("Allow it");
    await settle();
    expect(host.state.accounts[0].grants.p1).toContain("publish");
    expect(bodyText()).not.toContain("No project may do this");
  });

  it("gives no access and keeps the level when lowering it fails", async () => {
    const host = rulesHost(
      {
        accounts: [account({ grants: { p1: ["read", "draft"] } })],
        levels: { a1: policy("a1", "autonomous") },
      },
      (action) => action === "autonomy.set",
    );
    await open(host);
    await pick("Answer people", "Asks me");
    // With this access the project could answer at once, since the level is still "By itself".
    expect(calls(host, "accounts.grants")).toEqual([]);
    expect(selectedLabel("Answer people")).toBe("By itself");
    expect(bodyText()).toContain("Not saved for Studio.");
  });

  it("allows it on each account at that account's own level", async () => {
    const reads = { p1: ["read"] } as SocialAccount["grants"];
    const host = rulesHost({
      accounts: [account({ grants: reads }), account({ id: "a2", name: "Second", grants: reads })],
      levels: { a1: policy("a1", "autonomous"), a2: policy("a2", "approve") },
    });
    await open(host);
    clickButton("Allow it");
    await settle();
    expect(host.state.accounts.map((item) => item.grants.p1)).toEqual([
      ["read", "draft", "publish"],
      ["read", "draft", "publish"],
    ]);
    expect(calls(host, "autonomy.set")).toEqual([]);
    expect(host.state.levels.a2?.levels.publish).toBe("approve");
  });

  it("asks which project gets the access when several use the account", async () => {
    const host = rulesHost({
      accounts: [account({ grants: { p1: ["read"], p2: ["read", "draft"] } })],
      levels: { a1: policy("a1", "suggest") },
    });
    await open(host);
    await pick("Publish posts", "By itself");
    // Nothing is written before the choice, and the choice names account, project and permission.
    expect(host.calls).toEqual([]);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    for (const text of ["Studio", "Shop", "Prepare drafts, Publish", "Blog", "Adds: Publish"])
      expect(dialog.textContent).toContain(text);
    act(() => dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1].click());
    clickButton("Save");
    await settle();
    expect(host.state.accounts[0].grants).toEqual({
      p1: ["read"],
      p2: ["read", "draft", "publish"],
    });
    expect(selectedLabel("Publish posts")).toBe("By itself");
  });

  it("does not bring back a permission that was taken away elsewhere", async () => {
    const host = rulesHost({
      accounts: [account({ grants: { p1: ["read", "draft", "message"] } })],
      levels: { a1: policy("a1", "suggest") },
    });
    await open(host);
    host.state.accounts = [account({ grants: { p1: ["read", "draft"] } })];
    await pick("Publish posts", "By itself");
    expect(host.state.accounts[0].grants.p1).toEqual(["read", "draft", "publish"]);
  });
});

describe("limits and working hours", () => {
  it("shows a limit only beside By itself and changes only that one", async () => {
    const stored = policy("a1", "approve", { limits: { publish: 5, reply: 40 } });
    stored.levels.publish = "autonomous";
    const host = rulesHost({ levels: { a1: stored } });
    await open(host);
    expect(() => control("Answer people: most a day")).toThrow();
    const field = control<HTMLInputElement>("Publish posts: most a day");
    expect(field.value).toBe("5");
    act(() => field.focus());
    setFieldValue(field, "8");
    act(() => field.blur());
    await settle();
    expect(calls(host, "autonomy.set")).toEqual([
      { accountId: "a1", policy: { limits: { publish: 8 } }, confirm: "ENABLE_AUTONOMY" },
    ]);
    // The limit of a level that is not "By itself" is hidden, and stays as it was.
    expect(host.state.levels.a1?.limits).toEqual({ publish: 8, reply: 40 });
  });

  it("offers working hours only while AI acts by itself somewhere", async () => {
    const host = rulesHost({ levels: { a1: policy("a1", "approve") } });
    await open(host);
    expect(bodyText()).not.toContain("Only during working hours");
    await pick("Publish posts", "By itself");
    const hours = document.querySelector<HTMLElement>(
      '[role="switch"][aria-label="Only during working hours"]',
    )!;
    act(() => hours.click());
    await settle();
    expect(host.state.levels.a1?.workingHours).toMatchObject({
      days: [1, 2, 3, 4, 5],
      start: "09:00",
      end: "17:00",
    });
    act(() => hours.click());
    await settle();
    expect(calls(host, "autonomy.set").pop()).toMatchObject({ policy: { workingHours: null } });
  });

  const two = (refuses: Refusal) => {
    const levels = (id: string) => policy(id, "autonomous", { limits: { publish: 5 } });
    const host = rulesHost(
      {
        accounts: [account(), account({ id: "a2", name: "Second" })],
        levels: { a1: levels("a1"), a2: levels("a2") },
      },
      refuses,
    );
    return host;
  };

  it("shows each account's stored limit when one of them was not saved", async () => {
    const host = two((action, id) => action === "autonomy.set" && id === "a2");
    await open(host);
    const field = control<HTMLInputElement>("Publish posts: most a day");
    act(() => field.focus());
    setFieldValue(field, "8");
    act(() => field.blur());
    await settle();
    expect(bodyText()).toContain("Not saved for Second. The other accounts are saved.");
    expect(bodyText()).toContain("Studio: 8 a day · Second: 5 a day");
    expect(control<HTMLInputElement>("Publish posts: most a day").value).toBe("");
  });

  it("puts the stored limit back when nothing was saved", async () => {
    const host = two((action) => action === "autonomy.set");
    await open(host);
    const field = control<HTMLInputElement>("Publish posts: most a day");
    act(() => field.focus());
    setFieldValue(field, "8");
    act(() => field.blur());
    await settle();
    expect(bodyText()).toContain("Not saved for Studio, Second. Try again.");
    expect(control<HTMLInputElement>("Publish posts: most a day").value).toBe("5");
  });

  it("shows each account's stored hours when one failed, and tries only that one again", async () => {
    let broken = true;
    const host = two((action, id) => broken && action === "autonomy.set" && id === "a2");
    const hours = { timeZone: "UTC", days: [0, 1, 2, 3, 4, 5, 6], start: "09:00", end: "17:00" };
    for (const id of ["a1", "a2"])
      host.state.levels = {
        ...host.state.levels,
        [id]: { ...host.state.levels[id]!, workingHours: hours },
      };
    await open(host);
    act(() =>
      document
        .querySelector<HTMLElement>('[role="switch"][aria-label="Only during working hours"]')!
        .click(),
    );
    await settle();
    expect(bodyText()).toContain("Not saved for Second. The other accounts are saved.");
    expect(bodyText()).toMatch(/Studio: at any time · Second: .*(UTC)/);
    broken = false;
    host.calls.length = 0;
    clickButton("Try again");
    await settle();
    expect(calls(host, "autonomy.set")).toEqual([
      { accountId: "a2", policy: { workingHours: null }, confirm: "ENABLE_AUTONOMY" },
    ]);
    expect(bodyText()).not.toContain("Not saved for");
  });
});

describe("who can use an account", () => {
  it("changes the assistant's access against the version on screen", async () => {
    const host = rulesHost({
      accounts: [
        account({ assistantGrant: { permissions: ["read"], version: 7, updatedAt: 1 } as never }),
      ],
      levels: { a1: policy("a1", "suggest") },
    });
    host.failing.set("accounts.assistantGrant", "The access changed.");
    await open(host, "a1");
    expect(selectedLabel("The assistant")).toBe("Reads");
    await pick("The assistant", "Reads and prepares drafts");
    expect(calls(host, "accounts.assistantGrant")).toEqual([
      { accountId: "a1", permissions: ["read", "draft"], expectedVersion: 7 },
    ]);
    expect(bodyText()).toContain("The assistant's access was not saved.");
    expect(selectedLabel("The assistant")).toBe("Reads");
  });

  it("says that access which is still being ended does not work", async () => {
    const host = rulesHost({
      accounts: [account({ assistantGrantPending: { permissions: [] } as never })],
      levels: { a1: policy("a1", "suggest") },
    });
    await open(host, "a1");
    expect(bodyText()).toContain(
      "The assistant has no access until voice chat on the other device ends it.",
    );
    expect(selectedLabel("The assistant")).toBe("No access");
  });

  it("adds and removes one permission of one project", async () => {
    const host = rulesHost({
      accounts: [account({ grants: { p1: ["read"], p2: ["read", "draft"] } })],
      levels: { a1: policy("a1", "suggest") },
    });
    await open(host, "a1");
    act(() => fieldByLabel("Publish").click());
    await settle();
    act(() => fieldByLabel("Read").click());
    await settle();
    expect(calls(host, "accounts.grants")).toEqual([
      { accountId: "a1", projectId: "p1", permissions: ["read", "publish"] },
      { accountId: "a1", projectId: "p1", permissions: ["publish"] },
    ]);
    expect(host.state.accounts[0].grants.p2).toEqual(["read", "draft"]);
  });

  it("changes only the ticked permission when the access changed elsewhere meanwhile", async () => {
    const host = rulesHost({
      accounts: [account({ grants: { p1: ["read", "draft", "reply"] } })],
      levels: { a1: policy("a1", "suggest") },
    });
    await open(host, "a1");
    // Another device took "reply" away: ticking something else here must not bring it back.
    host.state.accounts = [account({ grants: { p1: ["read", "draft"] } })];
    act(() => fieldByLabel("Publish").click());
    await settle();
    expect(host.state.accounts[0].grants.p1).toEqual(["read", "draft", "publish"]);
    // It added "comment": clearing something else here must not take it away.
    host.state.accounts = [account({ grants: { p1: ["read", "draft", "publish", "comment"] } })];
    act(() => fieldByLabel("Publish").click());
    await settle();
    expect(host.state.accounts[0].grants.p1).toEqual(["read", "draft", "comment"]);
  });

  it("tells a Host that knows the call only what was ticked", async () => {
    const host = rulesHost({
      accounts: [account({ grants: { p1: ["read"] } })],
      levels: { a1: policy("a1", "suggest") },
    });
    const { request } = host.client;
    const sent: unknown[] = [];
    host.client.request = (async (action: string, input: Record<string, unknown> = {}) => {
      if (action !== "accounts.changeAccess") return await request(action, input);
      sent.push(input);
      host.state.accounts = [account({ grants: { p1: ["read", "publish"] } })];
      return { account: host.state.accounts[0], policy: policy("a1", "suggest"), changed: true };
    }) as typeof request;
    await open(host, "a1");
    act(() => fieldByLabel("Publish").click());
    await settle();
    expect(sent).toEqual([{ accountId: "a1", projectId: "p1", add: ["publish"] }]);
    expect(host.calls).toEqual([]);
    expect((fieldByLabel("Publish") as HTMLInputElement).checked).toBe(true);
  });

  it("shows the stored access again when a save is refused", async () => {
    const host = rulesHost(
      {
        accounts: [account({ grants: { p1: ["read", "reply"] } })],
        levels: { a1: policy("a1", "suggest") },
      },
      (action) => action === "accounts.grants",
    );
    await open(host, "a1");
    host.state.accounts = [account({ grants: { p1: ["read"] } })];
    act(() => fieldByLabel("Publish").click());
    await settle();
    expect(bodyText()).toContain("The project's access was not saved. Try again.");
    for (const label of ["Publish", "Answer"])
      expect((fieldByLabel(label) as HTMLInputElement).checked, label).toBe(false);
  });
});

it("is never blank: without an account it asks for one, after a failed read it says so", async () => {
  await open(rulesHost({ accounts: [], lists: [] }));
  clickButton("Connect account");
  expect(onNavigate).toHaveBeenCalledWith("accounts", { connect: true });
  expect(document.querySelector('[data-testid="ai-settings"]')).not.toBeNull();
  mounted.unmount();
  mounted = mountHost();
  const host = rulesHost();
  host.failing.set("snapshot", "Offline.");
  await open(host);
  expect(bodyText()).toContain("The rules could not be read.");
  expect(bodyText()).not.toContain("Connect an account first");
});
