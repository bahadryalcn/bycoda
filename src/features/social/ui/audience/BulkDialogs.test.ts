// @vitest-environment happy-dom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Sequence } from "../../model/outreach";
import { BulkDialog, type BulkDialogProps } from "./BulkDialogs";
import {
  SEGMENT_LIST,
  STATIC_LIST,
  asClient,
  bodyText,
  buttonByText,
  clickButton,
  clientMock,
  deferred,
  fieldByLabel,
  flush,
  mountHost,
  pickOption,
  selectedLabel,
  setFieldValue,
  type ClientMock,
  type MountedHost,
} from "./audienceTestKit";

let host: MountedHost;

beforeEach(() => {
  host = mountHost();
});

afterEach(() => {
  host.unmount();
});

const people = [
  { id: "p1", name: "Ada Lovelace", tags: ["vip"] },
  { id: "p2", name: "Grace Hopper", tags: [] },
];

const sequence = {
  id: "seq1",
  name: "Spring follow-up",
  listId: "l9",
  steps: [],
  status: "draft",
  stopOnReply: true,
  pacing: { perHour: 10, perDay: 50, warmupDays: 0 },
  createdAt: 1,
} as Sequence;

function renderDialog(mock: ClientMock, overrides: Partial<BulkDialogProps> = {}) {
  const props: BulkDialogProps = {
    client: asClient(mock),
    action: "list",
    people,
    lists: [STATIC_LIST, SEGMENT_LIST],
    onClose: vi.fn(),
    onDone: vi.fn(),
    ...overrides,
  };
  host.render(createElement(BulkDialog, props));
  return props;
}

