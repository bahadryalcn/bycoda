// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { getLocale } from "../../../../shared/i18n";
import { defaultProgram, type ProgramDetail } from "../../model/socialProgram";
import { formatScheduledDate } from "../../model/socialProgramForm";
import { ContentProgramReview, loadProgramReview } from "./ContentProgramReview";

it("follows older pages to review the selected occurrence", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({ occurrences: [{ id: "other" }], nextBefore: 10 })
    .mockResolvedValueOnce({ occurrences: [{ id: "chosen" }], nextBefore: 3 });
  const result = await loadProgramReview(
    { request } as unknown as SocialClient,
    "series",
    "chosen",
  );
  expect(result.occurrences[0]?.id).toBe("chosen");
  expect(request).toHaveBeenLastCalledWith("programs.status", { id: "series", before: 10 });
});

it.each([false, true])(
  "approves the exact sample and activates after reviewing any new access (missing access %s)",
  async (missing) => {
    const access = [{ accountId: "account", projectId: "project", add: ["draft", "publish"] }];
    const at = Date.UTC(2030, 0, 1, 12);
    const week = 7 * 86_400_000;
    const config = defaultProgram("project", at);
    const program: ProgramDetail["program"] = {
      ...config,
      id: "program",
      name: "Repeat launch",
      accountIds: ["account"],
      enabled: false,
      revision: 4,
      executorId: "host",
      generationCount: 0,
      imageGenerationCount: 0,
      generationDay: "",
      dailyGenerationCount: 0,
      createdAt: at,
      updatedAt: at,
      // The Host has planned the first of two posts, so its cursor stands at the second.
      totalPosts: 2,
      nextSequence: 1,
      nextAt: at + week,
    };
    const variant = {
      accountId: "account",
      text: "Reviewed caption",
      youtube: {
        title: "Launch film",
        privacy: "unlisted" as const,
        madeForKids: false,
        containsSyntheticMedia: true,
      },
      media: [{ kind: "image" as const, url: "https://example.test/cover.png", alt: "Cover" }],
      scheduledAt: at,
      factIds: [],
    };
    const sample: ProgramDetail["occurrences"][number] = {
      id: "sample",
      programId: "program",
      programRevision: 4,
      sequence: 0,
      scheduledAt: at,
      originalAt: at,
      revision: 6,
      targets: [
        {
          accountId: "account",
          platform: "youtube",
          status: "review",
          variant,
          approvals: {},
          generation: { attempts: 1, transitions: [] },
        },
      ],
    };
    let refreshed = false;
    const request = vi.fn(async (action: string, _input: Record<string, unknown>) => {
      switch (action) {
        case "programs.status":
          return { program, occurrences: refreshed ? [sample] : [] };
        case "programs.preview-schedule":
          return { dates: [at, at + week, at + 2 * week] };
        case "programs.generate":
          return {
            program,
            occurrences: [
              {
                ...sample,
                revision: 5,
                targets: [{ ...sample.targets[0], status: "failed", variant: undefined }],
              },
            ],
          };
        case "programs.regenerate":
          refreshed = true;
          throw new Error("Occurrence changed. Review the current post.");
        case "programs.approve":
          return {
            program,
            occurrences: [{ ...sample, targets: [{ ...sample.targets[0], status: "ready" }] }],
          };
        case "rules.access":
          return missing ? access : [];
        case "programs.activate":
          return { ...program, enabled: true };
        default:
          throw new Error(action);
      }
    });
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const node = document.createElement("div");
    document.body.append(node);
    const root = createRoot(node);
    const onClose = vi.fn();
    const onChange = vi.fn();
    const client = { request } as unknown as SocialClient;
    const known = [{ id: "account", name: "Launch channel", platform: "youtube" } as SocialAccount];
    const find = (text: string) =>
      [...document.body.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === text,
      );
    const click = async (text: string) => {
      await act(async () => find(text)!.click());
    };
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const show = (accounts: SocialAccount[] | undefined, available = true) =>
      act(async () =>
        root.render(
          createElement(
            QueryClientProvider,
            { client: cache },
            createElement(ContentProgramReview, {
              id: program.id,
              client,
              accounts,
              available,
              onChange,
              onClose,
            }),
          ),
        ),
      );
    try {
      await show(undefined, false);
      await vi.waitFor(() => expect(find("Generate sample")).toBeDefined());
      expect(document.body.textContent).not.toContain("Removed account");
      await show(known);
      await vi.waitFor(() => expect(document.body.textContent).toContain("Schedule preview"));
      expect(find("Activate repeating post")?.getAttribute("aria-disabled")).toBe("true");
      await click("Generate sample");
      await vi.waitFor(() => expect(find("Try again")).toBeDefined());
      await click("Try again");
      expect(request).toHaveBeenCalledWith("programs.regenerate", {
        id: "program",
        occurrenceId: "sample",
        accountId: "account",
        expectedRevision: 5,
      });
      await vi.waitFor(() => expect(find("Approve sample")).toBeDefined());
      expect(document.body.textContent).toContain("Reviewed caption");
      expect(document.body.textContent).toContain("Launch film");
      expect(document.body.textContent).toContain("Unlisted");
      const nextPost = [...document.body.querySelectorAll("dt")].find(
        (term) => term.textContent === "Next post",
      );
      expect(nextPost?.nextElementSibling?.textContent).toBe(
        formatScheduledDate(getLocale(), program.schedule.timeZone, at),
      );
      await vi.waitFor(() =>
        expect(request).toHaveBeenLastCalledWith("programs.preview-schedule", {
          id: "program",
          config: expect.objectContaining({ schedule: { ...program.schedule, startsAt: at } }),
        }),
      );
      await vi.waitFor(() => expect(document.body.querySelectorAll("li")).toHaveLength(2));
      expect(document.body.textContent).toContain(
        "This post changed. Review the updated version before trying again.",
      );
      expect(find("Approve sample")?.getAttribute("aria-disabled")).toBe("true");
      await act(async () => {
        document.querySelector('img[alt="Cover"]')!.dispatchEvent(new Event("load"));
      });
      await show(undefined);
      expect(document.body.textContent).not.toContain("Removed account");
      expect(find("Approve sample")?.getAttribute("aria-disabled")).toBe("true");
      await click("Approve sample");
      expect(request.mock.calls.map(([op]) => op)).not.toContain("programs.approve");
      onChange.mockClear();
      await click("Reload");
      expect(onChange).toHaveBeenCalledOnce();
      await show([]);
      expect(document.body.textContent).toContain("Removed account");
      expect(find("Approve sample")?.getAttribute("aria-disabled")).toBe("true");
      await show(known);
      expect(document.body.textContent).toContain("Launch channel");
      await click("Approve sample");
      await vi.waitFor(() =>
        expect(find("Activate repeating post")?.getAttribute("aria-disabled")).toBeNull(),
      );
      expect(request).toHaveBeenCalledWith("programs.approve", {
        id: "program",
        occurrenceId: "sample",
        accountId: "account",
        expectedRevision: 6,
        steps: config.approval.steps,
        confirm: true,
      });
      expect(request.mock.calls.map(([action]) => action)).not.toContain("programs.activate");
      await show(undefined);
      expect(find("Activate repeating post")?.getAttribute("aria-disabled")).toBe("true");
      await click("Activate repeating post");
      expect(request.mock.calls.map(([op]) => op)).not.toContain("rules.access");
      await show(known);
      await click("Activate repeating post");
      expect(request).toHaveBeenCalledWith("rules.access", {
        action: "programs.activate",
        input: {
          id: "program",
          expectedRevision: 4,
          expectedOccurrenceId: "sample",
          expectedOccurrenceRevision: 6,
          confirm: true,
        },
      });
      if (missing) {
        expect(request.mock.calls.map(([action]) => action)).not.toContain("programs.activate");
        expect(document.body.textContent).toContain("project may also use Launch channel");
        await click("Allow and turn on");
      }
      expect(request).toHaveBeenCalledWith("programs.activate", {
        ...(missing ? { access } : {}),
        id: "program",
        expectedRevision: 4,
        expectedOccurrenceId: "sample",
        expectedOccurrenceRevision: 6,
        confirm: true,
      });
      expect(onClose).toHaveBeenCalledOnce();
    } finally {
      act(() => root.unmount());
      node.remove();
      cache.clear();
      vi.unstubAllGlobals();
    }
  },
);
