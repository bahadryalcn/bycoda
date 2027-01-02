// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { BoardEpic } from "../model/epicClient";
import { EpicFinalReview } from "./EpicFinalReview";

function render(
  status: BoardEpic["status"],
  acceptance?: BoardEpic["finalAcceptance"],
  displayedReason?: string,
) {
  return renderToStaticMarkup(
    createElement(EpicFinalReview, {
      epic: { status, finalReview: true, finalAcceptance: acceptance } as BoardEpic,
      busy: false,
      displayedReason,
      onRecheckFinal: () => {},
    }),
  );
}

it("omits an impossible retry for deleted work and only suppresses an already visible note", () => {
  const failed = {
    status: "failed",
    taskFingerprint: "fixture",
    missingTask: true,
    note: "Start a new epic",
  } as const;
  expect(render("blocked", failed)).not.toContain("Recheck final acceptance");
  expect(render("blocked", failed, failed.note)).not.toContain(failed.note);
  expect(render("blocked", failed, "Other reason")).toContain(failed.note);
});

it("does not call a cancelled epic's unfinished acceptance queued or running", () => {
  expect(render("cancelled")).toBe("");
  expect(render("cancelled", { status: "pending", taskFingerprint: "fixture" })).toBe("");
  expect(render("cancelled", { status: "running", taskFingerprint: "fixture" })).toBe("");
  expect(render("running")).toContain("Queued");
});

it("keeps completed acceptance evidence without offering to restart a cancelled epic", () => {
  const failed = {
    status: "failed",
    taskFingerprint: "fixture",
    note: "Missing device proof",
  } as const;
  expect(render("cancelled", failed)).toContain("Missing device proof");
  expect(render("cancelled", failed)).not.toContain("Recheck final acceptance");
  expect(render("blocked", failed)).toContain("Recheck final acceptance");
});
