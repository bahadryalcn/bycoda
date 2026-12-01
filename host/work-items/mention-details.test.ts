import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { findWorkItemMentions } from "../../src/features/inbox/model/workItemRefs";
import type { WorkItemResult } from "../../src/shared/model/host-contracts/work-items";
import { REFERENCE_LIMITS } from "../sessions/message-references";
import { readMentionDetails as readDetails, type WorkItemSources } from "./mention-details";

const project = { id: "shop", cwd: "/shop" };
const row = {
  kind: "issue" as const,
  repo: "acme/shop",
  number: 7,
  title: "Checkout fails",
  url: "https://github.com/acme/shop/issues/7",
  state: "OPEN",
  updatedAt: "",
  draft: false,
  body: "Description",
};
const sources = () => ({
  github: vi.fn<WorkItemSources["github"]>(async (): Promise<WorkItemResult> => ({
    items: [row],
    errors: [],
  })),
  desktop: vi.fn<WorkItemSources["desktop"]>(async ({ items }) =>
    items.map(() => ({ kind: "issue", body: "From the app", token: "private" })),
  ),
});
const github = {
  kind: "issue",
  title: "Checkout fails",
  state: "OPEN",
  url: "https://github.com/acme/shop/issues/7",
  body: "Description",
};
const app = { kind: "issue", body: "From the app" };
const readMentionDetails = (
  mentions: Parameters<typeof readDetails>[0],
  from: Parameters<typeof readDetails>[1],
  ports: WorkItemSources,
  stop = new AbortController().signal,
) => readDetails(mentions, from, ports, stop);

beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => {}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("reads GitHub on the Host and asks the app for the rest, in order, without extra fields", async () => {
  const ports = sources();
  const mentions = findWorkItemMentions("@jira:SHOP-1 @gh:acme/shop#7 @gl:acme/shop!2");
  expect(await readMentionDetails(mentions, project, ports)).toEqual([app, github, app]);
  expect(ports.github).toHaveBeenCalledExactlyOnceWith("shop", 7, expect.any(AbortSignal));
  expect(ports.desktop).toHaveBeenCalledExactlyOnceWith(
    {
      cwd: "/shop",
      items: [
        { provider: "jira", ref: "SHOP-1" },
        { provider: "gitlab", ref: "acme/shop!2" },
      ],
    },
    expect.any(AbortSignal),
  );
});

it("gives no GitHub item of another repository", async () => {
  const mentions = findWorkItemMentions("@gh:acme/private#7 @gh:#7");
  expect(await readMentionDetails(mentions, project, sources())).toEqual([null, github]);
});

it("reads no code host for a chat without a project", async () => {
  const ports = sources();
  const mentions = findWorkItemMentions("@gh:acme/shop#7 @gl:acme/shop#2 @ado:shop#3 @ln:SHOP-4");
  expect(await readMentionDetails(mentions, null, ports)).toEqual([null, null, null, app]);
  expect(ports.github).not.toHaveBeenCalled();
  expect(ports.desktop).toHaveBeenCalledExactlyOnceWith(
    { cwd: null, items: [{ provider: "linear", ref: "SHOP-4" }] },
    expect.any(AbortSignal),
  );
});

it("keeps what one source read when the other fails at once or answers badly", async () => {
  const mentions = findWorkItemMentions("@gh:#7 @jira:SHOP-1");
  const ports = sources();
  ports.desktop.mockImplementation(() => {
    throw new Error("Desktop relay is offline.");
  });
  expect(await readMentionDetails(mentions, project, ports)).toEqual([github, null]);
  for (const answer of [null, [], [{ kind: "issue" }], [app, app]]) {
    ports.desktop.mockImplementation(async () => answer);
    expect(await readMentionDetails(mentions, project, ports)).toEqual([github, null]);
  }
  ports.desktop.mockImplementation(async () => [app]);
  ports.github.mockRejectedValue(new Error("gh failed"));
  expect(await readMentionDetails(mentions, project, ports)).toEqual([null, app]);
});

it("leaves out a name the app would refuse, and keeps the others", async () => {
  const mentions = findWorkItemMentions(`@jira:${"x".repeat(501)} @jira:SHOP-1`);
  expect(await readMentionDetails(mentions, project, sources())).toEqual([null, app]);
});

it("stops waiting at the time limit and tells the sources that nobody waits", async () => {
  vi.useFakeTimers();
  const { ports, state } = hanging();
  const read = readMentionDetails(findWorkItemMentions("@gh:#7 @jira:SHOP-1"), project, ports);
  await vi.advanceTimersByTimeAsync(REFERENCE_LIMITS.workItemMs - 1);
  expect(state.waiting()).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(await read).toEqual([null, null]);
  expect(state.waiting()).toBe(false);
  expect(state.signal?.aborted).toBe(true);
});

it("tells the sources at once when the message is not sent any more", async () => {
  vi.useFakeTimers();
  const { ports, state } = hanging();
  const stop = new AbortController();
  const read = readMentionDetails(
    findWorkItemMentions("@gh:#7 @jira:SHOP-1"),
    project,
    ports,
    stop.signal,
  );
  expect(state.waiting()).toBe(true);
  stop.abort();
  expect(state.waiting()).toBe(false);
  expect(state.signal?.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(REFERENCE_LIMITS.workItemMs);
  await read;
});

it("keeps a known link, and only the link, of an item the app could not read", async () => {
  const ports = sources();
  const url = "https://tracker.test/SHOP-1";
  ports.desktop.mockResolvedValue([{ url, email: "private" }, app]);
  const mentions = findWorkItemMentions("@jira:SHOP-1 @jira:SHOP-2");
  expect(await readMentionDetails(mentions, project, ports)).toEqual([{ url }, app]);
});

/** Sources that never answer, and what they were told. */
function hanging() {
  const ports = sources();
  const state: { waiting: () => boolean; signal?: AbortSignal } = { waiting: () => true };
  ports.desktop.mockImplementation((_input, signal) => {
    state.waiting = () => !signal.aborted;
    return new Promise(() => {});
  });
  ports.github.mockImplementation((_id, _number, signal) => {
    state.signal = signal;
    return new Promise(() => {});
  });
  return { ports, state };
}
