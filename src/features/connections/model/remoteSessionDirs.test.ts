// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { saveAdditionalDirs } from "../../projects/model/additionalDirs";
import { saveSessionAdditionalDirs } from "../../projects/public/additionalDirs";
import { remoteSessionAdditionalDirs } from "./remoteSessionDirs";

const project = "remote://env-a/home/me/app";

describe("remoteSessionAdditionalDirs", () => {
  beforeEach(() => localStorage.clear());

  it("sends the session's folders on the same machine as Host paths", () => {
    saveSessionAdditionalDirs("s1", project, [
      "remote://env-a/home/me/docs",
      "remote://env-b/home/me/other",
      "/Users/me/local",
    ]);
    expect(remoteSessionAdditionalDirs("s1", project)).toEqual(["/home/me/docs"]);
  });

  it("sends the folders of a project on this computer to its own Host", () => {
    saveSessionAdditionalDirs("s1", "/Users/me/app", ["/Users/me/docs"]);
    expect(remoteSessionAdditionalDirs("s1", "/Users/me/app")).toEqual(["/Users/me/docs"]);
    saveAdditionalDirs("/Users/me/shop", ["/Users/me/api"]);
    expect(remoteSessionAdditionalDirs("s2", "/Users/me/shop")).toEqual(["/Users/me/api"]);
  });

  it("is empty without a choice", () => {
    expect(remoteSessionAdditionalDirs("s1", project)).toEqual([]);
    expect(remoteSessionAdditionalDirs("s1", "/Users/me/app")).toEqual([]);
  });
});
