// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { fixture, owner, runCleanups } from "../../../../../host/social/social-test-support";
import type { SocialDraft, SocialJob } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { readReview } from "../inbox/ReplyReview";
import { OverviewScreen } from "./OverviewScreen";

afterEach(runCleanups);

type TestHost = Awaited<ReturnType<typeof fixture>>;

function reviewClient(host: TestHost) {
  const request: SocialClient["request"] = (action, input, id) =>
    host.call(action, input, owner, id);
  const client = {
    request,
    sectionSnapshot: (query: Record<string, unknown>) => request("workspace.snapshot", query),
    ai: { actions: async () => ({ items: [] }) },
  } as unknown as SocialClient;

  return client;
}

async function afterRestart(
  host: TestHost,
  check: (view: {
    rows: () => HTMLElement[];
    send: (row: HTMLElement, draft: SocialDraft, cancelled?: boolean) => Promise<void>;
  }) => Promise<void>,
) {
  const client = reviewClient(host);
  await host.restart();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const needs = () => container.querySelector('section[aria-label="Needs you"]');
  const button = (name: string, area: ParentNode = document) =>
    [...area.querySelectorAll("button")].find((b) => b.textContent === name)!;
  const waitFor = async (check: () => void) =>
    vi.waitFor(
      async () => {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
        });
        check();
      },
      { interval: 5, timeout: 2000 },
    );
  try {
    await act(async () =>
      root.render(
        createElement(OverviewScreen, {
          client,
          machineId: "restart",
          active: true,
          onNavigate: vi.fn(),
          projectId: host.a.id,
          shellState: { hostOnline: true, unreachable: false, aiStopped: false, sendingOn: true },
        }),
      ),
    );

    const rows = () => [...(needs()?.querySelectorAll("li") ?? [])];
    await waitFor(() => expect(needs()?.textContent).toContain("Approved, not sent"));
    await check({
      rows,
      send: async (row, draft, cancelled) => {
        expect(row.textContent).toContain("Approved, not sent");
        await act(async () => button("Review", row).click());
        await waitFor(() => expect(button("Send approved reply")).toBeDefined());

        const preview = document.querySelector('[role="dialog"]')?.textContent;
        expect(preview).toContain(draft.text);
        if (cancelled) expect(preview).toContain("An earlier reply was cancelled");
        await act(async () => button("Send approved reply").click());
        await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());

        await waitFor(() =>
          expect(rows().some((item) => item.textContent?.includes(draft.text))).toBe(false),
        );
      },
    });
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
}

it.each([0, 100])(
  "discovers and sends an approved replacement once after restart (clock delta %i)",
  async (delta) => {
    const host = await fixture();
    const account = await host.account(),
      thread = await host.thread(account);
    const client = reviewClient(host);
    const make = (text: string) =>
      host.call<SocialDraft>("replies.draft", { threadId: thread.id, text });
    const original = await make("First");
    await host.approveDraft(original.id);
    const cancelled = await host.call<SocialJob>("replies.send", { id: original.id });
    await host.call("jobs.cancel", { id: cancelled.id });
    host.clock.value += delta;
    const draft = await make("Explicit replacement");
    const { reviewedCancellations } = await readReview(client, {
      draft,
      accountName: account.name,
    });
    expect(reviewedCancellations).toEqual([cancelled.id]);
    await host.call("drafts.approve", {
      id: draft.id,
      reviewedDraft: draft,
      reviewedCancellations,
    });

    await afterRestart(host, async ({ rows, send }) => {
      const matches = rows().filter((item) => item.textContent?.includes(draft.text));
      expect(matches).toHaveLength(1);
      await send(matches[0], draft, true);
    });
    await host.enable();
    await host.social.tick();
    await host.social.tick();
    expect(host.send).toHaveBeenCalledTimes(1);
    expect(host.send.mock.calls[0][1].payload.text).toBe(draft.text);
  },
);

it.each([true, false])(
  "recovers both Instagram audiences once across restarts (private first %s)",
  async (privateFirst) => {
    const host = await fixture();
    const account = await host.account("instagram");
    const thread = await host.thread(account, "123456789011", "Hi there", "comment");
    const make = (text: string, privateReply = false) =>
      host.call<SocialDraft>("replies.draft", {
        text,
        threadId: thread.id,
        ...(privateReply ? { instagramPrivateReply: true } : {}),
      });
    const original = await make("Withdrawn");
    await host.approveDraft(original.id);
    const cancelled = await host.call<SocialJob>("replies.send", { id: original.id });
    await host.call("jobs.cancel", { id: cancelled.id });
    const drafts: SocialDraft[] = [];
    for (const privateReply of [privateFirst, !privateFirst]) {
      host.clock.value += 10;
      const draft = await make(privateReply ? "Sent to you" : "Thanks everyone", privateReply);
      const { reviewedCancellations } = await readReview(reviewClient(host), {
        draft,
        accountName: account.name,
      });
      drafts.push(
        await host.call<SocialDraft>("drafts.approve", {
          id: draft.id,
          reviewedDraft: draft,
          reviewedCancellations,
        }),
      );
    }
    for (const [index, draft] of drafts.entries()) {
      await afterRestart(host, async ({ rows, send }) => {
        const recoveries = rows().filter((item) =>
          item.textContent?.includes("Approved, not sent"),
        );
        expect(recoveries).toHaveLength(2 - index);
        for (const remaining of drafts.slice(index)) {
          const matching = recoveries.filter((row) => row.textContent?.includes(remaining.text));
          expect(matching).toHaveLength(1);
          expect(matching[0].textContent).toContain(
            remaining.instagramPrivateReply ? "Private" : "Public",
          );
        }
        await send(
          recoveries.find((item) => item.textContent?.includes(draft.text))!,
          draft,
          !draft.instagramPrivateReply,
        );
      });
      host.clock.value += 60000;
      await host.enable();
      await host.social.tick();
      await host.social.tick();
      expect(host.send).toHaveBeenCalledTimes(index + 1);
      const job = host.send.mock.calls[index][1];
      expect(job.draftId).toBe(draft.id);
      expect(job.payload.text).toBe(draft.text);
      expect(!!job.payload.instagramPrivateReply).toBe(!!draft.instagramPrivateReply);
    }
    await host.restart();
    await host.social.tick();
    expect(host.send).toHaveBeenCalledTimes(2);
  },
);

