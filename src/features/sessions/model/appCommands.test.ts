import { describe, expect, it } from "vitest";
import { readAppCommand } from "./appCommands";

const read = (text: string, options: Partial<Parameters<typeof readAppCommand>[1]> = {}) =>
  readAppCommand(text, { plan: false, edited: false, attachments: false, ...options });

describe("readAppCommand", () => {
  it("takes /task and /automation, which no turn handles", () => {
    expect(read("/task Fix the login label\nIt says Sing in.")).toEqual({
      name: "task",
      request: "Fix the login label\nIt says Sing in.",
    });
    expect(read("  /Automation every day at 11 send the weather")).toEqual({
      name: "automation",
      request: "every day at 11 send the weather",
    });
  });

  it("leaves other messages to the Host", () => {
    for (const text of [
      "Fix the /task page",
      "/tasks list",
      "/subagents 3 check the docs",
      "/epic build a report",
      "/crew:Review audit",
      "/review",
    ])
      expect(read(text)).toBeNull();
    expect(read("/subagents check the docs", { plan: true })).toBeNull();
  });

  it("refuses a command without a request", () => {
    for (const name of ["task", "subagents", "epic"])
      expect(read(`/${name} `)).toEqual({ refusal: `Add a request after /${name}.` });
    expect(read("/crew:review")).toEqual({ refusal: "Add a request after /crew." });
    for (const text of ["/crew", "/crew:", "/crew review audit"])
      expect(read(text)).toEqual({
        refusal: "Add a crew and a request. For example: /crew:release-team Prepare the release.",
      });
    expect(read("/automation")).toEqual({
      refusal: "Add a recurring request after /automation.",
    });
  });

  it("refuses work commands in Plan mode", () => {
    expect(read("/task Fix it", { plan: true })).toEqual({
      refusal: "Use /task outside Plan mode.",
    });
    expect(read("/epic Build it", { plan: true })).toEqual({
      refusal: "Use work commands outside Plan mode.",
    });
    const automation = {
      refusal: "Use /automation from a regular session turn outside Plan mode.",
    };
    expect(read("/automation daily", { plan: true })).toEqual(automation);
    expect(read("/automation daily", { edited: true })).toEqual(automation);
  });

  it("refuses attachments that a task or automation cannot take", () => {
    expect(read("/task Fix it", { attachments: true })).toEqual({
      refusal: "/task does not take attachments. Your draft and attachments were kept.",
    });
    expect(read("/automation daily", { attachments: true })).toEqual({
      refusal:
        "Automation proposals do not support attachments. Your draft and attachments were kept.",
    });
    expect(read("/epic Build it", { attachments: true })).toBeNull();
  });
});
