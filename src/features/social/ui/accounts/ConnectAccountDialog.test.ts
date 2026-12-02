// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostProject } from "../../../connections/model/protocol";
import type { SocialClient } from "../../model/socialClient";
import { ConnectAccountDialog } from "./ConnectAccountDialog";

/** A control with a reason stays focusable: blocked is `disabled` or `aria-disabled`. */
const isBlocked = (
  node: { disabled?: boolean; getAttribute(name: string): string | null } | null | undefined,
) => Boolean(node?.disabled) || node?.getAttribute("aria-disabled") === "true";

vi.mock("../../../../shared/ui/Modal", () => ({
  Modal: (props: { title: string; children: ReactNode; footer: ReactNode }) =>
    createElement(
      "div",
      { role: "dialog", "aria-label": props.title },
      props.children,
      props.footer,
    ),
  ModalActions: (props: { reason?: string; children: ReactNode }) =>
    createElement(
      "div",
      null,
      props.reason ? createElement("p", { "data-reason": "" }, props.reason) : null,
      props.children,
    ),
}));
vi.mock("./EmailAccountDialog", () => ({
  EmailAccountDialog: () => createElement("div", { "data-testid": "email-dialog" }),
}));

let element: HTMLDivElement, root: Root;

beforeEach(() => {
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.querySelectorAll('[role="listbox"]').forEach((node) => node.remove());
  element.remove();
});

const projects = [
  { id: "p1", name: "Alpha" },
  { id: "p2", name: "Beta" },
] as unknown as HostProject[];

function fakeClient(create: ReturnType<typeof vi.fn> = vi.fn(async () => ({ id: "new-1" }))) {
  const client = {
    request: create,
    browserBegin: vi.fn(),
    oauthBegin: vi.fn(),
    tokenConnect: vi.fn(),
  };
  return { client, create };
}

function render(
  client: ReturnType<typeof fakeClient>["client"],
  props: {
    initialProjectId?: string;
    onClose?: () => void;
    onCreated?: (id: string) => void;
  } = {},
) {
  const onClose = props.onClose ?? vi.fn();
  const onCreated = props.onCreated ?? vi.fn();
  act(() =>
    root.render(
      createElement(ConnectAccountDialog, {
        client: client as unknown as SocialClient,
        projects,
        initialProjectId: props.initialProjectId,
        onClose,
        onCreated,
        onEmailCreated: vi.fn(),
      }),
    ),
  );
  return { onClose, onCreated };
}

function button(text: string) {
  return [...element.querySelectorAll("button")].find((node) => node.textContent === text);
}

function nameInput() {
  const label = [...element.querySelectorAll("label")].find((node) =>
    node.textContent?.trim().startsWith("Name"),
  );
  return document.getElementById(label?.htmlFor ?? "") as HTMLInputElement;
}

