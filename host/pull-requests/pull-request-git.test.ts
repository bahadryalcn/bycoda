import { describe, expect, it } from "vitest";
import { parseGithubRemote } from "./pull-request-git";

describe("parseGithubRemote", () => {
  it("reads owner/name from https, scp-like and ssh remotes", () => {
    expect(parseGithubRemote("https://github.com/acme/app.git\n")).toBe("acme/app");
    expect(parseGithubRemote("https://token@github.com/acme/app")).toBe("acme/app");
    expect(parseGithubRemote("git@github.com:acme/app.git")).toBe("acme/app");
    expect(parseGithubRemote("ssh://git@github.com:22/acme/app.git")).toBe("acme/app");
  });

  it("refuses other hosts and names that would change a request path", () => {
    expect(parseGithubRemote("https://gitlab.com/acme/app.git")).toBeUndefined();
    expect(parseGithubRemote("https://github.com/acme/..")).toBeUndefined();
    expect(parseGithubRemote("https://github.com/acme/app/extra")).toBeUndefined();
  });
});
