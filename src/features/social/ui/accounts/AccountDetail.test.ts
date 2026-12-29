// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SocialAccount, SocialSnapshot } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { AccountDetail, type AccountDetailProps } from "./AccountDetail";

type Seen = Record<string, Record<string, unknown>>;
const seen = vi.hoisted((): Seen => ({}));
const confirmRequests = vi.hoisted(() => [] as { title: string; danger?: boolean }[]);
const confirmAnswer = vi.hoisted(() => ({ accept: true }));

vi.mock("../../../../shared/ui/ConfirmDialog", () => ({
  useConfirm: () => ({
    confirm: async (request: {
      title: string;
      danger?: boolean;
      onConfirm?: () => Promise<void>;
    }) => {
      confirmRequests.push(request);
      if (!confirmAnswer.accept) return false;
      await request.onConfirm?.();
      return true;
    },
    dialog: null,
  }),
}));
vi.mock("../../../../shared/ui/DropdownMenu", () => ({
  DropdownMenu: (props: {
    items: { id: string; label: string; disabled?: boolean }[];
    onPick: (id: string) => void;
  }) =>
    createElement(
      "div",
      null,
      ...props.items
        .filter((item) => item.id)
        .map((item) =>
          createElement(
            "button",
            {
              key: item.id,
              "data-menu": item.id,
              disabled: item.disabled,
              onClick: () => props.onPick(item.id),
            },
            item.label,
          ),
        ),
    ),
}));
const record = vi.hoisted(() => (name: string) => (props: Record<string, unknown>) => {
  seen[name] = props;
  return null;
});
vi.mock("./AccountConnection", () => ({ AccountConnection: record("connection") }));
vi.mock("./AccountSignInPanel", () => ({ AccountSignInPanel: record("signIn") }));
vi.mock("../browser/NeedsHumanList", () => ({ NeedsHumanList: record("waiting") }));
vi.mock("./publishing/PostingTimes", () => ({ PostingTimes: record("times") }));
vi.mock("./platform/AccountTools", () => ({
  AccountTools: record("tools"),
  hasAccountTools: (account: { platform: string }) => account.platform === "linkedin",
}));

let element: HTMLDivElement, root: Root;

beforeEach(() => {
  for (const key of Object.keys(seen)) delete seen[key];
  confirmRequests.length = 0;
  confirmAnswer.accept = true;
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
});

const account = (patch: Partial<SocialAccount> = {}): SocialAccount =>
  ({
    id: "a1",
    platform: "instagram",
    platformId: "ig-1",
    name: "Studio",
    accountType: "professional",
    connection: "oauth",
    connected: true,
    paused: false,
    scopes: [],
    grants: {},
    executorId: "e1",
    ...patch,
  }) as unknown as SocialAccount;

const DEFAULT_LEVELS = { publish: "approve", reply: "suggest" };

/** Answers the reads of the rows; `request` sees only what the owner changes. */
function fakeClient(request = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({}))) {
  return {
    request: (action: string, input?: unknown) => {
      if (action === "autonomy.get") return Promise.resolve({ levels: DEFAULT_LEVELS });
      if (action === "slots.list")
        return Promise.resolve([
          { accountId: "a1", slots: [{ days: [0, 1, 2, 3, 4, 5, 6], time: "09:00" }] },
        ]);
      return request(action, input);
    },
    sectionSnapshot: vi.fn(async () => ({
      snapshot: {
        rules: [
          { id: "r1", accountId: "a1", enabled: true },
          { id: "r2", accountId: "a1", enabled: false },
          { id: "r3", accountId: "other", enabled: true },
        ],
      },
    })),
  } as unknown as SocialClient;
}

async function render(
  props: Partial<Omit<AccountDetailProps, "account">> & {
    account?: SocialAccount;
    request?: ReturnType<typeof vi.fn>;
    status?: string;
  } = {},
) {
  const { request, status, ...rest } = props;
  const onChanged = vi.fn();
  const onNavigate = vi.fn();
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(AccountDetail, {
          client: fakeClient(request as never),
          machineId: "m1",
          account: account(),
          snapshot: {
            executorId: "e1",
            hostOnline: true,
            capabilities: status
              ? { a1: [{ operation: "publish", status, reason: "", reasonCode: "", scopes: [] }] }
              : {},
          } as unknown as SocialSnapshot,
          projects: [],
          needsHuman: false,
          hostOnline: true,
          onChanged,
          onNavigate,
          ...rest,
        }),
      ),
    ),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  return { onChanged, onNavigate };
}

const button = (text: string) =>
  [...element.querySelectorAll("button")].find((node) => node.textContent?.startsWith(text));
const summary = (text: string) =>
  [...element.querySelectorAll("summary")].find((node) => node.textContent?.startsWith(text));
const menu = (id: string) => {
  // The overflow menu mounts on demand, like the real one.
  if (!element.querySelector("[data-menu]"))
    act(() =>
      element.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')?.click(),
    );
  return element.querySelector<HTMLButtonElement>(`button[data-menu="${id}"]`);
};

