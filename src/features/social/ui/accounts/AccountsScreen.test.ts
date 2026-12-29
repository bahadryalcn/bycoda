// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { EmailAccount } from "../../model/outreach";
import type { SocialAccount, SocialSnapshot } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { remoteRequest } from "../../../connections/public/connections";
import { AccountsScreen } from "./AccountsScreen";

// The detail and the connect dialog are covered by their own tests; this file covers the list.
vi.mock("../../../connections/model/connections", () => ({
  remoteRequest: vi.fn(async () => []),
}));
const shown = vi.hoisted(() => ({
  accountSection: undefined as unknown,
  startSignIn: undefined as unknown,
}));
vi.mock("./AccountDetail", () => ({
  AccountDetail: (props: {
    account: { id: string };
    accountSection?: string;
    startSignIn?: boolean;
  }) => {
    shown.accountSection = props.accountSection;
    shown.startSignIn = props.startSignIn;
    return createElement("div", {
      "data-testid": "detail",
      "data-account": props.account.id,
    });
  },
}));
vi.mock("./ConnectAccountDialog", () => ({
  ConnectAccountDialog: (props: {
    onClose(): void;
    onSignIn(id: string): void;
    onEmailCreated(): void;
  }) =>
    createElement(
      "div",
      { "data-testid": "connect-dialog" },
      createElement("button", { "data-testid": "close-dialog", onClick: props.onClose }, "close"),
      createElement(
        "button",
        {
          "data-testid": "create-dialog",
          onClick: () => props.onSignIn("a2"),
        },
        "create",
      ),
      createElement(
        "button",
        { "data-testid": "create-email", onClick: props.onEmailCreated },
        "create email",
      ),
    ),
}));
vi.mock("../../../../shared/ui/Sheet", () => ({
  Sheet: (props: { title: string; onClose(): void; children: unknown }) =>
    createElement(
      "div",
      { "data-testid": "sheet", "aria-label": props.title },
      createElement("button", { "data-testid": "close-sheet", onClick: props.onClose }, "close"),
      props.children as never,
    ),
}));

let element: HTMLDivElement, root: Root;

beforeEach(() => {
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
});

const account = (id: string, patch: Partial<SocialAccount> = {}) =>
  ({
    id,
    platform: "instagram",
    name: `Account ${id}`,
    connected: true,
    paused: false,
    grants: {},
    executorId: "e1",
    ...patch,
  }) as SocialAccount;

const snapshot = (accounts: SocialAccount[]): SocialSnapshot =>
  ({
    accounts,
    capabilities: {},
    executorId: "e1",
    hostOnline: true,
    sendingEnabled: false,
    stopped: false,
    pollingEnabled: false,
    policies: { global: {}, platforms: {} },
  }) as unknown as SocialSnapshot;

