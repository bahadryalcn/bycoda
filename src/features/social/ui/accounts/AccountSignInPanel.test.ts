// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { accountCapabilities } from "../../../../integrations/social/capabilities";
import type { Capability, SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { AccountSignInPanel } from "./AccountSignInPanel";

const openExternal = vi.hoisted(() => vi.fn(async (_url: string) => undefined));
vi.mock("../../../../platform/tauri/openExternal", () => ({ openExternal }));
vi.mock("./platform/TelegramChannelConnect", () => ({
  TelegramChannelConnect: () => createElement("div", { "data-testid": "telegram-connect" }),
}));

let element: HTMLDivElement, root: Root;

beforeEach(() => {
  openExternal.mockClear();
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  element.remove();
});

const account = (patch: Partial<SocialAccount> = {}): SocialAccount =>
  ({
    id: "a1",
    platform: "x",
    platformId: "",
    name: "Studio",
    accountType: "member",
    connection: "oauth",
    xApiProduct: "pay-per-use",
    connected: false,
    paused: false,
    scopes: [],
    grants: {},
    executorId: "e1",
    ...patch,
  }) as unknown as SocialAccount;

const row = (operation: string, patch: Partial<Capability> = {}): Capability =>
  ({
    operation,
    status: "expired",
    reason: "",
    reasonCode: "api.token_expired",
    scopes: [],
    source: "api",
    ...patch,
  }) as unknown as Capability;

function fakeClient(patch: Record<string, unknown> = {}) {
  return {
    browserBegin: vi.fn(async () => ({ status: "waiting", expiresAt: 1 })),
    browserStatus: vi.fn<SocialClient["browserStatus"]>(async () => ({ status: "waiting" })),
    browserCancelLogin: vi.fn<SocialClient["browserCancelLogin"]>(async () => ({
      status: "idle",
    })),
    oauthBegin: vi.fn(async (..._args: unknown[]) => ({
      url: "https://example.test/authorize",
      expiresAt: 1,
    })),
    oauthStatus: vi.fn(async (): Promise<Awaited<ReturnType<SocialClient["oauthStatus"]>>> => ({
      status: "idle",
      candidates: [],
    })),
    oauthSelect: vi.fn(async () => ({})),
    tokenConnect: vi.fn(async () => ({})),
    request: vi.fn(async () => ({})),
    ...patch,
  };
}

type Props = {
  account?: SocialAccount;
  capabilities?: Capability[];
  disabled?: boolean;
  onThisComputer?: boolean;
  autoStart?: boolean;
};

async function render(client: ReturnType<typeof fakeClient>, props: Props = {}) {
  const onConnected = vi.fn();
  await act(async () =>
    root.render(
      createElement(AccountSignInPanel, {
        client: client as unknown as SocialClient,
        account: props.account ?? account(),
        capabilities: props.capabilities ?? [],
        onThisComputer: props.onThisComputer ?? true,
        disabled: props.disabled ?? false,
        autoStart: props.autoStart,
        onConnected,
      }),
    ),
  );
  return onConnected;
}

const button = (text: string) =>
  [...element.querySelectorAll("button")].find((node) => node.textContent === text);
/** A control with a reason stays focusable: blocked is `disabled` or `aria-disabled`. */
const isBlocked = (node: HTMLButtonElement | undefined) =>
  node?.disabled === true || node?.getAttribute("aria-disabled") === "true";
const press = (text: string) => act(async () => button(text)?.click());
const tick = (ms = 2_000) => act(async () => vi.advanceTimersByTimeAsync(ms));

function expectErrorDetails(summary: string, detail: string) {
  const alert = element.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain(summary);
  expect(document.body.textContent).not.toContain(detail);
  act(() => alert?.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')?.click());
  expect(document.body.querySelector('[aria-label="Error details"]')?.textContent).toBe(detail);
}

function typeInto(input: HTMLInputElement | null, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("asks for everything the account already has when it signs in again", async () => {
  const client = fakeClient();
  const connected = account({
    platform: "facebook",
    accountType: "page",
    connected: true,
    accessApproved: true,
    scopes: ["pages_manage_posts", "pages_read_engagement", "read_insights", "pages_messaging"],
  });
  const capabilities = accountCapabilities(connected);
  await render(client, { account: connected, capabilities });
  await press("Sign in again");
  const [, , operations] = client.oauthBegin.mock.calls[0] as unknown as [
    string,
    unknown,
    string[],
  ];
  const asked = capabilities
    .filter((item) => operations.includes(item.operation))
    .flatMap((item) => item.scopes);
  expect(connected.scopes.filter((scope) => !asked.includes(scope))).toEqual([]);
});

it("adds the permissions the owner picks and never offers to drop a held one", async () => {
  const client = fakeClient();
  await render(client, {
    account: account({ connected: true, scopes: ["tweet.write"] }),
    capabilities: [
      row("publish", { scopes: ["tweet.write"] }),
      row("reply", { scopes: ["reply.write"] }),
    ],
  });
  const box = (label: string) =>
    [...element.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((input) =>
      input.closest("label")?.textContent?.includes(label),
    )!;
  expect(box("Publishing").checked).toBe(true);
  act(() => box("Publishing").click());
  expect(box("Publishing").checked).toBe(true);
  act(() => box("Replies").click());
  await press("Sign in again");
  expect(client.oauthBegin).toHaveBeenCalledWith("a1", undefined, ["reply", "publish"]);
});

it("opens the platform's permission page and reports the account by itself once it is verified", async () => {
  vi.useFakeTimers();
  const client = fakeClient();
  const onConnected = await render(client);
  client.oauthStatus.mockResolvedValue({ status: "waiting", candidates: [] });
  await press("Sign in");
  expect(client.oauthBegin).toHaveBeenCalledWith("a1", undefined, ["publish"]);
  expect(openExternal).toHaveBeenCalledWith("https://example.test/authorize");
  expect(element.textContent).toContain("Allow access in your browser.");
  // Opening the permission page is not a connection: nothing is refreshed and no grant is written.
  expect(onConnected).not.toHaveBeenCalled();
  expect(client.request).not.toHaveBeenCalled();
  client.oauthStatus.mockResolvedValue({ status: "connected", candidates: [] });
  await tick();
  expect(onConnected).toHaveBeenCalledExactlyOnceWith("a1");
  const reads = client.oauthStatus.mock.calls.length;
  await tick(10_000);
  expect(client.oauthStatus).toHaveBeenCalledTimes(reads);
});

it("picks up a sign-in left open earlier and connects only the account the owner chooses", async () => {
  const client = fakeClient();
  client.oauthStatus.mockResolvedValue({
    status: "selection",
    candidates: [
      { id: "c1", name: "First candidate" },
      { id: "c2", name: "Second candidate" },
    ],
  } as never);
  const onConnected = await render(client);
  expect(element.querySelector('[aria-label="Choose the account to connect"]')).not.toBeNull();
  expect(client.oauthSelect).not.toHaveBeenCalled();
  await press("Second candidate");
  expect(client.oauthSelect).toHaveBeenCalledExactlyOnceWith("a1", "c2");
  expect(onConnected).toHaveBeenCalledTimes(1);
  expect(element.querySelector('[aria-label="Choose the account to connect"]')).toBeNull();
});

it("says that a permission page the Host no longer knows expired", async () => {
  vi.useFakeTimers();
  const client = fakeClient();
  await render(client);
  client.oauthStatus.mockResolvedValue({ status: "waiting", candidates: [] });
  await press("Sign in");
  client.oauthStatus.mockResolvedValue({ status: "idle", candidates: [] });
  await tick();
  expect(element.textContent).toContain("The sign-in expired. Start again.");
  expect(button("Sign in")).toBeTruthy();
});

it("says when the platform's app is not set up on this computer instead of failing", async () => {
  const client = fakeClient({
    oauthBegin: vi.fn(async () => {
      throw new Error(
        "Configure the platform OAuth app and registered callback on the host first.",
      );
    }),
  });
  await render(client);
  await press("Sign in");
  expect(element.textContent).toContain("X needs its own app set up on this computer");
  expect(element.querySelector('[role="alert"]')).toBeNull();
  expect(openExternal).not.toHaveBeenCalled();
});

it("shows the platform's own error", async () => {
  const client = fakeClient();
  client.oauthStatus.mockResolvedValue({
    status: "failed",
    candidates: [],
    error: "Access was denied.",
  } as never);
  await render(client);
  expectErrorDetails("Sign-in failed. Start sign-in again.", "Access was denied.");
});

it("keeps an organization account from starting until its numeric ID is entered", async () => {
  const client = fakeClient();
  await render(client, {
    account: account({ platform: "linkedin", accountType: "organization" }),
  });
  const field = element.querySelector<HTMLInputElement>('input:not([type="checkbox"])');
  expect(isBlocked(button("Sign in"))).toBe(true);
  typeInto(field, "12ab");
  expect(isBlocked(button("Sign in"))).toBe(true);
  typeInto(field, "123456");
  await press("Sign in");
  expect(client.oauthBegin).toHaveBeenCalledWith("a1", "123456", ["publish"]);
});

it("remembers the ID of an organization that was connected before", async () => {
  const client = fakeClient();
  await render(client, {
    account: account({
      platform: "linkedin",
      accountType: "organization",
      platformId: "urn:li:organization:123456",
      connected: true,
    }),
  });
  await press("Sign in again");
  expect(client.oauthBegin).toHaveBeenCalledWith("a1", "123456", expect.anything());
});

it("requires a LinkedIn Page target for a browser organization", async () => {
  const client = fakeClient();
  await render(client, {
    account: account({ platform: "linkedin", accountType: "organization", connection: "browser" }),
  });
  expect(isBlocked(button("Sign in"))).toBe(true);
  const page = "https://www.linkedin.com/company/example/";
  typeInto(element.querySelector<HTMLInputElement>('input:not([type="checkbox"])'), page);
  await press("Sign in");
  expect(client.browserBegin).toHaveBeenCalledWith("a1", page);
});

it("follows an open browser sign-in through verification and failure without a click", async () => {
  vi.useFakeTimers();
  const client = fakeClient();
  client.browserStatus
    .mockResolvedValueOnce({ status: "waiting" })
    .mockResolvedValueOnce({ status: "checking" })
    .mockResolvedValueOnce({ status: "failed", error: "The identity could not be verified." });
  const onConnected = await render(client, {
    account: account({ platform: "reddit", connection: "browser" }),
  });
  await press("Sign in");
  expect(client.browserBegin).toHaveBeenCalledWith("a1", undefined);
  expect(element.textContent).toContain("Sign in in the window that opened");
  await tick();
  expect(element.textContent).toContain("Checking…");
  await tick();
  expectErrorDetails("Sign-in failed. Start sign-in again.", "The identity could not be verified.");
  expect(button("Stop")).toBeUndefined();
  expect(isBlocked(button("Sign in"))).toBe(false);
  expect(onConnected).not.toHaveBeenCalled();
  await tick(6_000);
  expect(client.browserStatus).toHaveBeenCalledTimes(3);
});

it("ignores a status check still in flight when the owner stops the sign-in", async () => {
  const status = Promise.withResolvers<Awaited<ReturnType<SocialClient["browserStatus"]>>>();
  const client = fakeClient();
  client.browserStatus.mockReturnValueOnce(status.promise);
  const onConnected = await render(client, { account: account({ connection: "browser" }) });
  await press("Sign in");
  await press("Stop");
  expect(client.browserCancelLogin).toHaveBeenCalledExactlyOnceWith("a1");
  await act(async () => status.resolve({ status: "connected" }));
  expect(element.textContent).toContain("Not checked");
  expect(onConnected).not.toHaveBeenCalled();
});

it("starts at once when the owner already pressed Sign in on the row, and only once", async () => {
  const client = fakeClient();
  const props = { account: account({ connection: "browser" }), autoStart: true };
  await render(client, props);
  await render(client, props);
  expect(client.browserBegin).toHaveBeenCalledExactlyOnceWith("a1", undefined);
});

it("names a permission nobody chose before the sign-in opens, even from the row's button", async () => {
  const client = fakeClient();
  const connected = account({
    platform: "facebook",
    accountType: "page",
    connected: true,
    scopes: ["pages_manage_posts", "publish_video", "read_insights"],
  });
  const capabilities = accountCapabilities(connected);
  await render(client, { account: connected, capabilities, autoStart: true });
  expect(element.textContent).toContain("Signing in also asks for: Analytics.");
  expect(client.oauthBegin).not.toHaveBeenCalled();
  await press("Sign in again");
  expect(client.oauthBegin).toHaveBeenCalledOnce();
});

it("keeps the action available when the sign-in could not be started", async () => {
  const client = fakeClient({
    browserBegin: vi.fn(async () => {
      throw new Error("The browser profile is busy.");
    }),
  });
  await render(client, { account: account({ connection: "browser" }) });
  await press("Sign in");
  expectErrorDetails(
    "The connection could not be started. Try again.",
    "The browser profile is busy.",
  );
  expect(isBlocked(button("Sign in"))).toBe(false);
});

it("connects a token account with the account id only, because the Host holds the credential", async () => {
  const client = fakeClient();
  const whatsapp = account({
    platform: "whatsapp",
    accountType: "business",
    connection: "token",
  });
  client.tokenConnect.mockRejectedValueOnce(new Error("The token was refused."));
  const onConnected = await render(client, { account: whatsapp });
  expect(element.querySelector('input[type="password"]')).toBeNull();
  await press("Connect");
  expect(onConnected).not.toHaveBeenCalled();
  expect(element.querySelector('[role="alert"]')).not.toBeNull();
  await press("Connect");
  expect(client.tokenConnect).toHaveBeenLastCalledWith("a1");
  expect(onConnected).toHaveBeenCalledTimes(1);
});

it.each([
  ["channel", "token", true, undefined],
  ["bot", "token", false, "Connect"],
  ["member", "browser", false, "Sign in"],
] as const)(
  "offers a Telegram %s its own way to connect",
  async (accountType, connection, channelForm, action) => {
    await render(fakeClient(), {
      account: account({ platform: "telegram", accountType, connection }),
    });
    expect(element.querySelector('[data-testid="telegram-connect"]') !== null).toBe(channelForm);
    if (action) expect(button(action)).toBeTruthy();
    else expect(button("Connect")).toBeUndefined();
  },
);

it("asks for the X billing choice before it offers a sign-in", async () => {
  await render(fakeClient(), { account: account({ xApiProduct: undefined }) });
  expect(element.textContent).toContain("X API billing");
  expect(button("Sign in")).toBeUndefined();
});

it("starts nothing while the Host is offline", async () => {
  const client = fakeClient();
  await render(client, { account: account({ connected: true }), disabled: true, autoStart: true });
  await press("Sign in again");
  expect(isBlocked(button("Sign in again"))).toBe(true);
  expect(client.oauthBegin).not.toHaveBeenCalled();
});
