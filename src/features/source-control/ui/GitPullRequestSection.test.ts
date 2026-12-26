// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

const form = vi.hoisted(() => vi.fn());
vi.mock("../../inbox/public/checkRepair", () => ({
  CheckRepairForm: (props: unknown) => {
    form(props);
    return null;
  },
}));
vi.mock("../../inbox/public/prChecks", async (original) => ({
  ...(await original<object>()),
  useGithubPrChecks: () => ({
    checks: {
      headOid: "abc",
      checks: [
        { name: "rust", workflow: "ci", state: "fail", url: "https://x/1" },
        { name: "web", workflow: "ci", state: "pending", url: "https://x/2" },
        { name: "lint", workflow: "ci", state: "pass", url: "https://x/3" },
      ].map((check) => ({ ...check, startedAt: null, completedAt: null })),
    },
    loading: false,
    error: null,
    refresh: () => {},
  }),
}));

import { githubRepoOfPrUrl, GitPullRequestSection } from "./GitPullRequestSection";
import { PullRequestSessionsContext } from "./PullRequestSessionsContext";

describe("githubRepoOfPrUrl", () => {
  it("reads owner/name from a github.com pull request link", () => {
    expect(githubRepoOfPrUrl("https://github.com/bycoda/bycoda/pull/1886")).toBe("bycoda/bycoda");
    expect(githubRepoOfPrUrl("https://github.com/bycoda/bycoda/pull/1886/checks")).toBe(
      "bycoda/bycoda",
    );
  });

  it("refuses other hosts, other pages and malformed links", () => {
    expect(githubRepoOfPrUrl("https://gitlab.com/bycoda/bycoda/pull/1")).toBeNull();
    expect(githubRepoOfPrUrl("https://github.com/bycoda/bycoda/issues/1")).toBeNull();
    expect(githubRepoOfPrUrl("https://github.com/bycoda")).toBeNull();
    expect(githubRepoOfPrUrl("not a url")).toBeNull();
  });
});

it("opens a linked session and offers a fix only on the check that failed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onOpen = vi.fn();
  const onStart = vi.fn(async () => {});
  const linked = vi.fn(() => [{ id: "s1", title: "TLS review", status: "working" as const }]);
  await act(async () =>
    root.render(
      createElement(
        PullRequestSessionsContext.Provider,
        { value: { linked, onOpen, repair: { sessions: [], onStart } } },
        createElement(GitPullRequestSection, {
          cwd: "/repo",
          pr: {
            number: 7,
            title: "Connect",
            state: "open",
            url: "https://github.com/bycoda/bycoda/pull/7",
          },
        }),
      ),
    ),
  );
  expect(linked).toHaveBeenCalledWith({ repo: "bycoda/bycoda", number: 7 });
  const row = host.querySelector<HTMLButtonElement>('[data-git-pr-session="s1"]')!;
  expect(row.textContent).toBe("TLS reviewWorking");
  await act(async () => row.click());
  expect(onOpen).toHaveBeenCalledExactlyOnceWith("s1");

  expect(
    [...host.querySelectorAll("[data-git-pr-check]")].map((node) =>
      node.getAttribute("data-git-pr-check"),
    ),
  ).toEqual(["fail", "pending"]);
  const fixes = [...host.querySelectorAll("button")].filter(
    (button) => button.textContent === "Fix with AI",
  );
  expect(fixes).toHaveLength(1);
  await act(async () => fixes[0].click());
  expect(form.mock.lastCall![0]).toMatchObject({
    headOid: "abc",
    repo: "bycoda/bycoda",
    checks: [{ name: "rust" }],
  });
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