function client(sectionSnapshot: () => Promise<unknown>): SocialClient {
  return {
    sectionSnapshot,
    browser: { needsHuman: { list: async () => ({ items: [] }) } },
    email: { accounts: { list: async () => ({ items: [] }) } },
  } as unknown as SocialClient;
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function props(sectionSnapshot: () => Promise<unknown>) {
  return {
    client: client(sectionSnapshot),
    machineId: "m1",
    shellState: { hostOnline: true, unreachable: false, aiStopped: false },
    active: true,
    onNavigate: vi.fn(),
  };
}

const labels = () => [...element.querySelectorAll("button")].map((node) => node.textContent);
const rowTexts = () =>
  [...element.querySelectorAll(".social-account-row")].map((node) => node.textContent ?? "");

it("starts with one button and hides the toolbar while there is nothing to manage", async () => {
  const read = vi.fn(async () => ({ snapshot: snapshot([]) }));
  act(() => root.render(createElement(AccountsScreen, props(read))));
  await flush();
  expect(element.querySelector("h2")).toBeNull();
  expect(element.textContent).toContain("Connect your first account");
  expect(labels()).toEqual(["Connect account"]);
  expect(element.querySelector('input[type="search"], [role="searchbox"]')).toBeNull();
});

it("lists what needs the owner first and says why, then what works, then what is paused", async () => {
  const accounts = [
    account("paused", { paused: true }),
    account("healthy", { grants: { p1: ["read"], gone: ["read"] } }),
    account("expired", { expiresAt: 1 }),
    account("waiting", { connection: "browser" }),
    account("removed", { connected: false, platformId: "ig-9" }),
  ];
  vi.mocked(remoteRequest).mockResolvedValue([{ id: "p1", name: "Alpha" }]);
  const input = props(async () => ({ snapshot: snapshot(accounts) }));
  input.client.browser.needsHuman.list = vi.fn(async () => ({
    items: [{ accountId: "waiting" }],
  })) as never;
  act(() => root.render(createElement(AccountsScreen, input)));
  await flush();
  vi.mocked(remoteRequest).mockResolvedValue([]);
  expect(rowTexts()).toEqual([
    "Account expiredSigned out of Instagram",
    "Account waitingInstagram waits for you in the browser",
    "Account healthyInstagram · Alpha",
    "Account pausedInstagram · Paused",
    "Account removedThe connection was removed",
  ]);
  // The set-aside account is folded away and does not call for attention.
  const fold = element.querySelector("details")!;
  expect(fold.open).toBe(false);
  expect(fold.textContent).toContain("Account removed");
});

it("gives a row a button only for its next step, named after what it does", async () => {
  const request = vi.fn(async () => ({}));
  const accounts = [
    account("healthy"),
    account("expired", { expiresAt: 1 }),
    account("paused", { paused: true }),
  ];
  const input = props(async () => ({ snapshot: snapshot(accounts) }));
  Object.assign(input.client, { request });
  act(() => root.render(createElement(AccountsScreen, input)));
  await flush();
  const action = (label: string) =>
    element.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  expect(element.querySelectorAll(".social-account-line button")).toHaveLength(5);
  await act(async () => action("Resume: Account paused")?.click());
  expect(request).toHaveBeenCalledExactlyOnceWith("accounts.pause", {
    accountId: "paused",
    paused: false,
  });
  expect(element.querySelector('[data-testid="detail"]')).toBeNull();
  await act(async () => action("Sign in: Account expired")?.click());
  expect(element.querySelector('[data-testid="detail"]')?.getAttribute("data-account")).toBe(
    "expired",
  );
  expect(shown.startSignIn).toBe(true);
});

it("offers a search from six accounts and says when nothing matches", async () => {
  const many = Array.from({ length: 6 }, (_, index) => account(`n${index}`));
  const show = async (accounts: SocialAccount[]) => {
    act(() =>
      root.render(
        createElement(AccountsScreen, {
          ...props(async () => ({ snapshot: snapshot(accounts) })),
          machineId: `m${accounts.length}`,
        }),
      ),
    );
    await flush();
  };
  const search = () => element.querySelector<HTMLInputElement>('[aria-label="Search accounts"]');
  await show(many.slice(0, 5));
  expect(search()).toBeNull();
  await show(many);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(search(), "nothing like this");
    search()?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(rowTexts()).toEqual([]);
  expect(element.textContent).toContain("No matching accounts");
});

it("does not claim there are no accounts when the email accounts could not be read", async () => {
  const input = props(async () => ({ snapshot: snapshot([]) }));
  input.client.email.accounts.list = vi.fn(async () => {
    throw new Error("offline");
  });
  act(() => root.render(createElement(AccountsScreen, input)));
  await flush();
  expect(element.textContent).toContain("Could not read email accounts. Try again.");
  expect(element.textContent).not.toContain("Connect your first account");
  expect(labels()).toContain("Connect account");
});

it("keeps a retry line when the accounts cannot be read and offers Try again", async () => {
  const read = vi.fn(async () => {
    throw new Error("offline");
  });
  act(() => root.render(createElement(AccountsScreen, props(read))));
  await flush();
  expect(element.textContent).toContain("Could not reach this computer.");
  const retry = [...element.querySelectorAll("button")].find(
    (button) => button.textContent === "Try again",
  );
  expect(retry).toBeTruthy();
  act(() => retry?.click());
  await flush();
  expect(read).toHaveBeenCalledTimes(2);
});

it("does not read the accounts while the screen is hidden", async () => {
  const read = vi.fn(async () => ({ snapshot: snapshot([]) }));
  act(() => root.render(createElement(AccountsScreen, { ...props(read), active: false })));
  await flush();
  expect(read).not.toHaveBeenCalled();
});

it("waits for a slow account poll to settle before starting another round (#1060)", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(remoteRequest).mockClear();
    const response = { snapshot: snapshot([]) };
    let finish!: (value: typeof response) => void;
    const read = vi
      .fn(async () => response)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
    const input = props(read);
    const needsHuman = vi.spyOn(input.client.browser.needsHuman, "list");
    await act(async () => root.render(createElement(AccountsScreen, input)));
    await act(async () => vi.advanceTimersByTimeAsync(180_000));
    expect(read).toHaveBeenCalledTimes(1);
    expect(needsHuman).toHaveBeenCalledTimes(1);
    await act(async () => finish(response));
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(read).toHaveBeenCalledTimes(2);
    expect(needsHuman).toHaveBeenCalledTimes(2);
    expect(remoteRequest).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("opens the Connect account dialog from the header and closes it again", async () => {
  const read = vi.fn(async () => ({ snapshot: snapshot([account("a1")]) }));
  act(() => root.render(createElement(AccountsScreen, props(read))));
  await flush();
  expect(element.querySelector('[data-testid="connect-dialog"]')).toBeNull();
  const connect = [...element.querySelectorAll("button")].find(
    (node) => node.textContent === "Connect account",
  );
  await act(async () => connect?.click());
  expect(element.querySelector('[data-testid="connect-dialog"]')).not.toBeNull();
  await act(async () =>
    element.querySelector<HTMLButtonElement>('[data-testid="close-dialog"]')?.click(),
  );
  expect(element.querySelector('[data-testid="connect-dialog"]')).toBeNull();
});

it("opens the detail of a new account after it is created and reads the list again", async () => {
  const read = vi.fn(async () => ({
    snapshot: snapshot([account("a1"), account("a2")]),
  }));
  act(() => root.render(createElement(AccountsScreen, props(read))));
  await flush();
  const connect = [...element.querySelectorAll("button")].find(
    (node) => node.textContent === "Connect account",
  );
  await act(async () => connect?.click());
  await act(async () =>
    element.querySelector<HTMLButtonElement>('[data-testid="create-dialog"]')?.click(),
  );
  await flush();
  expect(element.querySelector('[data-testid="connect-dialog"]')).toBeNull();
  expect(element.querySelector('[data-testid="detail"]')?.getAttribute("data-account")).toBe("a2");
  expect(read).toHaveBeenCalledTimes(2);
});

it("opens the account's detail when its row is chosen and closes it with the sheet", async () => {
  const read = vi.fn(async () => ({
    snapshot: snapshot([account("a1"), account("a2")]),
  }));
  act(() => root.render(createElement(AccountsScreen, props(read))));
  await flush();
  expect(element.querySelector('[data-testid="detail"]')).toBeNull();
  const rows = element.querySelectorAll<HTMLButtonElement>(".social-account-row");
  await act(async () => rows[1]?.click());
  expect(element.querySelector('[data-testid="sheet"]')?.getAttribute("aria-label")).toBe(
    "Account a2",
  );
  expect(element.querySelector('[data-testid="detail"]')?.getAttribute("data-account")).toBe("a2");
  await act(async () =>
    element.querySelector<HTMLButtonElement>('[data-testid="close-sheet"]')?.click(),
  );
  expect(element.querySelector('[data-testid="detail"]')).toBeNull();
});

it("reads the saved email account on a later page after creation", async () => {
  const input = props(async () => ({ snapshot: snapshot([]) }));
  input.client.email.accounts.list = vi
    .fn()
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValueOnce({
      items: [{ id: "first", name: "First sender", from: "first@example.test" }],
      next: "first",
    })
    .mockResolvedValue({
      items: [{ id: "sender", name: "Newsletter sender", from: "team@example.test" }],
    });
  act(() => root.render(createElement(AccountsScreen, input)));
  await flush();
  const connect = [...element.querySelectorAll("button")].find(
    (node) => node.textContent === "Connect account",
  );
  await act(async () => connect?.click());
  await act(async () =>
    element.querySelector<HTMLButtonElement>('[data-testid="create-email"]')?.click(),
  );
  await flush();
  expect(element.querySelector('[data-testid="connect-dialog"]')).toBeNull();
  expect(element.querySelector('[data-testid="detail"]')).toBeNull();
  expect(input.client.email.accounts.list).toHaveBeenLastCalledWith({ cursor: "first" });
  expect(element.textContent).toContain("Newsletter sender");
  expect(element.textContent).not.toContain("Connect your first account");
});

it("reports a missing target only after a fresh read from the owning Host", async () => {
  let finish!: (value: { snapshot: SocialSnapshot }) => void;
  const snapshotValue = { snapshot: snapshot([account("a1")]) };
  const read = vi
    .fn(async () => snapshotValue)
    .mockResolvedValueOnce(snapshotValue)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
  const input = props(read);
  const missing = "This account is not available on the owning computer.";
  act(() => root.render(createElement(AccountsScreen, input)));
  await flush();
  await act(async () =>
    root.render(
      createElement(AccountsScreen, {
        ...input,
        target: { accountId: "missing" },
      }),
    ),
  );
  expect(element.textContent).not.toContain(missing);
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => finish(snapshotValue));
  expect(element.querySelector('[role="alert"]')?.textContent).toContain(missing);
});

const sender: EmailAccount = {
  id: "sender",
  name: "Newsletter sender",
  from: "team@example.test",
  kind: "resend",
  unsubscribeUrl: "https://example.test/unsubscribe",
  createdAt: 1,
};

function exactButton(container: ParentNode, text: string) {
  return [...container.querySelectorAll("button")].find((button) => button.textContent === text)!;
}

/** Opens the sender's "⋯" and picks one action. */
async function pickAction(label: string) {
  await act(async () =>
    element
      .querySelector<HTMLButtonElement>('button[aria-label="Actions for Newsletter sender"]')
      ?.click(),
  );
  const item = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (node) => node.textContent === label,
  );
  expect(item, `Missing action: ${label}`).toBeTruthy();
  await act(async () => item?.click());
}

