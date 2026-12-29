// @vitest-environment happy-dom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SocialScreenProps } from "../shell/screens";
import { AudienceScreen } from "./AudienceScreen";
import {
  ACCOUNT,
  asClient,
  bodyText,
  buttonByText,
  clientMock,
  clickButton,
  deferred,
  flush,
  mountHost,
  person,
  pickList,
  setFieldValue,
  toggleSearchableOptions,
  type ClientMock,
  type MountedHost,
  SEGMENT_LIST,
} from "./audienceTestKit";

let host: MountedHost;
let mock: ClientMock;
const onNavigate = vi.fn();
const openChat = vi.fn();

function render(overrides: Partial<ClientMock> = {}, extra: Partial<SocialScreenProps> = {}) {
  mock = clientMock(overrides);
  const props: SocialScreenProps = {
    client: asClient(mock),
    machineId: "m1",
    shellState: { hostOnline: true, unreachable: false, aiStopped: false },
    active: true,
    onNavigate,
    openChat,
    ...extra,
  };
  host.render(createElement(AudienceScreen, props));
  return props;
}

beforeEach(() => {
  host = mountHost();
  onNavigate.mockClear();
  openChat.mockClear();
});

afterEach(() => {
  host.unmount();
});

describe("AudienceScreen empty state", () => {
  it("shows a single page empty state with Find people, Import people and Ask AI when empty", async () => {
    render();
    await flush();
    await flush();
    expect(bodyText()).toContain("No people yet");
    expect(
      [...document.querySelectorAll("button")].filter(
        (b) => b.textContent?.trim() === "Find people",
      ),
    ).toHaveLength(1);
    expect(buttonByText("Import people")).toBeTruthy();
    expect(document.querySelector('input[aria-label="Search people"]')).toBeNull();

    clickButton("Ask AI");
    expect(openChat).toHaveBeenCalledWith(
      "Find people who commented on my recent posts and add them to Commenters",
    );
  });

  it("hides Ask AI when chat is unavailable", async () => {
    render({}, { openChat: undefined });
    await flush();
    await flush();
    expect(buttonByText("Ask AI")).toBeUndefined();
  });

  it("offers Connect account directly when no account exists", async () => {
    render({ snapshot: vi.fn(async () => ({ accounts: [] })) });
    await flush();
    await flush();
    expect(bodyText()).toContain("No accounts yet");
    expect(buttonByText("Find people")).toBeUndefined();
    clickButton("Connect account");
    expect(onNavigate).toHaveBeenCalledWith("accounts", { connect: true });
  });

  it("distinguishes accounts that are not connected yet from zero accounts", async () => {
    render({
      snapshot: vi.fn(async () => ({ accounts: [{ ...ACCOUNT, connected: false }] })),
    });
    await flush();
    await flush();
    expect(bodyText()).toContain("No connected accounts");
    clickButton("Connect account");
    expect(onNavigate).toHaveBeenCalledWith("accounts", { connect: true });
  });

  it("opens the Find people dialog from the empty state action", async () => {
    render();
    await flush();
    await flush();
    clickButton("Find people");
    await flush();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Find people");
  });
});