it.each(
  ["message", "public", "private"].flatMap((channel) =>
    [0, 500].flatMap((delta) =>
      [true, false].map((approveSecond) => ({ channel, delta, approveSecond })),
    ),
  ),
)(
  "recovers the last explicit $channel approval once after editing (clock delta $delta, approve B $approveSecond)",
  async ({ channel, delta, approveSecond }) => {
    const host = await fixture();
    const account = await host.account("instagram");
    const thread = await host.thread(
      account,
      "123456789011",
      "Question",
      channel === "message" ? "message" : "comment",
    );
    const make = (text: string) =>
      host.call<SocialDraft>("replies.draft", {
        threadId: thread.id,
        text,
        ...(channel === "private" ? { instagramPrivateReply: true } : {}),
      });
    const approve = (reviewedDraft: SocialDraft) =>
      host.call<SocialDraft>("drafts.approve", {
        id: reviewedDraft.id,
        reviewedDraft,
        reviewedCancellations: [],
      });
    const first = await make("Original text");
    const initial = await approve(first);
    host.clock.value += delta;
    const second = await make("Other choice");
    expect(second.createdAt - first.createdAt).toBe(delta);
    const previous = approveSecond ? await approve(second) : initial;
    if (approveSecond) expect(previous.approvedAt).toBeGreaterThan(initial.approvedAt!);
    host.clock.value += delta;
    const edited = await host.call<SocialDraft>("drafts.update", {
      id: first.id,
      text: "Final reviewed answer",
    });
    const chosen = await approve(edited);
    expect(chosen.approvedAt).toBeGreaterThan(previous.approvedAt!);
    await afterRestart(host, async ({ rows, send }) => {
      const matches = rows().filter((row) => row.textContent?.includes("Approved, not sent"));
      expect(matches).toHaveLength(1);
      expect(matches[0].textContent).toContain(chosen.text);
      expect(rows().some((row) => row.textContent?.includes(second.text))).toBe(false);
      expect(await host.call("jobs.forDraft", { draftId: chosen.id })).toMatchObject({
        currentDraft: true,
      });
      expect(await host.call("jobs.forDraft", { draftId: second.id })).toMatchObject({
        currentDraft: false,
      });
      if (approveSecond) {
        await expect(
          host.call("replies.send", { id: second.id, retryApprovedAt: previous.approvedAt }),
        ).rejects.toThrow("draft changed");
      }
      await send(matches[0], chosen);
    });
    await host.enable();
    await host.social.tick();
    await host.restart();
    await host.social.tick();
    expect(host.send).toHaveBeenCalledTimes(1);
    const delivered = host.send.mock.calls[0][1];
    expect(delivered.draftId).toBe(first.id);
    expect(delivered.payload.text).toBe(chosen.text);
    expect(!!delivered.payload.instagramPrivateReply).toBe(channel === "private");
  },
);

it.each([true, false])(
  "shows only the approved text among equal-time suggestions after restart (chosen created last %s)",
  async (chosenLast) => {
    const host = await fixture();
    const account = await host.account();
    const thread = await host.thread(account);
    const make = (text: string) =>
      host.call<SocialDraft>("replies.draft", { text, threadId: thread.id });
    const first = await make("First answer");
    const second = await make("Second answer");
    expect(first.createdAt).toBe(second.createdAt);
    const [chosen, other] = chosenLast ? [second, first] : [first, second];
    await host.approveDraft(chosen.id);
    await afterRestart(host, async ({ rows, send }) => {
      expect(rows().some((row) => row.textContent?.includes(other.text))).toBe(false);
      const matches = rows().filter((row) => row.textContent?.includes(chosen.text));
      expect(matches).toHaveLength(1);
      await send(matches[0], chosen);
      expect(rows().some((row) => row.textContent?.includes(other.text))).toBe(false);
    });
    await host.enable();
    await host.social.tick();
    await host.restart();
    await host.social.tick();
    expect(host.send).toHaveBeenCalledTimes(1);
    expect(host.send.mock.calls[0][1].payload.text).toBe(chosen.text);
  },
);