it("shows restricted and failed test results for the selected sender and supports retry", async () => {
  const input = props(async () => ({ snapshot: snapshot([]) }));
  const accounts = input.client.email.accounts;
  accounts.list = vi.fn(async () => ({ items: [sender] }));
  accounts.test = vi
    .fn()
    .mockRejectedValueOnce(
      new Error(
        "Host rejected request: This Resend key can only send email. The connection check could not verify it.",
      ),
    )
    .mockRejectedValueOnce(new Error("Provider rejected a-confidential-value"))
    .mockResolvedValueOnce({ ok: true });
  act(() => root.render(createElement(AccountsScreen, input)));
  await flush();
  const pressTest = () => pickAction("Test connection");
  await pressTest();
  expect(element.textContent).toContain(
    "This Resend key can only send email. The connection check could not verify it.",
  );
  await pressTest();
  expect(element.querySelector('[role="alert"]')?.textContent).toContain("Connection test failed.");
  expect(element.textContent).not.toContain("a-confidential-value");
  await pressTest();
  expect(element.textContent).toContain("Sender connection verified.");
  expect(element.querySelector('[role="alert"]')).toBeNull();
  expect(vi.mocked(accounts.test).mock.calls).toEqual([["sender"], ["sender"], ["sender"]]);
});

