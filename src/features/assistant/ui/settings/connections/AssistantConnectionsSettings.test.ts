// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ host: vi.fn(), open: vi.fn(async (_url: string) => {}) }));
vi.mock("../../../../connections/public/hostFeatureClient", () => ({
  hostToolRequest: mocks.host,
}));
vi.mock("../../../../../platform/tauri/openExternal", () => ({
  openExternal: mocks.open,
  isExternalUrl: () => true,
}));
import { chooseSelect, selectTrigger } from "../../../../../shared/ui/Select.test-support";
import { AssistantConnectionsSettings } from "./AssistantConnectionsSettings";

const ID = "3b241101-e2bb-4255-8caf-4136c566a962";
const NEW_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const account = (patch: Record<string, unknown> = {}) => ({
  id: ID,
  address: "ada@gmail.com",
  provider: "gmail",
  mail: true,
  calendar: "ics",
  timeZone: "Europe/Istanbul",
  credentialSaved: true,
  ...patch,
});
const home = (patch: Record<string, unknown> = {}) => ({
  configured: false,
  tokenSaved: false,
  permissionMode: "ask",
  warnings: [],
  version: 0,
  ...patch,
});
const savedHome = home({
  configured: true,
  tokenSaved: true,
  baseUrl: "http://ha.example.com",
  origin: "http://ha.example.com",
  warnings: ["insecure_public_http"],
});

type Handler = (params: any) => unknown;
let handlers: Record<string, Handler>;
let calls: { method: string; params: any; environmentId: unknown }[];
let root: Root | undefined;
let container: HTMLDivElement;
const openProviders = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls = [];
  handlers = {
    "personal.accounts": () => ({
      accounts: [],
      signIn: { google: false, microsoft: false },
    }),
    "smartHome.status": () => home(),
    "webResearch.status": () => ({
      providers: { openai: true, xai: false },
      configured: true,
      order: ["openai", "xai"],
    }),
  };
  mocks.host.mockImplementation(
    async (_cwd, _capability, method, params, _target, environmentId) => {
      calls.push({ method, params, environmentId });
      return handlers[method](params);
    },
  );
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function render() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      createElement(AssistantConnectionsSettings, {
        environmentId: "host-1",
        onOpenProviders: openProviders,
      }),
    ),
  );
}
const text = () => document.body.textContent ?? "";
const buttons = (label: string) =>
  [...document.querySelectorAll("button")].filter(
    (item) => item.getAttribute("aria-label") === label || item.textContent === label,
  );
const click = (label: string, last = false) =>
  act(async () => {
    const found = buttons(label);
    expect(found.length, label).toBeGreaterThan(0);
    found[last ? found.length - 1 : 0].click();
  });