function typeName(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  const input = nameInput();
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function submitForm() {
  return act(async () => {
    element
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

async function choose(trigger: string, option: string) {
  await act(async () =>
    element.querySelector<HTMLButtonElement>(`button[aria-label^="${trigger}: "]`)?.click(),
  );
  const found = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((node) =>
    node.textContent?.includes(option),
  );
  expect(found, `Missing option: ${option}`).toBeTruthy();
  await act(async () => found?.click());
}

it("defaults to browser for X and asks for a name before it connects", () => {
  const { client } = fakeClient();
  render(client);
  expect(element.querySelector('button[aria-label="Platform: X"]')).not.toBeNull();
  expect(
    element.querySelector('button[aria-label="How to connect: Browser sign-in"]'),
  ).not.toBeNull();
  expect(isBlocked(button("Connect"))).toBe(true);
  expect(document.body.textContent).not.toContain("Enter a name for this account.");
});

it("creates the account with the chosen projects and leaves the connection to its detail", async () => {
  const { client, create } = fakeClient();
  const { onCreated } = render(client, { initialProjectId: "p1" });
  typeName("  Launch account ");
  const beta = [...element.querySelectorAll("label")].find((node) => node.textContent === "Beta");
  act(() => beta?.querySelector("input")?.click());
  await submitForm();
  expect(create).toHaveBeenCalledExactlyOnceWith("accounts.create", {
    platform: "x",
    name: "Launch account",
    accountType: "member",
    connection: "browser",
    projectIds: ["p1", "p2"],
  });
  expect(onCreated).toHaveBeenCalledExactlyOnceWith("new-1");
  // A new account is not connected: no sign-in, consent page or token call happens here.
  expect(client.browserBegin).not.toHaveBeenCalled();
  expect(client.oauthBegin).not.toHaveBeenCalled();
  expect(client.tokenConnect).not.toHaveBeenCalled();
});

it("switches to a token connection and the bot type when Telegram is chosen", async () => {
  const { client, create } = fakeClient();
  render(client);
  await choose("Platform", "Telegram");
  // Telegram offers a token and a browser sign-in, so the method select stays and defaults to token.
  expect(
    element.querySelector('button[aria-label="How to connect: Token from this computer"]'),
  ).not.toBeNull();
  typeName("Channel bot");
  await submitForm();
  expect(create).toHaveBeenCalledWith(
    "accounts.create",
    expect.objectContaining({
      platform: "telegram",
      accountType: "bot",
      connection: "token",
    }),
  );
});

it("uses a browser connection when the owner picks the browser sign-in", async () => {
  const { client, create } = fakeClient();
  render(client);
  await choose("How to connect", "Browser sign-in");
  typeName("Browser account");
  await submitForm();
  expect(create).toHaveBeenCalledWith(
    "accounts.create",
    expect.objectContaining({
      platform: "x",
      connection: "browser",
      accountType: "member",
    }),
  );
});

it("keeps the entered name and shows the failure when the account cannot be created", async () => {
  const { client } = fakeClient(
    vi.fn(async () => {
      throw new Error("The Host is busy.");
    }),
  );
  const { onCreated } = render(client);
  typeName("Studio");
  await submitForm();
  const alert = element.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("The account could not be added. Try again.");
  expect(document.body.textContent).not.toContain("The Host is busy.");
  act(() => alert?.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')?.click());
  expect(document.body.querySelector('[aria-label="Error details"]')?.textContent).toBe(
    "The Host is busy.",
  );
  expect(nameInput().value).toBe("Studio");
  expect(onCreated).not.toHaveBeenCalled();
});

it("does not create anything when the name is blank", async () => {
  const { client, create } = fakeClient();
  render(client);
  typeName("   ");
  await submitForm();
  expect(create).not.toHaveBeenCalled();
});

it("closes without creating when the owner cancels", async () => {
  const { client, create } = fakeClient();
  const { onClose } = render(client);
  await act(async () => button("Cancel")?.click());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(create).not.toHaveBeenCalled();
});

it("locks connection fields and alternative flows until account creation settles", async () => {
  let created!: (account: { id: string }) => void;
  const { client, create } = fakeClient(
    vi.fn(
      () =>
        new Promise<{ id: string }>((resolve) => {
          created = resolve;
        }),
    ),
  );
  const { onCreated } = render(client, { initialProjectId: "p1" });
  typeName("Studio");
  await submitForm();
  expect(isBlocked(nameInput())).toBe(true);
  expect(
    isBlocked(element.querySelector<HTMLButtonElement>('button[aria-label="Platform: X"]')),
  ).toBe(true);
  expect(isBlocked(button("Create a new X account instead"))).toBe(true);
  await submitForm();
  expect(create).toHaveBeenCalledTimes(1);
  await act(async () => created({ id: "new-1" }));
  expect(onCreated).toHaveBeenCalledExactlyOnceWith("new-1");
});

it("switches to the email account form from the platform select", async () => {
  const { client } = fakeClient();
  render(client);
  await choose("Platform", "Email");
  expect(element.querySelector('[data-testid="email-dialog"]')).not.toBeNull();
});

it("offers a new account only for browser accounts on platforms with a signup route", async () => {
  const { client } = fakeClient();
  render(client);
  expect(button("Create a new X account instead")).toBeTruthy();
  await choose("How to connect", "Official API");
  expect(button("Create a new X account instead")).toBeUndefined();
  await choose("Platform", "Reddit");
  expect(button("Create a new Reddit account instead")).toBeUndefined();
  await choose("How to connect", "Browser sign-in");
  expect(button("Create a new Reddit account instead")).toBeTruthy();
  await act(async () => button("Create a new Reddit account instead")?.click());
  expect(element.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe(
    "Create a Reddit account",
  );
});
