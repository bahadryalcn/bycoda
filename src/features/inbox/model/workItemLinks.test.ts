import { describe, expect, it, vi } from "vitest";
import { parseWorkItemLink } from "../../../shared/model/workItemLinks";
import { resolveChatWorkItem } from "./workItemMentionLookup";
import { searchWorkItemMentions } from "./workItemMentionSearch";
import type { InboxItem } from "./githubTasks";

vi.mock("./workItemMentionSearch", () => ({ searchWorkItemMentions: vi.fn() }));

describe("chat work-item links", () => {
  it.each([
    ["https://github.com/acme/widgets/issues/42#issuecomment-1", "github", "issue", "#42"],
    ["https://github.com/acme/widgets/pull/73/files", "github", "pr", "#73"],
    ["https://acme.atlassian.net/browse/DEV-42", "jira", "issue", "DEV-42"],
    ["https://linear.app/acme/issue/DEV-42/heading", "linear", "issue", "DEV-42"],
    ["https://gitlab.com/acme/team/widgets/-/merge_requests/42", "gitlab", "pr", "!42"],
    ["https://dev.azure.com/acme/widgets/_workitems/edit/42", "azuredevops", "issue", "#42"],
  ])("recognizes %s", (url, provider, kind, ref) => {
    expect(parseWorkItemLink(url)).toMatchObject({ provider, kind, ref, url });
  });

  it.each([
    "https://github.com.evil.test/acme/widgets/issues/42",
    "https://user:password@github.com/acme/widgets/issues/42",
    "https://jira.example.com/browse/DEV-42",
    "https://github.com/acme/widgets/issues/42oops",
    "https://github.com/acme/widgets/actions",
  ])("leaves %s as an ordinary link", (url) => {
    expect(parseWorkItemLink(url)).toBeNull();
  });

  it("only accepts the Jira item from the site named by the URL", async () => {
    const url = "https://acme.atlassian.net/browse/DEV-42";
    const wrong = {
      provider: "jira",
      identifier: "DEV-42",
      url: "https://other.atlassian.net/browse/DEV-42",
    } as InboxItem;
    const right = { ...wrong, url };
    vi.mocked(searchWorkItemMentions).mockResolvedValue([wrong, right]);
    const signal = new AbortController().signal;

    await expect(resolveChatWorkItem(parseWorkItemLink(url)!, "/checkout", signal)).resolves.toBe(
      right,
    );
    vi.mocked(searchWorkItemMentions).mockResolvedValue([wrong]);
    await expect(
      resolveChatWorkItem(parseWorkItemLink(url)!, "/checkout", signal),
    ).resolves.toBeNull();
  });

  it("treats the two Azure DevOps cloud URL forms as the same organization", async () => {
    const url = "https://dev.azure.com/acme/widgets/_git/web/pullrequest/42";
    const item = {
      provider: "azuredevops",
      url: "https://acme.visualstudio.com/widgets/_git/web/pullrequest/42",
    } as InboxItem;
    vi.mocked(searchWorkItemMentions).mockResolvedValue([item]);
    const signal = new AbortController().signal;

    await expect(resolveChatWorkItem(parseWorkItemLink(url)!, "/checkout", signal)).resolves.toBe(
      item,
    );
    expect(searchWorkItemMentions).toHaveBeenLastCalledWith(
      "/checkout",
      ["azuredevops"],
      "widgets/web#42",
      signal,
    );
  });

  it.each([
    ["linear", "https://linear.app/acme/issue/DEV-42/review", "DEV-42"],
    ["gitlab", "https://gitlab.com/acme/widgets/-/merge_requests/42", "acme/widgets!42"],
  ] as const)("opens the exact %s work item through its provider", async (provider, url, query) => {
    const item = { provider, url } as InboxItem;
    vi.mocked(searchWorkItemMentions).mockResolvedValue([item]);
    const signal = new AbortController().signal;

    await expect(resolveChatWorkItem(parseWorkItemLink(url)!, "/checkout", signal)).resolves.toBe(
      item,
    );
    expect(searchWorkItemMentions).toHaveBeenLastCalledWith("/checkout", [provider], query, signal);
  });
});
