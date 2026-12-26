// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { EmailAccount } from "../../model/outreach";
import type { SocialAccount, SocialSnapshot } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { remoteRequest } from "../../../connections/public/connections";
import { AccountsScreen } from "./AccountsScreen";

// The detail, dialog and general cards are covered by their own tests; this file covers the list.
vi.mock("../../../connections/model/connections", () => ({
  remoteRequest: vi.fn(async () => []),
}));
const shown = vi.hoisted(() => ({
  reveal: undefined as unknown,
  accountSection: undefined as unknown,
}));
vi.mock("./GeneralSettings", () => ({
  GeneralSettings: (props: { reveal?: unknown }) => {
    shown.reveal = props.reveal;
    return null;
  },
}));
vi.mock("./AccountDetail", () => ({
  AccountDetail: (props: { account: { id: string }; accountSection?: string }) => {
    shown.accountSection = props.accountSection;
    return createElement("div", {
      "data-testid": "detail",
      "data-account": props.account.id,
    });
  },
}));
vi.mock("./ConnectAccountDialog", () => ({
  ConnectAccountDialog: (props: {
    onClose(): void;
    onCreated(id: string): void;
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
          onClick: () => props.onCreated("a2"),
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

it("shows the one primary action and a plain empty sentence, without a repeated title", async () => {
  const read = vi.fn(async () => ({ snapshot: snapshot([]) }));
  act(() => root.render(createElement(AccountsScreen, props(read))));
  await flush();
  expect(element.querySelector("h2")).toBeNull();
  expect(element.textContent).toContain("No accounts yet. Connect one to start.");
  expect(
    [...element.querySelectorAll("button")].some(
      (button) => button.textContent === "Connect account",
    ),
  ).toBe(true);
});

it("lists each account by name and shows health text only when it needs attention", async () => {
  const accounts = [account("a1", { connection: "browser" }), account("a2", { connected: false })];
  act(() =>
    root.render(
      createElement(
        AccountsScreen,
        props(async () => ({ snapshot: snapshot(accounts) })),
      ),
    ),
  );
  await flush();
  const rows = element.querySelectorAll(".social-account-row");
  expect(rows).toHaveLength(2);
  expect(rows[0]?.textContent).toContain("Account a1");
  expect(rows[0]?.textContent).not.toContain("Connected");
  expect(rows[1]?.querySelector('[aria-label="Account status: Connection needed"]')).not.toBeNull();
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
  expect(element.textContent).not.toContain("No accounts yet.");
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
  const button = exactButton(element, "Test connection");
  await act(async () => button.click());
  expect(element.textContent).toContain(
    "This Resend key can only send email. The connection check could not verify it.",
  );
  await act(async () => button.click());
  expect(element.querySelector('[role="alert"]')?.textContent).toContain("Connection test failed.");
  expect(element.textContent).not.toContain("a-confidential-value");
  await act(async () => button.click());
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
  const button = exactButton(element, "Remove account");
  expect(
    element.querySelector('[aria-label="Reveal email"] [aria-hidden="true"]')?.textContent,
  ).toBe(sender.from);
  await act(async () => button.click());
  const dialog = () => document.body.querySelector('[role="dialog"]')!;
  expect(dialog().textContent).toContain("Remove Newsletter sender");
  expect(dialog().querySelector('[aria-label="Reveal email"]')).not.toBeNull();
  await act(async () => exactButton(dialog(), "Cancel").click());
  expect(accounts.remove).not.toHaveBeenCalled();
  await act(async () => button.click());
  await act(async () => exactButton(dialog(), "Remove account").click());
  expect(dialog().textContent).toContain("A sequence still uses this sender.");
  expect(element.textContent).toContain(sender.name);
  await act(async () => exactButton(dialog(), "Remove account").click());
  expect(vi.mocked(accounts.remove).mock.calls).toEqual([["sender"], ["sender"]]);
  expect(element.textContent).not.toContain(sender.name);
});

it("says why a new account cannot be connected while this computer cannot be reached", async () => {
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
  const reasons = [...element.querySelectorAll(".social-disabled-reason-text")].map(
    (node) => node.textContent,
  );
  expect(reasons).toContain("Could not reach this computer.");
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

it("shows unknown health and retry when intervention read fails", async () => {
  const input = props(async () => ({ snapshot: snapshot([account("a1")]) }));
  input.client.browser.needsHuman.list = vi.fn(async () => {
    throw new Error("offline");
  });
  act(() => root.render(createElement(AccountsScreen, input)));
  await flush();
  expect(element.textContent).toContain("Could not check whether accounts need your attention.");
  expect(
    element.querySelector('[aria-label="Account status: Connection status unknown"]'),
  ).not.toBeNull();
  expect(element.textContent).toContain("Try again");
});

it("displays connection mode badges, project counts and filters accounts needing attention", async () => {
  const accounts = [
    account("a1", {
      name: "API Account",
      connection: "oauth",
      connected: true,
      grants: { p1: ["read"], p2: ["publish"] },
    }),
    account("a2", {
      name: "Browser Account",
      connection: "browser",
      connected: false,
    }),
    account("a3", {
      name: "Token Bot",
      connection: "token",
      connected: true,
      paused: true,
    }),
  ];
  act(() =>
    root.render(
      createElement(
        AccountsScreen,
        props(async () => ({ snapshot: snapshot(accounts) })),
      ),
    ),
  );
  await flush();

  const rows = element.querySelectorAll(".social-account-row");
  expect(rows).toHaveLength(3);
  expect(rows[0]?.textContent).toContain("API");
  expect(rows[0]?.textContent).toContain("2 projects");
  expect(rows[1]?.textContent).toContain("Browser");
  expect(rows[1]?.textContent).toContain("Connection needed");
  expect(rows[2]?.textContent).toContain("Token");
  expect(rows[2]?.textContent).toContain("Paused");

  // Filter to "Needs attention" -> isolates only the unhealthy account
  const attentionButton = [...element.querySelectorAll("button")].find(
    (button) => button.textContent === "Needs attention",
  );
  expect(attentionButton).toBeTruthy();
  await act(async () => attentionButton?.click());

  const filtered = element.querySelectorAll(".social-account-row");
  expect(filtered).toHaveLength(1);
  expect(filtered[0]?.textContent).toContain("Browser Account");

  // Filter to "Paused" -> isolates paused account
  const pausedButton = [...element.querySelectorAll("button")].find(
    (button) => button.textContent === "Paused",
  );
  await act(async () => pausedButton?.click());
  const pausedRows = element.querySelectorAll(".social-account-row");
  expect(pausedRows).toHaveLength(1);
  expect(pausedRows[0]?.textContent).toContain("Token Bot");
});

it("applies an initial filter from navigation target", async () => {
  const accounts = [
    account("a1", { name: "Healthy One", connected: true }),
    account("a2", { name: "Broken One", connected: false }),
  ];
  act(() =>
    root.render(
      createElement(AccountsScreen, {
        ...props(async () => ({ snapshot: snapshot(accounts) })),
        target: { filter: "attention" },
      }),
    ),
  );
  await flush();

  const rows = element.querySelectorAll(".social-account-row");
  expect(rows).toHaveLength(1);
  expect(rows[0]?.textContent).toContain("Broken One");
});

it("renders a sibling Reconnect action and attention badge only for unhealthy accounts and opens detail on click", async () => {
  const accounts = [
    account("healthy", { name: "Healthy Account", connected: true }),
    account("disconnected", { name: "Disconnected Account", connected: false }),
    account("expired", { name: "Expired Account", connected: true, expiresAt: 1 }),
    account("waiting", { name: "Needs Human Account", connection: "browser", connected: true }),
  ];
  const input = props(async () => ({ snapshot: snapshot(accounts) }));
  input.client.browser.needsHuman.list = vi.fn(async () => ({
    items: [{ accountId: "waiting" }],
  })) as never;

  act(() => root.render(createElement(AccountsScreen, input)));
  await flush();

  const attentionBadge = element.querySelector('[data-tone="warning"]');
  expect(attentionBadge?.textContent).toBe("3 need attention");

  const items = [...element.querySelectorAll(".social-account-item")];
  expect(items).toHaveLength(4);

  const reconnectIn = (item: Element) =>
    [...item.querySelectorAll("button")].find((button) => button.textContent === "Reconnect");

  // Healthy account has no Reconnect button
  expect(reconnectIn(items[0]!)).toBeUndefined();

  // Disconnected, expired, and NEEDS_HUMAN accounts each have a sibling Reconnect button outside the row button
  for (const unhealthyItem of [items[1]!, items[2]!, items[3]!]) {
    const rowButton = unhealthyItem.querySelector(".social-account-row")!;
    const reconnect = reconnectIn(unhealthyItem);
    expect(reconnect).toBeTruthy();
    expect(rowButton.contains(reconnect!)).toBe(false);
  }

  // Clicking Reconnect on the disconnected account opens its AccountDetail
  await act(async () => reconnectIn(items[1]!)?.click());
  expect(element.querySelector('[data-testid="detail"]')?.getAttribute("data-account")).toBe(
    "disconnected",
  );
  await act(async () =>
    element.querySelector<HTMLButtonElement>('[data-testid="close-sheet"]')?.click(),
  );
  expect(element.querySelector('[data-testid="detail"]')).toBeNull();

  // Clicking Reconnect on the NEEDS_HUMAN account opens its AccountDetail
  await act(async () => reconnectIn(items[3]!)?.click());
  expect(element.querySelector('[data-testid="detail"]')?.getAttribute("data-account")).toBe(
    "waiting",
  );
});

it("hides the header attention badge when all accounts are healthy", async () => {
  const accounts = [account("healthy", { name: "Healthy Account", connected: true })];
  act(() =>
    root.render(
      createElement(
        AccountsScreen,
        props(async () => ({ snapshot: snapshot(accounts) })),
      ),
    ),
  );
  await flush();

  expect(element.querySelector('[data-tone="warning"]')).toBeNull();
});

it("passes navigation targets to the publishing lists and to the account's posting times", async () => {
  const base = props(async () => ({ snapshot: snapshot([account("a1")]) }));
  const open = async (target: unknown) => {
    act(() => root.render(createElement(AccountsScreen, { ...base, target })));
    await flush();
  };
  await open({ publishingSection: "feeds" });
  expect(shown.reveal).toEqual({ section: "feeds" });
  await open({ publishingSection: "unknown" });
  expect(shown.reveal).toBeUndefined();
  await open({ accountId: "a1", accountSection: "posting-times" });
  expect(shown.accountSection).toBe("posting-times");
});