it("removes only the confirmed email sender and updates the card list after success", async () => {
  const input = props(async () => ({ snapshot: snapshot([]) }));
  const accounts = input.client.email.accounts;
  accounts.list = vi
    .fn()
    .mockResolvedValueOnce({ items: [sender] })
    .mockResolvedValue({ items: [] });
  accounts.remove = vi
    .fn()
    .mockRejectedValueOnce(
      new Error(
        "This email account is used by an outreach sequence. Edit the sequence before removing the account.",
      ),
    )
    .mockResolvedValueOnce({ removed: true });
  act(() => root.render(createElement(AccountsScreen, input)));
  await flush();
  await pickAction("Remove account");
  const dialog = () => document.body.querySelector('[role="dialog"]')!;
  expect(
    element.querySelector('[aria-label="Reveal email"] [aria-hidden="true"]')?.textContent,
  ).toBe(sender.from);
  expect(element.querySelector("button button")).toBeNull();
  expect(dialog().textContent).toContain("Remove Newsletter sender");
  expect(dialog().querySelector('[aria-label="Reveal email"]')).not.toBeNull();
  await act(async () => exactButton(dialog(), "Cancel").click());
  expect(accounts.remove).not.toHaveBeenCalled();
  await pickAction("Remove account");
  await act(async () => exactButton(dialog(), "Remove account").click());
  expect(dialog().textContent).toContain("A message series still uses this sender.");
  expect(element.textContent).toContain(sender.name);
  await act(async () => exactButton(dialog(), "Remove account").click());
  expect(vi.mocked(accounts.remove).mock.calls).toEqual([["sender"], ["sender"]]);
  expect(element.textContent).not.toContain(sender.name);
});

