// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withQueryClient } from "../../../../../../tests/browser/support/queryTest";
import type { BestTimesResult, PostingSlots } from "../../../model/publishingKit";
import type { SocialAccount } from "../../../model/social";
import type { SocialClient } from "../../../model/socialClient";
import { PostingTimes } from "./PostingTimes";

const Component = withQueryClient(PostingTimes);
let element: HTMLDivElement, root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});

const slots: PostingSlots = {
  accountId: "a1",
  timeZone: "Europe/Istanbul",
  slots: [{ days: [1, 2, 3, 4, 5], time: "09:00" }],
  isDefault: false,
};
const best: BestTimesResult = {
  accountId: "a1",
  timeZone: "Europe/Istanbul",
  times: [
    { day: 6, hour: 9, posts: 4, score: 1.8 },
    { day: 2, hour: 20, posts: 3, score: 1.4 },
  ],
  posts: 30,
  enough: true,
  minimumPosts: 20,
};

type Handler = (input?: Record<string, unknown>) => unknown;

function fakeClient(handlers: Record<string, Handler> = {}) {
  const answers: Record<string, Handler> = {
    "slots.list": () => [slots],
    "metrics.bestTimes": () => best,
    ...handlers,
  };
  const request = vi.fn(async (action: string, input?: Record<string, unknown>) => {
    const answer = answers[action];
    if (!answer) throw new Error(`Unexpected ${action}`);
    return answer(input);
  });
  return {
    client: { request } as unknown as SocialClient,
    inputs: (action: string) =>
      request.mock.calls.filter(([name]) => name === action).map(([, input]) => input),
  };
}

async function flush() {
  for (let round = 0; round < 3; round += 1)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

async function mount(client: SocialClient, disabled = false) {
  await act(async () =>
    root.render(
      createElement(Component, {
        client,
        account: { id: "a1", name: "Studio" } as SocialAccount,
        disabled,
      }),
    ),
  );
  await flush();
}

const buttons = (label: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].filter(
    (item) => item.getAttribute("aria-label") === label || item.textContent?.trim() === label,
  );
const click = async (target: HTMLElement) => {
  await act(async () => target.click());
  await flush();
};
const isOff = (target: HTMLButtonElement) =>
  target.disabled || target.getAttribute("aria-disabled") === "true";
const dayToggles = () => [...element.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")];

it("adds best times to the draft and saves them once, keeping the draft when the save fails", async () => {
  let fail = true;
  const fake = fakeClient({
    "slots.save": (input) => {
      if (fail) throw new Error("Busy.");
      return { ...slots, ...input };
    },
  });
  await mount(fake.client);
  expect(isOff(buttons("Save posting times")[0])).toBe(true);

  // Saturday 09:00 joins the row of that hour, Tuesday 20:00 gets its own.
  for (const add of buttons("Add", element)) await click(add);
  for (const add of [...element.querySelectorAll<HTMLButtonElement>("button")].filter(
    (item) => item.textContent?.trim() === "Add" && !isOff(item),
  ))
    await click(add);
  await click(buttons("Save posting times")[0]);
  const input = {
    accountId: "a1",
    timeZone: "Europe/Istanbul",
    slots: [
      { days: [1, 2, 3, 4, 5, 6], time: "09:00" },
      { days: [2], time: "20:00" },
    ],
  };
  expect(fake.inputs("slots.save")).toEqual([input]);
  expect(element.textContent).toContain("The posting times could not be saved. Try again.");
  expect(dayToggles().filter((btn) => btn.getAttribute("aria-pressed") === "true")).toHaveLength(7);

  fail = false;
  await click(buttons("Save posting times")[0]);
  expect(fake.inputs("slots.save")).toEqual([input, input]);
  expect(isOff(buttons("Save posting times")[0])).toBe(true);
});

it("changes weekdays and removes a time without writing before Save", async () => {
  const fake = fakeClient({ "slots.save": (input) => ({ ...slots, ...input }) });
  await mount(fake.client);
  await click(dayToggles()[0]);
  expect(fake.inputs("slots.save")).toEqual([]);
  await click(buttons("Save posting times")[0]);
  expect(fake.inputs("slots.save")).toEqual([
    {
      accountId: "a1",
      timeZone: "Europe/Istanbul",
      slots: [{ days: [2, 3, 4, 5], time: "09:00" }],
    },
  ]);

  await click(buttons("Remove 09:00")[0]);
  await click(buttons("Save posting times")[0]);
  expect(element.textContent).toContain("Add at least one posting time.");
  expect(fake.inputs("slots.save")).toHaveLength(1);
});

it("says how many measured posts are missing instead of offering best times", async () => {
  const fake = fakeClient({
    "metrics.bestTimes": () => ({ ...best, times: [], posts: 12, enough: false }),
  });
  await mount(fake.client);
  expect(element.textContent).toContain("8 more measured posts are needed.");
  expect(
    [...element.querySelectorAll("button")].some((item) => item.textContent?.trim() === "Add"),
  ).toBe(false);
});

it("returns to the defaults only after a confirmation", async () => {
  let stored = slots;
  const fake = fakeClient({
    "slots.list": () => [stored],
    "slots.reset": () => (stored = { ...slots, isDefault: true }),
  });
  await mount(fake.client);
  await click(buttons("Use defaults")[0]);
  expect(fake.inputs("slots.reset")).toEqual([]);
  const dialog = document.querySelector('[role="dialog"], [role="alertdialog"]')!;
  await click(buttons("Use defaults", dialog)[0]);
  expect(fake.inputs("slots.reset")).toEqual([{ accountId: "a1" }]);
  // With the defaults in use there is nothing to return to, and the button stays in place to say so.
  expect(isOff(buttons("Use defaults", element)[0])).toBe(true);
});

it("adds a time to an account that uses the defaults and saves it once it has an hour", async () => {
  const fake = fakeClient({ "slots.list": () => [{ ...slots, isDefault: true }] });
  await mount(fake.client);
  await click(buttons("Add time")[0]);
  expect(dayToggles()).toHaveLength(14);
  await click(buttons("Save posting times")[0]);
  expect(element.textContent).toContain("Choose an hour for every posting time.");
  expect(fake.inputs("slots.save")).toEqual([]);
  await click(buttons("Discard changes")[0]);
  expect(dayToggles()).toHaveLength(7);
});

it("shows the times but locks every change while the Host is offline", async () => {
  const fake = fakeClient();
  await mount(fake.client, true);
  expect(dayToggles()).toHaveLength(7);
  expect(dayToggles().every((btn) => isOff(btn))).toBe(true);
  for (const label of ["Save posting times", "Add time", "Use defaults"])
    expect(isOff(buttons(label)[0]), label).toBe(true);
});
