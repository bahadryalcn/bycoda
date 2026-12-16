import { expect, it, vi } from "vitest";
import { checkJiraAccount } from "./jira-check";

const env = {
  JIRA_URL: "https://example.atlassian.net/",
  JIRA_USERNAME: "owner@example.test",
  JIRA_API_TOKEN: "old",
};

it("checks the exact tenant with the effective token and never follows redirects", async () => {
  const request = vi.fn(async () => new Response("{}"));
  await checkJiraAccount(env, { JIRA_API_TOKEN: "new" }, request);
  expect(request).toHaveBeenCalledWith(
    new URL("https://example.atlassian.net/rest/api/3/myself"),
    expect.objectContaining({
      redirect: "error",
      headers: expect.objectContaining({
        Authorization: "Basic " + Buffer.from("owner@example.test:new").toString("base64"),
      }),
    }),
  );
});

it.each([
  [401, "credentials"],
  [403, "forbidden"],
] as const)(
  "reports Jira HTTP %i without exposing account or service response",
  async (status, reason) => {
    await expect(
      checkJiraAccount(env, undefined, async () => new Response("private", { status })),
    ).rejects.toMatchObject({
      reason,
      message: expect.not.stringMatching(/private|owner@example/),
    });
  },
);

it("does not forward inherited secrets to another site or account", async () => {
  const request = vi.fn(async () => new Response("{}"));
  for (const site of [
    "http://example.atlassian.net",
    "https://example.atlassian.net.example.org",
    "https://example.atlassian.net@bad.test",
    "https://other.atlassian.net",
  ]) {
    await checkJiraAccount(env, { JIRA_URL: site }, request);
  }
  await checkJiraAccount(env, { JIRA_USERNAME: "different" }, request);
  await checkJiraAccount(undefined, undefined, request);
  expect(request).not.toHaveBeenCalled();
});

it("keeps transport errors distinct from rejected credentials", async () => {
  await expect(
    checkJiraAccount(env, undefined, async () => {
      throw new Error("private");
    }),
  ).rejects.toThrow(/^Jira account check failed\.$/);
});
