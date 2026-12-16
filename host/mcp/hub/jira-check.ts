import { McpConnectionError } from "./http-client";

export class JiraCredentialsError extends McpConnectionError {
  constructor() {
    super("credentials", "Jira rejected the saved credentials.");
  }
}

// mcp-atlassian can list tools and return an empty anonymous search even with a
// rejected token. Check the configured account only on an explicit owner probe.
export async function checkJiraAccount(
  base: Record<string, string> | undefined,
  override: Record<string, string> | undefined,
  request: typeof fetch = fetch,
) {
  const env = { ...base, ...override };
  const { JIRA_URL: site, JIRA_USERNAME: user, JIRA_API_TOKEN: token } = env;
  if (!site || !user || !token || env.JIRA_PERSONAL_TOKEN || env.JIRA_OAUTH_ENABLE) return;
  if (!/^https:\/\/[a-z0-9-]+\.atlassian\.net\/?$/i.test(site)) return;
  // Do not forward inherited credentials to a different tenant or account.
  if (!override?.JIRA_API_TOKEN && (site !== base?.JIRA_URL || user !== base?.JIRA_USERNAME))
    return;
  const signal = AbortSignal.timeout(8000);
  const response = await request(new URL("/rest/api/3/myself", site), {
    headers: {
      Accept: "application/json",
      Authorization: "Basic " + Buffer.from(user + ":" + token).toString("base64"),
    },
    redirect: "error",
    signal,
  }).catch(() => {
    if (signal.aborted) throw new McpConnectionError("timeout", "Jira account check timed out.");
    throw new Error("Jira account check failed.");
  });
  await response.body?.cancel().catch(() => {});
  if (response.status === 401) throw new JiraCredentialsError();
  if (response.status === 403) throw new McpConnectionError("forbidden", "Jira denied access.");
  if (response.status !== 200) throw new Error("Jira account check failed.");
}
