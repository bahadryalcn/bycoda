import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { findWorkItemMentions } from "../../src/features/inbox/model/workItemRefs";
import type { WorkItemResult } from "../../src/shared/model/host-contracts/work-items";
import { REFERENCE_LIMITS } from "../sessions/message-references";
import { readMentionDetails, type WorkItemSources } from "./mention-details";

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
    expect.any(Function),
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
    expect.any(Function),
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
  const ports = sources();
  let waiting = () => true;
  let signal: AbortSignal | undefined;
  ports.desktop.mockImplementation((_input, stillWaiting) => {
    waiting = stillWaiting;
    return new Promise(() => {});
  });
  ports.github.mockImplementation((_id, _number, current) => {
    signal = current;
    return new Promise(() => {});
  });
  const read = readMentionDetails(findWorkItemMentions("@gh:#7 @jira:SHOP-1"), project, ports);
  await vi.advanceTimersByTimeAsync(REFERENCE_LIMITS.workItemMs - 1);
  expect(waiting()).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(await read).toEqual([null, null]);
  expect(waiting()).toBe(false);
  expect(signal?.aborted).toBe(true);
});