it("answers each question on its row before the row is opened", async () => {
  const { onNavigate } = await render({ status: "available" });
  expect(button("What AI may do")?.textContent).toContain(
    "Posts: Asks me · Answers: Only prepares",
  );
  expect(summary("Posting times")?.textContent).toMatch(/Every day 0?9:00/);
  expect(button("Rules")?.textContent).toContain("1 reply rule is on");
  expect(summary("Connection")?.textContent).toContain("API · Post");
  act(() => button("What AI may do")?.click());
  expect(onNavigate).toHaveBeenLastCalledWith("rules", { view: "ai", accountId: "a1" });
  act(() => button("Rules")?.click());
  expect(onNavigate).toHaveBeenLastCalledWith("rules", { view: "rules", accountId: "a1" });
});

it("loads a row's body only when it is opened", async () => {
  await render();
  expect(seen.times).toBeUndefined();
  expect(seen.connection).toBeUndefined();
  const row = summary("Posting times")!.closest("details")!;
  const toggle = (open: boolean) =>
    act(async () => {
      row.open = open;
      row.dispatchEvent(new Event("toggle"));
    });
  await toggle(true);
  expect(seen.times?.account).toBeDefined();
  expect(seen.connection).toBeUndefined();
});

it("opens the section another screen asked for", async () => {
  await render({ accountSection: "posting-times" });
  expect(seen.times).toBeDefined();
  expect(seen.connection).toBeUndefined();
});

it("puts the sign-in first when access is lost and nowhere else", async () => {
  await render({ status: "expired", startSignIn: true, accountSection: "connection" });
  expect(element.textContent).toContain("Signed out of Instagram");
  expect(seen.signIn?.autoStart).toBe(true);
  expect(seen.connection?.signInAbove).toBe(true);
});

it("does not say Connected while the last connection check failed", async () => {
  await render({ accountSection: "connection", status: "available" });
  const status = () => element.querySelector(".social-detail-status")?.textContent;
  const report = seen.connection!.onCheckFailed as (failed: boolean) => void;
  expect(status()).toContain("Connected");
  act(() => report(true));
  expect(status()).not.toContain("Connected");
  expect(status()).toContain("Connection needs a retry");
  act(() => report(false));
  expect(status()).toContain("Connected");
});

it("shows no sign-in block for a healthy account", async () => {
  await render({ status: "available" });
  expect(seen.signIn).toBeUndefined();
  expect(element.textContent).toContain("Instagram · Connected");
});

it("shows only this account's waiting page", async () => {
  await render({ needsHuman: true, status: "available" });
  expect(seen.waiting?.accountId).toBe("a1");
  expect(seen.signIn).toBeUndefined();
});

it("keeps the platform's tools in their own tab and mounts them when it is chosen", async () => {
  await render();
  expect(element.querySelector('[role="tab"]')).toBeNull();
  await render({ account: account({ platform: "linkedin" }) });
  const tab = [...element.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (node) => node.textContent === "Tools",
  );
  expect(seen.tools).toBeUndefined();
  await act(async () => tab?.click());
  expect(seen.tools).toBeDefined();
});

it("tells the connection row whether the account lives on this computer", async () => {
  await render({ account: account({ executorId: "other" }), accountSection: "connection" });
  expect(seen.connection?.onThisComputer).toBe(false);
});

it("pauses the account from the menu and refreshes", async () => {
  const request = vi.fn(async () => ({}));
  const { onChanged } = await render({ request });
  const item = menu("pause");
  expect(item?.textContent).toBe("Pause account");
  await act(async () => item?.click());
  expect(request).toHaveBeenCalledExactlyOnceWith("accounts.pause", {
    accountId: "a1",
    paused: true,
  });
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it("offers Resume in the open for a paused account", async () => {
  const request = vi.fn(async () => ({}));
  await render({ request, account: account({ paused: true }) });
  expect(element.textContent).toContain("Nothing is sent from this account while it is paused.");
  await act(async () => button("Resume")?.click());
  expect(request).toHaveBeenCalledExactlyOnceWith("accounts.pause", {
    accountId: "a1",
    paused: false,
  });
});

it("shows the failure and does not refresh when the Host refuses to pause", async () => {
  const request = vi.fn(async () => {
    throw new Error("The Host is busy.");
  });
  const { onChanged } = await render({ request });
  const item = menu("pause");
  await act(async () => item?.click());
  expect(element.querySelector('[role="alert"]')?.textContent).toContain(
    "The account could not be changed. Try again.",
  );
  expect(document.body.textContent).not.toContain("The Host is busy.");
  expect(onChanged).not.toHaveBeenCalled();
});

it("removes a connection only after a danger confirmation", async () => {
  const request = vi.fn(async () => ({}));
  confirmAnswer.accept = false;
  const { onChanged } = await render({ request });
  const item = menu("remove");
  await act(async () => item?.click());
  expect(confirmRequests[0]).toMatchObject({
    danger: true,
    title: "Remove the connection of Studio?",
  });
  expect(request).not.toHaveBeenCalled();
  confirmAnswer.accept = true;
  const again = menu("remove");
  await act(async () => again?.click());
  expect(request).toHaveBeenCalledExactlyOnceWith("accounts.disconnect", { accountId: "a1" });
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it("has nothing to remove for an account that is not connected", async () => {
  await render({ account: account({ connected: false }) });
  expect(menu("remove")?.disabled).toBe(true);
});

it("disables the changes while the Host is offline and leaves the notice to the shell", async () => {
  await render({ hostOnline: false, accountSection: "connection" });
  expect(menu("pause")?.disabled).toBe(true);
  expect(menu("remove")?.disabled).toBe(true);
  expect(seen.connection?.disabled).toBe(true);
  expect(element.textContent).not.toContain("Could not reach this computer.");
});
