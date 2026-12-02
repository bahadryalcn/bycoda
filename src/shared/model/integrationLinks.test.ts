import { describe, expect, it } from "vitest";
import { buildMessageLink, parseIntegrationPage, parseMessageLink } from "./integrationLinks";

describe("integration links", () => {
  it.each([
    ["https://mail.google.com/mail/u/0/#inbox/FMfcgxAbc", "Gmail"],
    ["https://outlook.office.com/mail/inbox/id/123", "Outlook"],
    ["https://acme.slack.com/archives/C123/p1720000000000000", "Slack"],
    ["https://discord.com/channels/12/34/56", "Discord"],
    ["https://teams.microsoft.com/l/message/chat/123", "Microsoft Teams"],
    ["https://docs.google.com/document/d/abc/edit", "Google Docs"],
    ["https://gitlab.com/acme/app/-/wikis/home", "GitLab"],
  ])("identifies %s", (url, label) => {
    expect(parseIntegrationPage(url)).toMatchObject({ source: "integration-page", label, url });
  });

  it.each([
    "https://mail.google.com.example.com/mail/u/0/",
    "https://user:pass@acme.slack.com/archives/C123/",
    "http://discord.com/channels/12/34",
    "https://example.com/updates",
  ])("leaves %s as an ordinary link", (url) => {
    expect(parseIntegrationPage(url)).toBeNull();
  });

  it("round-trips a private message reference with its exact account revision", () => {
    const target = {
      source: "message" as const,
      provider: "email" as const,
      accountId: "98271171-e86e-4bb6-b92a-de2807bf97b3",
      revision: 1732930200010,
      threadId: "e:77279f1eb1ff0976b766d133fea27381",
    };
    const url = buildMessageLink(target);
    expect(parseMessageLink(url)).toEqual(target);
    expect(parseMessageLink(url + "?account=other")).toBeNull();
    expect(parseMessageLink(url.replace("email", "gmail"))).toBeNull();
  });
});
