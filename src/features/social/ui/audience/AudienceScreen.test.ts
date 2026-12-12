// @vitest-environment happy-dom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SocialScreenProps } from "../shell/screens";
import { AudienceScreen } from "./AudienceScreen";
import {
  asClient,
  bodyText,
  buttonByText,
  clientMock,
  clickButton,
  deferred,
  flush,
  mountHost,
  person,
  setFieldValue,
  type ClientMock,
  type MountedHost,
  SEGMENT_LIST,
} from "./audienceTestKit";

let host: MountedHost;
let mock: ClientMock;
const onNavigate = vi.fn();

function render(overrides: Partial<ClientMock> = {}) {
  mock = clientMock(overrides);
  const props: SocialScreenProps = {
    client: asClient(mock),
    machineId: "m1",
    shellState: { hostOnline: true, unreachable: false, aiStopped: false },
    active: true,
    onNavigate,
  };
  host.render(createElement(AudienceScreen, props));
}

beforeEach(() => {
  host = mountHost();
  onNavigate.mockClear();
});

afterEach(() => {
  host.unmount();
});

describe("AudienceScreen empty state", () => {
  it("shows one sentence and Fill with AI beside the toolbar Find people", async () => {
    render();
    await flush();
    await flush();
    expect(bodyText()).toContain("No people yet.");
    expect(
      [...document.querySelectorAll("button")].filter(
        (b) => b.textContent?.trim() === "Find people",
      ),
    ).toHaveLength(1);
    expect(buttonByText("Fill with AI")).toBeTruthy();
  });

  it("explains why Find people is unavailable when no account is connected", async () => {
    render({ snapshot: vi.fn(async () => ({ accounts: [] })) });
    await flush();
    await flush();
    expect(buttonByText("Find people")?.disabled).toBe(true);
    expect(bodyText()).toContain("Connect an account in Accounts & Settings first.");
  });

  it("opens the Find people dialog from the action", async () => {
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

  it("offers to clear an unsupported segment search without showing people outside the segment", async () => {
    const segment = { ...SEGMENT_LIST, filter: { query: "Ada" } };
    const base = clientMock();
    const list = vi.fn(async (input?: { search?: string; filter?: { query?: string } }) => {
      if (input?.search) throw new Error("Unknown or protected social field.");
      return { items: input?.filter?.query === "Ada" ? [person()] : [person({ name: "Grace" })] };
    });
    render({
      lists: { ...base.lists, list: vi.fn(async () => ({ items: [segment] })) },
      people: { ...base.people, list },
    });
    await flush();
    clickButton(segment.name);
    await flush();
    setFieldValue(
      document.querySelector<HTMLInputElement>('input[aria-label="Search people"]')!,
      "Grace",
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 270)));
    const notice = document.querySelector('[role="alert"]');
    expect(notice?.textContent).toContain("Update the Host to search within this segment.");
    expect(buttonByText("Grace")).toBeUndefined();
    expect(list).toHaveBeenLastCalledWith({ listId: segment.id, search: "Grace", limit: 100 });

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

  it("uses the shared framed search field for people", async () => {
    render({
      people: {
        list: vi.fn(async () => ({ items: [person({ id: "p1", name: "Ada" })] })),
        get: vi.fn(),
        update: vi.fn(),
        merge: vi.fn(),
        matchSuggestions: vi.fn(),
        delete: vi.fn(),
        export: vi.fn(),
      },
    });
    await flush();
    const search = document.querySelector<HTMLInputElement>('input[aria-label="Search people"]');
    expect(search?.getAttribute("data-search-appearance")).toBe("field");
  });
});