describe("BulkDialog list", () => {
  it.each(["list", "sequence"] as const)(
    "explains the Host's batch limit for %s",
    async (action) => {
      const mock = clientMock();
      renderDialog(mock, {
        action,
        people: Array.from({ length: 501 }, (_, index) => ({
          id: `person-${index}`,
          name: `Person ${index}`,
          tags: [],
        })),
      });
      await flush();
      expect(bodyText()).toContain("Select up to 500 people for this action.");
      const label = action === "list" ? "Add to list" : "Add to series";
      expect(buttonByText(label)?.getAttribute("aria-disabled")).toBe("true");
      clickButton(label);
      expect(mock.lists.addMembers).not.toHaveBeenCalled();
    },
  );

  it("states how many people are selected and starts on the first static list", async () => {
    renderDialog(clientMock());
    await flush();
    expect(bodyText()).toContain("2 selected");
    expect(selectedLabel("List")).toBe("Buyers");
    expect(buttonByText("Add to list")?.disabled).toBe(false);
  });

  it("explains that a list must be created when no static list exists", async () => {
    renderDialog(clientMock(), { lists: [SEGMENT_LIST] });
    await flush();
    expect(buttonByText("Add to list")?.getAttribute("aria-disabled")).toBe("true");
    expect(bodyText()).toContain("No lists yet.");
  });

  it("calls onDone after the action so the table can reload, and switches the footer to Done", async () => {
    const mock = clientMock();
    const props = renderDialog(mock);
    await flush();
    clickButton("Add to list");
    await flush();
    expect(mock.lists.addMembers).toHaveBeenCalledWith({ listId: "l1", personIds: ["p1", "p2"] });
    expect(props.onDone).toHaveBeenCalledTimes(1);
    clickButton("Done");
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("shows the Host error and stays open when the list cannot be updated", async () => {
    const mock = clientMock({
      lists: {
        ...clientMock().lists,
        addMembers: vi.fn(async () => {
          throw new Error("List is read only.");
        }),
      },
    });
    const props = renderDialog(mock);
    await flush();
    clickButton("Add to list");
    await flush();
    expect(bodyText()).toContain("Could not update the selected people.");
    expect(bodyText()).not.toContain("List is read only.");
    act(() =>
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Details: Could not update the selected people."]',
        )!
        .click(),
    );
    expect(bodyText()).toContain("List is read only.");
    expect(props.onDone).not.toHaveBeenCalled();
    expect(buttonByText("Add to list")).toBeTruthy();
  });

  it("blocks a second press while the first one is still running", async () => {
    const pending = deferred<{ added: number; skipped: number }>();
    const mock = clientMock({
      lists: { ...clientMock().lists, addMembers: vi.fn(() => pending.promise) },
    });
    renderDialog(mock);
    await flush();
    clickButton("Add to list");
    await flush();
    // A running button stays focusable but is aria-disabled and ignores clicks.
    expect(buttonByText("Add to list")?.getAttribute("aria-disabled")).toBe("true");
    expect(buttonByText("Cancel")?.disabled).toBe(true);
    clickButton("Add to list");
    await flush();
    expect(mock.lists.addMembers).toHaveBeenCalledTimes(1);
    pending.resolve({ added: 1, skipped: 1 });
    await flush();
    expect(bodyText()).toContain("1 added, 1 skipped");
  });
});

/** A client whose Host already holds these tags for each person. */
function clientWithStoredTags(stored: Record<string, string[]>) {
  const base = clientMock();
  return clientMock({
    people: {
      ...base.people,
      get: vi.fn(async (personId: string) => ({
        person: { id: personId, tags: stored[personId] ?? [] },
        interactions: [],
        enrollments: [],
        suppressed: false,
      })),
    },
  });
}

describe("BulkDialog tag", () => {
  it("trims the tag and keeps each person's other tags", async () => {
    const mock = clientWithStoredTags({ p1: ["vip"] });
    renderDialog(mock, { action: "tag" });
    await flush();
    expect(buttonByText("Add a tag")?.getAttribute("aria-disabled")).toBe("true");
    setFieldValue(fieldByLabel("Tag"), "  lead  ");
    clickButton("Add a tag");
    await flush();
    expect(mock.people.update).toHaveBeenCalledWith({
      personId: "p1",
      patch: { tags: ["vip", "lead"] },
    });
    expect(mock.people.update).toHaveBeenCalledWith({ personId: "p2", patch: { tags: ["lead"] } });
  });

  it("does not add a tag the person already has twice", async () => {
    const mock = clientWithStoredTags({ p1: ["vip"] });
    renderDialog(mock, {
      action: "tag",
      people: [{ id: "p1", name: "Ada Lovelace", tags: ["vip"] }],
    });
    await flush();
    setFieldValue(fieldByLabel("Tag"), "vip");
    clickButton("Add a tag");
    await flush();
    expect(mock.people.update).toHaveBeenCalledWith({ personId: "p1", patch: { tags: ["vip"] } });
  });
});

describe("BulkDialog failure report", () => {
  it("names each failed person and counts the failures past the display limit", async () => {
    const many = Array.from({ length: 22 }, (_, index) => ({
      id: `p${index}`,
      name: `Person ${index}`,
      tags: [],
    }));
    const mock = clientMock({
      people: {
        ...clientMock().people,
        update: vi.fn(async () => {
          throw new Error("Not allowed");
        }),
      },
    });
    renderDialog(mock, { action: "tag", people: many });
    await flush();
    setFieldValue(fieldByLabel("Tag"), "lead");
    clickButton("Add a tag");
    await flush();
    expect(bodyText()).toContain("Person 0: Failed");
    expect(bodyText()).toContain("Person 19: Failed");
    expect(bodyText()).not.toContain("Person 20: Failed");
    expect(bodyText()).not.toContain("Not allowed");
    act(() =>
      document
        .querySelector<HTMLButtonElement>('button[aria-label="Details: Person 0: Failed"]')!
        .click(),
    );
    expect(bodyText()).toContain("Not allowed");
    expect(bodyText()).toContain("And 2 more could not be updated.");
  });
});

describe("BulkDialog series", () => {
  it("says the series runs for its own list and adds the people to that list", async () => {
    const mock = clientMock({
      sequences: { ...clientMock().sequences, list: vi.fn(async () => ({ items: [sequence] })) },
    });
    renderDialog(mock, { action: "sequence" });
    await flush();
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="Help"]')!.click());
    expect(bodyText()).toContain("so the selected people are added to that list");
    pickOption("Message series", "Spring follow-up");
    clickButton("Add to series");
    await flush();
    expect(mock.lists.addMembers).toHaveBeenCalledWith({ listId: "l9", personIds: ["p1", "p2"] });
  });

  it("shows the Host error when the series cannot be loaded", async () => {
    const mock = clientMock({
      sequences: {
        ...clientMock().sequences,
        list: vi.fn(async () => {
          throw new Error("Sequences are unavailable.");
        }),
      },
    });
    renderDialog(mock, { action: "sequence" });
    await flush();
    expect(bodyText()).toContain("Could not read message series.");
    expect(bodyText()).not.toContain("Sequences are unavailable.");
    act(() =>
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Details: Could not read message series."]',
        )!
        .click(),
    );
    expect(bodyText()).toContain("Sequences are unavailable.");
    expect(buttonByText("Add to series")?.getAttribute("aria-disabled")).toBe("true");
  });
});