const field = (label: string) => {
  const owner = [...document.querySelectorAll("label")].find((item) => item.textContent === label);
  const input = owner && document.getElementById(owner.htmlFor);
  expect(input, label).toBeTruthy();
  return input as HTMLInputElement;
};
const type = (label: string, value: string) =>
  act(async () => {
    const input = field(label);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const sent = (method: string, op?: string) =>
  calls.filter((call) => call.method === method && (!op || call.params.op === op));

it("says a missing connection needs a Host update while the others keep working", async () => {
  handlers["personal.accounts"] = () => {
    throw new Error("Update bycoda Host on the selected computer to use this feature.");
  };
  await render();
  expect(text()).toContain("Update bycoda Host on this computer to use this feature.");
  expect(buttons("Add account")).toHaveLength(0);
  expect(buttons("Connect")).toHaveLength(1);
  expect(text()).toContain("OpenAI answers.");
  expect(calls.every((call) => call.environmentId === "host-1")).toBe(true);
});

it("shows which half of a tested account failed", async () => {
  handlers["personal.accounts"] = ({ op }) => ({
    accounts: [account()],
    signIn: { google: false, microsoft: false },
    ...(op === "test"
      ? { tested: false, failure: { stage: "calendar", code: "discovery_failed" } }
      : {}),
  });
  await render();
  expect(text()).toContain("Calendar (read only)");
  await click("Test ada@gmail.com");
  expect(text()).toContain("Mail works");
  expect(text()).toContain("Calendar failed");
  expect(text()).toContain("No calendar was found for this account.");
});

it("keeps the form with nothing saved after a refused password and clears it once saved", async () => {
  let accepted = false;
  handlers["personal.accounts"] = ({ op }) => ({
    accounts: accepted ? [account({ calendar: undefined })] : [],
    signIn: { google: false, microsoft: false },
    ...(op === "add"
      ? accepted
        ? { tested: true }
        : { tested: false, failure: { stage: "mail_read", code: "wrong_credentials" } }
      : {}),
  });
  await render();
  await click("Add account");
  await type("Email address", "ada@gmail.com");
  await type("App password", "secret-value");
  await click("Save and test connection");
  expect(text()).toContain("The address or app password was not accepted. Nothing was saved.");
  expect(field("App password").type).toBe("password");
  accepted = true;
  await click("Save and test connection");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(text()).toContain("Mail works");
  expect(document.documentElement.outerHTML).not.toContain("secret-value");
  expect(sent("personal.accounts", "add")[1].params.account).toMatchObject({
    address: "ada@gmail.com",
    appPassword: "secret-value",
  });
});

it("drops a typed password when the provider changes", async () => {
  await render();
  await click("Add account");
  await type("App password", "secret-value");
  await chooseSelect(selectTrigger(document.querySelector('[role="dialog"]')!), /iCloud/);
  expect(field("App password").value).toBe("");
});

it("signs an expired account in again through the browser on the same entry", async () => {
  vi.useFakeTimers();
  let connected = false;
  handlers["personal.accounts"] = ({ op }) => {
    if (op === "oauth.start")
      return { oauth: { id: NEW_ID, state: "pending", url: "https://accounts.example/sign-in" } };
    return {
      accounts: [
        account({
          calendar: "caldav",
          browserSignIn: true,
          ...(connected ? {} : { needsSignIn: true, credentialSaved: false }),
        }),
      ],
      signIn: { google: true, microsoft: false },
      ...(op === "oauth.status"
        ? { oauth: { id: NEW_ID, state: connected ? "connected" : "pending" } }
        : {}),
    };
  };
  await render();
  expect(text()).toContain("Sign-in expired");
  await click("Sign in again");
  await click("Sign in with Google");
  expect(mocks.open).toHaveBeenCalledWith("https://accounts.example/sign-in");
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(text()).toContain("Finish signing in in your browser…");
  connected = true;
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(sent("personal.accounts", "oauth.start")[0].params).toMatchObject({
    accountId: ID,
    services: ["mail", "calendar"],
  });
  expect(sent("personal.accounts", "remove")).toHaveLength(0);
  expect(text()).not.toContain("Sign-in expired");
  expect(text()).toContain("Calendar works");
  expect(sent("personal.accounts", "oauth.cancel")).toHaveLength(0);
});

const PAGE = "https://microsoft.com/devicelogin";
const mailCode = { id: NEW_ID, state: "pending", url: PAGE, userCode: "MAIL-1", service: "mail" };
const calendarCode = { ...mailCode, userCode: "CAL-2", service: "calendar" };
const outlook = (patch: Record<string, unknown> = {}) =>
  account({
    id: NEW_ID,
    provider: "outlook",
    address: "ada@outlook.com",
    calendar: undefined,
    browserSignIn: true,
    ...patch,
  });
/** A Microsoft sign-in for both services whose next status and saved accounts a test sets. */
async function startOutlook() {
  vi.useFakeTimers();
  const host = {
    status: mailCode as Record<string, unknown>,
    cancelled: undefined as Record<string, unknown> | undefined,
    accounts: [] as unknown[],
  };
  handlers["personal.accounts"] = ({ op }) => {
    if (op === "oauth.start") return { oauth: mailCode };
    const oauth =
      op === "oauth.status" ? host.status : op === "oauth.cancel" ? host.cancelled : undefined;
    return {
      accounts: host.accounts,
      signIn: { google: false, microsoft: true },
      ...(oauth ? { oauth } : {}),
    };
  };
  await render();
  await click("Add account");
  await chooseSelect(selectTrigger(document.querySelector('[role="dialog"]')!), /Outlook/);
  expect(document.querySelectorAll('[role="dialog"] [role="switch"]')).toHaveLength(2);
  await click("Sign in with Microsoft");
  return host;
}
const poll = () => act(async () => vi.advanceTimersByTimeAsync(2000));
const announced = () =>
  [...document.querySelectorAll('[role="dialog"] [role="status"]')]
    .map((item) => item.textContent)
    .join("|");

it("shows each Microsoft code with its service and announces the second one", async () => {
  const host = await startOutlook();
  const start = sent("personal.accounts", "oauth.start")[0].params;
  expect(start.services).toEqual(["mail", "calendar"]);
  expect(start).not.toHaveProperty("accountId");
  expect(announced()).toContain("Code 1 of 2: Mail MAIL-1");

  host.status = { id: NEW_ID, state: "pending" };
  await poll();
  expect(text()).toContain("Preparing the next code…");
  expect(text()).not.toContain("MAIL-1");

  host.status = calendarCode;
  await poll();
  expect(text()).not.toContain("MAIL-1");
  expect(announced()).toContain(
    "Mail is connected. Enter the new code for the calendar. Code 2 of 2: Calendar CAL-2",
  );
  // The browser opens by itself only once; the second page waits for the owner.
  expect(mocks.open).toHaveBeenCalledTimes(1);
  await click("Open sign-in page");
  expect(mocks.open).toHaveBeenCalledTimes(2);

  host.accounts = [outlook({ calendar: "caldav" })];
  host.status = { id: NEW_ID, state: "connected" };
  await poll();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(text()).toContain("Mail works");
  expect(text()).toContain("Calendar works");
  expect(text()).not.toContain("is not connected");
});

it("keeps a partly connected account, says what is missing and connects only that", async () => {
  const host = await startOutlook();
  host.accounts = [outlook()];
  host.status = {
    id: NEW_ID,
    state: "connected",
    code: "different_account",
    service: "calendar",
  };
  await poll();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(text()).toContain("Mail works");
  expect(text()).toContain("Calendar is not connected. That was a different account.");

  await click("Connect calendar");
  expect(document.querySelectorAll('[role="dialog"] [role="switch"]')).toHaveLength(0);
  await click("Sign in with Microsoft");
  expect(sent("personal.accounts", "oauth.start")[1].params).toMatchObject({
    accountId: NEW_ID,
    services: ["calendar"],
  });
  host.accounts = [outlook({ calendar: "caldav" })];
  host.status = { id: ID, state: "connected" };
  await poll();
  expect(text()).not.toContain("Calendar is not connected.");
  expect(text()).toContain("Calendar works");
  expect(buttons("Connect calendar")).toHaveLength(0);
  expect(sent("personal.accounts", "remove")).toHaveLength(0);
});

it("offers the missing service whenever the settings open, but not for an app password", async () => {
  vi.useFakeTimers();
  let done = false;
  handlers["personal.accounts"] = ({ op }) =>
    op === "oauth.start"
      ? { oauth: { id: NEW_ID, state: "pending", url: "https://accounts.example/sign-in" } }
      : {
          accounts: [
            account({ mail: done, calendar: "caldav", browserSignIn: true }),
            account({ id: NEW_ID, address: "password@gmail.com", calendar: undefined }),
          ],
          signIn: { google: true, microsoft: true },
          ...(op === "oauth.status" ? { oauth: { id: NEW_ID, state: "connected" } } : {}),
        };
  await render();
  expect(buttons("Connect calendar")).toHaveLength(0);
  await click("Connect mail");
  await click("Sign in with Google");
  expect(sent("personal.accounts", "oauth.start")[0].params).toMatchObject({
    provider: "google",
    accountId: ID,
    services: ["mail"],
  });
  done = true;
  await poll();
  expect(text()).toContain("Mail works");
  // The calendar was not part of this sign-in, so nothing is claimed about it.
  expect(text()).not.toContain("Calendar works");
  expect(buttons("Connect mail")).toHaveLength(0);
});

it("replaces the old entry when a new app password was saved", async () => {
  let accounts = [account({ calendar: undefined })];
  handlers["personal.accounts"] = ({ op, id }) => {
    if (op === "add") accounts = [...accounts, account({ id: NEW_ID, calendar: undefined })];
    if (op === "remove") accounts = accounts.filter((item) => item.id !== id);
    return {
      accounts,
      signIn: { google: true, microsoft: false },
      ...(op === "add" ? { tested: true } : {}),
      ...(op === "test"
        ? { tested: false, failure: { stage: "mail_read", code: "wrong_credentials" } }
        : {}),
    };
  };
  await render();
  await click("Test ada@gmail.com");
  await click("Sign in again");
  await type("App password", "new-secret");
  await click("Save and test connection");
  expect(sent("personal.accounts", "remove").map((call) => call.params.id)).toEqual([ID]);
  expect(buttons("Remove ada@gmail.com")).toHaveLength(1);
});

it.each(["Cancel", "Close"])(
  "reports the kept service after %s at the second code",
  async (how) => {
    const host = await startOutlook();
    host.status = calendarCode;
    await poll();
    host.accounts = [outlook()];
    host.cancelled = { id: NEW_ID, state: "connected", code: "cancelled", service: "calendar" };
    await click(how, true);
    expect(sent("personal.accounts", "oauth.cancel")).toHaveLength(1);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(text()).toContain("Calendar is not connected. Sign-in was cancelled.");
  },
);

it("returns to the form when nothing was connected before the cancel", async () => {
  await startOutlook();
  await click("Cancel");
  expect(buttons("Sign in with Microsoft")).toHaveLength(1);
  expect(text()).not.toContain("is not connected");
});

it.each([
  ["failed", "admin_consent_required", "administrator has to approve this access first."],
  ["expired", "sign_in_expired", "The sign-in request expired. Start sign-in again."],
])("explains a sign-in that %s and connects nothing", async (state, code, message) => {
  const host = await startOutlook();
  host.status = { id: NEW_ID, state, code };
  await poll();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(message);
  expect(buttons("Sign in with Microsoft")).toHaveLength(1);
});

it("says what signing in again left out and asks only for that service", async () => {
  vi.useFakeTimers();
  const old = outlook({ id: ID, calendar: "caldav", needsSignIn: true, credentialSaved: false });
  handlers["personal.accounts"] = ({ op }) =>
    op === "oauth.start"
      ? { oauth: mailCode }
      : {
          accounts: [old],
          signIn: { google: false, microsoft: true },
          ...(op === "oauth.status"
            ? {
                oauth: { id: NEW_ID, state: "connected", code: "unavailable", service: "calendar" },
              }
            : {}),
        };
  await render();
  await click("Sign in again");
  await click("Sign in with Microsoft");
  await poll();
  expect(sent("personal.accounts", "remove")).toHaveLength(0);
  expect(text()).toContain("Calendar is not connected. The server did not answer.");
  await click("Connect calendar");
  await click("Sign in with Microsoft");
  expect(sent("personal.accounts", "oauth.start")[1].params).toMatchObject({
    accountId: ID,
    services: ["calendar"],
  });
});

it("shows an Outlook calendar as writable and offers only removal for an unreadable account", async () => {
  handlers["personal.accounts"] = () => ({
    accounts: [
      account({ provider: "outlook", address: "ada@outlook.com", calendar: "caldav" }),
      account({
        id: NEW_ID,
        address: "unavailable@account.invalid",
        provider: "custom",
        mail: false,
        calendar: undefined,
        credentialSaved: false,
        needsSignIn: true,
      }),
    ],
    signIn: { google: true, microsoft: true },
  });
  await render();
  expect(text()).not.toContain("Calendar (read only)");
  expect(text()).not.toContain("account.invalid");
  expect(text()).toContain("This saved account can no longer be read.");
  expect(buttons("Test ada@outlook.com")).toHaveLength(1);
  expect(buttons("Test")).toHaveLength(1);
  expect(buttons("Remove Unavailable")).toHaveLength(1);
});

it("says one sentence instead of raw data when a reply cannot be read", async () => {
  handlers["smartHome.status"] = () => ({ unexpected: true });
  await render();
  expect(text()).toContain("The Host returned a reply this app cannot read.");
  expect(text()).not.toContain("invalid_type");
});

it("cancels the Host's pending sign-in when the dialog goes away", async () => {
  handlers["personal.accounts"] = ({ op }) =>
    op === "oauth.start"
      ? { oauth: { id: NEW_ID, state: "pending", url: "https://accounts.example/sign-in" } }
      : { accounts: [], signIn: { google: true, microsoft: false } };
  await render();
  await click("Add account");
  await click("Sign in with Google");
  await act(async () => root!.unmount());
  root = undefined;
  expect(sent("personal.accounts", "oauth.cancel")[0].params.id).toBe(NEW_ID);
});

it("removes an account only after confirmation", async () => {
  handlers["personal.accounts"] = ({ op }) => ({
    accounts: op === "remove" ? [] : [account()],
    signIn: { google: false, microsoft: false },
  });
  await render();
  await click("Remove ada@gmail.com");
  expect(sent("personal.accounts", "remove")).toHaveLength(0);
  await click("Remove");
  expect(sent("personal.accounts", "remove")).toHaveLength(1);
  expect(text()).not.toContain("ada@gmail.com");
});

it("saves Home Assistant only after its test passes and asks another server for its own token", async () => {
  handlers["smartHome.status"] = () => savedHome;
  handlers["smartHome.test"] = () => ({
    ok: false,
    reachable: true,
    authenticated: false,
    warnings: [],
    errorCode: "unauthorized",
  });
  await render();
  expect(text()).toContain("This address uses plain http outside your home network");
  await click("Edit");
  await type("Address", "http://other.example.com");
  await click("Save and test connection");
  expect(text()).toContain("Enter the access token.");
  expect(sent("smartHome.test")).toHaveLength(0);
  await type("Access token", "token-value");
  await click("Save and test connection");
  expect(sent("smartHome.test")[0].params).toEqual({
    baseUrl: "http://other.example.com",
    token: "token-value",
  });
  expect(sent("smartHome.save")).toHaveLength(0);
  expect(text()).toContain("Home Assistant did not accept the access token. Nothing was saved.");
});

const device = (entityId: string, name: string, patch: Record<string, unknown> = {}) => ({
  entityId,
  domain: "switch",
  name,
  marked: false,
  changed: false,
  fingerprint: "a".repeat(64),
  ...patch,
});
const toggle = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="switch"], input[type="checkbox"]')].find(
    (item) =>
      item.getAttribute("aria-label") === name ||
      item.closest("label, [role=listitem]")?.textContent?.startsWith(name),
  )!;

