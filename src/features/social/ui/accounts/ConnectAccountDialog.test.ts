// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostProject } from "../../../connections/public/protocol";
import type { SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { ConnectAccountDialog } from "./ConnectAccountDialog";

const openExternal = vi.hoisted(() => vi.fn(async (_url: string) => undefined));
vi.mock("../../../../platform/tauri/openExternal", () => ({ openExternal }));
vi.mock("../../../../shared/ui/Modal", () => ({
  Modal: (props: {
    title: string;
    closeDisabled?: boolean;
    children: ReactNode;
    footer: ReactNode;
  }) =>
    createElement(
      "div",
      { role: "dialog", "aria-label": props.title, "data-locked": props.closeDisabled === true },
      props.children,
      props.footer,
    ),
  ModalActions: (props: { start?: ReactNode; children: ReactNode }) =>
    createElement("div", null, props.start, props.children),
}));
vi.mock("./EmailAccountDialog", () => ({
  EmailAccountDialog: (props: { onBack(): void }) =>
    createElement("button", { "data-testid": "email-dialog", onClick: props.onBack }, "Back"),
}));
vi.mock("./SignupAccountDialog", () => ({
  SignupAccountDialog: (props: { platform: string; accountType: string; initialName: string }) =>
    createElement("div", {
      "data-testid": "signup",
      "data-value": [props.platform, props.accountType, props.initialName].join("|"),
    }),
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

const projects = [
  { id: "p1", name: "Alpha" },
  { id: "p2", name: "Beta" },
] as unknown as HostProject[];

const unfinished = (patch: Partial<SocialAccount> = {}) =>
  ({
    id: "old",
    platform: "instagram",
    platformId: "",
    name: "Instagram",
    accountType: "professional",
    connection: "oauth",
    connected: false,
    paused: false,
    scopes: [],
    grants: {},
    executorId: "e1",
    ...patch,
  }) as unknown as SocialAccount;

function fakeClient(patch: Record<string, unknown> = {}) {
  return {
    request: vi.fn(async (action: string, input: Record<string, unknown>) =>
      action === "accounts.create"
        ? unfinished({ ...(input as Partial<SocialAccount>), id: "new-1" })
        : unfinished(),
    ),
    oauthAvailability: vi.fn(async () => ({})),
    browserBegin: vi.fn(async () => ({ status: "waiting", expiresAt: 1 })),
    browserStatus: vi.fn(async () => ({ status: "waiting" })),
    browserCancelLogin: vi.fn(async () => ({ status: "idle" })),
    oauthBegin: vi.fn(async (..._args: unknown[]) => ({
      url: "https://example.test/authorize",
      expiresAt: 1,
    })),
    oauthStatus: vi.fn(async () => ({ status: "waiting", candidates: [] })),
    ...patch,
  };
}

async function render(
  client: ReturnType<typeof fakeClient>,
  props: { accounts?: SocialAccount[]; initialProjectId?: string } = {},
) {
  const handlers = {
    onClose: vi.fn(),
    onChanged: vi.fn(),
    onSignIn: vi.fn(),
    onEmailCreated: vi.fn(),
    onNavigate: vi.fn(),
  };
  const cache = new QueryClient();
  const show = (accounts: SocialAccount[]) =>
    act(async () =>
      root.render(
        createElement(
          QueryClientProvider,
          { client: cache },
          createElement(ConnectAccountDialog, {
            client: client as unknown as SocialClient,
            accounts,
            projects,
            initialProjectId: props.initialProjectId,
            ...handlers,
          }),
        ),
      ),
    );
  await show(props.accounts ?? []);
  return { ...handlers, show };
}

const button = (text: string) =>
  [...element.querySelectorAll("button")].find((node) => node.textContent === text);
const press = (text: string) => act(async () => button(text)?.click());
const isBlocked = (node: HTMLButtonElement | undefined) =>
  node?.disabled === true || node?.getAttribute("aria-disabled") === "true";
const title = () => element.querySelector('[role="dialog"]')?.getAttribute("aria-label");
const pick = (label: string) =>
  act(async () =>
    [...element.querySelectorAll<HTMLElement>("label")]
      .find((node) => node.textContent?.startsWith(label))
      ?.querySelector("input")
      ?.click(),
  );

it("signs in from choosing the platform to the connected account without leaving the dialog", async () => {
  vi.useFakeTimers();
  const client = fakeClient();
  const { onChanged, onNavigate, show } = await render(client, { initialProjectId: "p1" });
  await press("Instagram");
  expect(title()).toBe("Connect Instagram");
  await pick("Beta");
  await press("Sign in");
  expect(client.request).toHaveBeenCalledExactlyOnceWith("accounts.create", {
    platform: "instagram",
    name: "Instagram",
    accountType: "professional",
    connection: "oauth",
    projectIds: ["p1", "p2"],
  });
  expect(client.oauthBegin).toHaveBeenCalledWith("new-1", undefined, ["publish"]);
  expect(openExternal).toHaveBeenCalledWith("https://example.test/authorize");
  client.oauthStatus.mockResolvedValue({ status: "connected", candidates: [] });
  await act(async () => vi.advanceTimersByTimeAsync(2_000));
  expect(onChanged).toHaveBeenCalledTimes(1);
  await show([unfinished({ id: "new-1", name: "@studio", connected: true })]);
  expect(element.textContent).toContain("Connected as @studio");
  await press("Choose what AI may do");
  expect(onNavigate).toHaveBeenCalledWith("rules", { view: "ai", accountId: "new-1" });
});

it("asks for more than posting only when the owner chooses it", async () => {
  const client = fakeClient();
  await render(client);
  await press("Instagram");
  await pick("Post, answer and measure");
  await press("Sign in");
  const operations = client.oauthBegin.mock.calls[0]?.[2] as string[];
  expect(operations).toEqual(expect.arrayContaining(["publish", "reply", "analytics"]));
});

it("uses an unfinished record again and gives it the projects on screen", async () => {
  const client = fakeClient();
  await render(client, {
    accounts: [unfinished({ grants: { p1: ["read", "draft"] } })],
    initialProjectId: "p2",
  });
  await press("Instagram");
  await press("Sign in");
  expect(client.request.mock.calls).toEqual([
    ["accounts.grants", { accountId: "old", projectId: "p1", permissions: [] }],
    ["accounts.grants", { accountId: "old", projectId: "p2", permissions: ["read", "draft"] }],
  ]);
  expect(client.oauthBegin).toHaveBeenCalledWith("old", undefined, expect.anything());
});

it("does not leave a second record behind when the first try could not start", async () => {
  const client = fakeClient();
  client.browserBegin.mockRejectedValueOnce(new Error("Chrome is busy."));
  await render(client);
  await press("X");
  await press("Sign in");
  expect(element.querySelector('[role="alert"]')?.textContent).toContain(
    "The connection could not be started. Try again.",
  );
  await press("Sign in");
  expect(client.request).toHaveBeenCalledTimes(1);
  expect(client.browserBegin).toHaveBeenLastCalledWith("new-1", undefined);
});

it("begins with the browser when the platform's app is missing and explains the official way", async () => {
  const client = fakeClient({
    oauthAvailability: vi.fn(async () => ({ instagram: { configured: false, reason: "" } })),
  });
  await render(client);
  await press("Instagram");
  const missing = "Instagram needs its own app set up on this computer";
  expect(element.textContent).not.toContain(missing);
  await pick("Official sign-in");
  expect(element.textContent).toContain(missing);
  expect(isBlocked(button("Sign in"))).toBe(true);
  await press("Use a browser window");
  expect(isBlocked(button("Sign in"))).toBe(false);
  await press("Sign in");
  expect(client.browserBegin).toHaveBeenCalledWith("new-1", undefined);
  expect(client.oauthBegin).not.toHaveBeenCalled();
});

it("sends the X billing choice with a new official X account only", async () => {
  const client = fakeClient();
  await render(client);
  await press("X");
  expect(element.textContent).not.toContain("X API billing");
  await pick("Official sign-in");
  expect(element.textContent).toContain("X API billing");
  await press("Sign in");
  expect(client.request).toHaveBeenCalledWith(
    "accounts.create",
    expect.objectContaining({ connection: "oauth", xApiProduct: "pay-per-use" }),
  );
});

it("keeps the dialog open and its choices locked while a browser window waits", async () => {
  const client = fakeClient();
  await render(client);
  await press("X");
  await press("Sign in");
  expect(element.querySelector('[role="dialog"]')?.getAttribute("data-locked")).toBe("true");
  expect(isBlocked(button("Back"))).toBe(true);
  expect(button("Sign in")).toBeUndefined();
  await press("Stop");
  expect(client.browserCancelLogin).toHaveBeenCalledExactlyOnceWith("new-1");
  expect(isBlocked(button("Back"))).toBe(false);
});

it("creates nothing until the owner signs in", async () => {
  const client = fakeClient();
  await render(client);
  await press("Instagram");
  await press("Back");
  expect(title()).toBe("Connect account");
  expect(client.request).not.toHaveBeenCalled();
});

it("adds an email sender from the same choice and comes back from it", async () => {
  await render(fakeClient());
  await press("Email sender");
  expect(element.querySelector('[data-testid="email-dialog"]')).not.toBeNull();
  await press("Back");
  expect(title()).toBe("Connect account");
});

it("creates a new platform account where the platform has a signup", async () => {
  await render(fakeClient(), { accounts: [unfinished({ platform: "reddit", name: "Reddit" })] });
  await press("Reddit");
  await press("Create one");
  expect(element.querySelector('[data-testid="signup"]')?.getAttribute("data-value")).toBe(
    "reddit|member|Reddit 2",
  );
});