it("cannot connect a new account while this computer cannot be reached", async () => {
  const read = vi.fn(async () => ({ snapshot: snapshot([]) }));
  act(() =>
    root.render(
      createElement(AccountsScreen, {
        ...props(read),
        shellState: { hostOnline: false, unreachable: true, aiStopped: false },
      }),
    ),
  );
  await flush();
  const connect = exactButton(element, "Connect account");
  // It stays focusable, so its reason can be read.
  expect(connect.getAttribute("aria-disabled")).toBe("true");
  await act(async () => connect.click());
  expect(element.querySelector('[data-testid="connect-dialog"]')).toBeNull();
});

it("leaves the offline Host notice to the shell", async () => {
  const offline = {
    ...snapshot([account("a1")]),
    hostOnline: false,
  } as SocialSnapshot;
  act(() =>
    root.render(
      createElement(
        AccountsScreen,
        props(async () => ({ snapshot: offline })),
      ),
    ),
  );
  await flush();
  expect(element.textContent).not.toContain("Scheduling is offline");
});

it("does not flag an account whose waiting page is unknown, and offers a retry", async () => {
  const input = props(async () => ({ snapshot: snapshot([account("a1")]) }));
  input.client.browser.needsHuman.list = vi.fn(async () => {
    throw new Error("offline");
  });
  act(() => root.render(createElement(AccountsScreen, input)));
  await flush();
  expect(element.textContent).toContain("Could not check whether accounts need your attention.");
  expect(rowTexts()).toEqual(["Account a1Instagram"]);
  expect(labels()).toContain("Try again");
});

it("opens the account and the section another screen named, once", async () => {
  const base = props(async () => ({ snapshot: snapshot([account("a1")]) }));
  const target = { accountId: "a1", accountSection: "posting-times" };
  const show = async () => {
    act(() => root.render(createElement(AccountsScreen, { ...base, target })));
    await flush();
  };
  await show();
  expect(shown.accountSection).toBe("posting-times");
  expect(shown.startSignIn).toBeUndefined();
  await act(async () =>
    element.querySelector<HTMLButtonElement>('[data-testid="close-sheet"]')?.click(),
  );
  await show();
  expect(element.querySelector('[data-testid="detail"]')).toBeNull();
});