describe("AudienceScreen people table", () => {
  it("hides previous people and their pagination while a new search is pending", async () => {
    const pending = deferred<{ items: ReturnType<typeof person>[] }>();
    const list = vi
      .fn()
      .mockResolvedValueOnce({ items: [person({ name: "Grace" })], next: "previous" })
      .mockReturnValue(pending.promise);
    render({ people: { ...clientMock().people, list } });
    await flush();
    await flush();
    expect(bodyText()).toContain("Grace");

    setFieldValue(
      document.querySelector<HTMLInputElement>('input[aria-label="Search people"]')!,
      "ada",
    );
    expect(bodyText()).not.toContain("Grace");
    expect(buttonByText("Load more people")).toBeUndefined();
    expect(document.querySelector('[role="status"][aria-label="Loading people…"]')).not.toBeNull();

    await act(async () => pending.resolve({ items: [person({ name: "Ada" })] }));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 270)));
    expect(bodyText()).toContain("Ada");
  });

  it("keeps loaded people and their selection when a later page fails, then retries that cursor", async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({ items: [person({ name: "Grace" })], next: "second" })
      .mockRejectedValueOnce(new Error("Timeout"))
      .mockResolvedValueOnce({ items: [person({ id: "p2", name: "Ada" })] });
    render({ people: { ...clientMock().people, list } });
    await flush();
    await flush();
    const row = document.querySelector<HTMLInputElement>('input[aria-label="Select Grace"]');
    act(() => row!.click());
    clickButton("Load more people");
    await flush();
    expect(bodyText()).toContain("Grace");
    expect(bodyText()).toContain("1 selected");
    expect(bodyText()).toContain("Could not load more people.");

    clickButton("Try again");
    await flush();
    expect(list.mock.calls.map(([input]) => input.cursor)).toEqual([undefined, "second", "second"]);
    expect(bodyText()).toContain("Ada");
    expect(bodyText()).not.toContain("Could not load more people.");
  });

  it("offers to clear an unsupported smart list search without showing people outside it", async () => {
    const smartList = { ...SEGMENT_LIST, filter: { query: "Ada" } };
    const base = clientMock();
    const list = vi.fn(async (input?: { search?: string; filter?: { query?: string } }) => {
      if (input?.search) throw new Error("Unknown or protected social field.");
      return { items: input?.filter?.query === "Ada" ? [person()] : [person({ name: "Grace" })] };
    });
    render({
      lists: { ...base.lists, list: vi.fn(async () => ({ items: [smartList] })) },
      people: { ...base.people, list },
    });
    await flush();
    await flush();
    pickList(smartList.name);
    await flush();
    setFieldValue(
      document.querySelector<HTMLInputElement>('input[aria-label="Search people"]')!,
      "Grace",
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 270)));
    const notice = document.querySelector('[role="alert"]');
    expect(notice?.textContent).toContain(
      "Update bycoda on this computer to search within this smart list.",
    );
    expect(buttonByText("Grace")).toBeUndefined();
    expect(list).toHaveBeenLastCalledWith({ listId: smartList.id, search: "Grace", limit: 100 });

    act(() => notice?.querySelector<HTMLButtonElement>("button")?.click());
    await flush();
    expect(buttonByText("Ada")).toBeTruthy();
    expect(buttonByText("Grace")).toBeUndefined();
  });

  it("renders the people and counts a select-all as the selection", async () => {
    render({
      people: {
        list: vi.fn(async () => ({
          items: [person({ id: "p1", name: "Ada" }), person({ id: "p2", name: "Grace" })],
        })),
        get: vi.fn(),
        update: vi.fn(),
        merge: vi.fn(),
        matchSuggestions: vi.fn(),
        delete: vi.fn(),
        export: vi.fn(),
      },
    });
    await flush();
    await flush();
    expect(bodyText()).toContain("Ada");
    expect(bodyText()).toContain("Grace");

    const selectAll = document.querySelector<HTMLInputElement>(
      'input[aria-label="Select all people on this page"]',
    );
    expect(selectAll).toBeTruthy();
    selectAll!.click();
    await flush();
    expect(bodyText()).toContain("2 selected");
  });

  it("filters people live from the Filter popover, exposes tooltip and count, and offers Save as smart list", async () => {
    const list = vi.fn(async () => ({ items: [person({ id: "p1", name: "Ada" })] }));
    render({ people: { ...clientMock().people, list } });
    await flush();
    await flush();

    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="Filter people"]');
    expect(trigger).toBeTruthy();
    expect(trigger!.hasAttribute("data-tooltip-owner")).toBe(true);
    act(() => trigger!.click());
    toggleSearchableOptions("Status", "Replied");
    await flush();

    expect(list).toHaveBeenLastCalledWith({ filter: { stages: ["replied"] }, limit: 100 });
    expect(trigger!.textContent?.trim()).toBe("1");
    expect(document.querySelector('button[aria-label="Clear filters"]')).toBeTruthy();
    clickButton("Save as smart list…");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("New smart list");
    expect(bodyText()).toContain("Stage Replied");
  });

  it("uses the shared framed search field and no inner tabs", async () => {
    render({
      people: {
        ...clientMock().people,
        list: vi.fn(async () => ({ items: [person({ id: "p1", name: "Ada" })] })),
      },
    });
    await flush();
    await flush();
    const search = document.querySelector<HTMLInputElement>('input[aria-label="Search people"]');
    expect(search?.getAttribute("data-search-appearance")).toBe("field");
    expect(document.querySelector('[role="tablist"]')).toBeNull();
  });

  it("opens a deep-linked person from target once", async () => {
    const base = clientMock();
    render(
      { people: { ...base.people, list: vi.fn(async () => ({ items: [person({ id: "p1" })] })) } },
      { target: { personId: "p1" } },
    );
    await flush();
    await flush();
    expect(mock.people.get).toHaveBeenCalledWith("p1");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Ada");
  });
});