it("marks the device the owner saw and reloads when it changed meanwhile", async () => {
  let lamp = device("switch.lamp", "Desk lamp", { area: "Study" });
  let reason: string | undefined = "changed";
  handlers["smartHome.status"] = () => savedHome;
  handlers["smartHome.everyday"] = ({ op, everyday }) => {
    if (op === "list")
      return {
        op,
        entities: [
          lamp,
          device("switch.gate", "Front gate", { blockedReason: "barrier_cue" }),
          device("switch.fan", "Fan", { changed: true }),
        ],
        truncated: false,
        areasAvailable: true,
      };
    if (reason) lamp = { ...lamp, fingerprint: "b".repeat(64) };
    else lamp = { ...lamp, marked: everyday };
    return { op, ok: !reason, entity: lamp, ...(reason ? { reason } : {}) };
  };
  await render();
  await click("Choose devices");
  expect(text()).toContain("Looks like a door, gate, garage, lock or alarm, so it always asks");
  expect(text()).toContain("Changed since you marked it, so it asks again");
  await act(async () => toggle("Front gate").click());
  expect(sent("smartHome.everyday", "set")).toHaveLength(0);

  await act(async () => toggle("Desk lamp").click());
  expect(text()).toContain("Desk lamp changed in Home Assistant. Check it and mark it again.");
  expect(sent("smartHome.everyday", "list")).toHaveLength(2);

  reason = undefined;
  await act(async () => toggle("Desk lamp").click());
  expect(sent("smartHome.everyday", "set").map((call) => call.params)).toEqual([
    { op: "set", entityId: "switch.lamp", everyday: true, fingerprint: "a".repeat(64) },
    { op: "set", entityId: "switch.lamp", everyday: true, fingerprint: "b".repeat(64) },
  ]);
  expect(text()).not.toContain("Desk lamp changed");
  expect(toggle("Desk lamp").getAttribute("aria-checked")).toBe("true");
});

it("finds everyday devices by area", async () => {
  handlers["smartHome.status"] = () => savedHome;
  handlers["smartHome.everyday"] = () => ({
    op: "list",
    entities: [
      device("switch.lamp", "Desk lamp", { area: "Study" }),
      device("switch.fan", "Fan", { area: "Kitchen" }),
    ],
    truncated: false,
    areasAvailable: false,
  });
  await render();
  await click("Choose devices");
  expect(text()).toContain("Home Assistant did not return its areas.");
  await act(async () => {
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Search devices"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "KITCH");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(document.querySelectorAll('[role="listitem"] [role="switch"]')).toHaveLength(1);
  expect(toggle("Fan")).toBeTruthy();
});

it("explains why no provider can search the web and links to the sign-ins", async () => {
  handlers["webResearch.status"] = () => ({
    providers: { openai: false, xai: false },
    configured: false,
    order: ["openai", "xai"],
    issues: { openai: "sign_in_expired" },
  });
  await render();
  expect(text()).toContain("OpenAI: Sign-in expired · xAI: Not signed in");
  await click("Open settings");
  expect(openProviders).toHaveBeenCalledOnce();
});
