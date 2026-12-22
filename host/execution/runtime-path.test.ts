import { expect, it } from "vitest";
import { withHostRuntimeLast } from "./runtime-path";

it("lets the owner's Node win over the Host's packaged one", () => {
  expect(
    withHostRuntimeLast(
      "C:\\Users\\me\\.bycoda-host\\engine;C:\\Program Files\\nodejs;C:\\Windows",
      "C:\\Users\\me\\.bycoda-host\\engine",
      "win32",
    ),
  ).toBe("C:\\Program Files\\nodejs;C:\\Windows;C:\\Users\\me\\.bycoda-host\\engine");
});

it("drops runtimes an earlier Host version left in an inherited PATH", () => {
  const runtime = "/home/me/.bycoda-host/runtime";
  expect(
    withHostRuntimeLast(
      [
        `${runtime}/0.7.86-linux-x64-package-aa/bin`,
        `${runtime}/0.7.87-linux-x64-package-bb/bin/`,
        "/usr/bin",
        "/srv/runtime/tools",
      ].join(":"),
      `${runtime}/0.7.87-linux-x64-package-bb/bin`,
      "linux",
    ),
  ).toBe(`/usr/bin:/srv/runtime/tools:${runtime}/0.7.87-linux-x64-package-bb/bin`);
});

it("keeps the packaged Node reachable when PATH is empty and leaves the owner's own order alone", () => {
  expect(withHostRuntimeLast("", "/opt/host/bin", "linux")).toBe("/opt/host/bin");
  // A Host started with the owner's own Node: its folder keeps its place.
  expect(withHostRuntimeLast("/a:/usr/bin:/bin", "/usr/bin", "linux")).toBe("/a:/usr/bin:/bin");
});
