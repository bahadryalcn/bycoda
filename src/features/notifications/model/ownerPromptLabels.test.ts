import { expect, it } from "vitest";
import de from "../../../shared/i18n/locales/de.json";
import { ownerApprovalNotice } from "./ownerPromptLabels";

const NOTICE =
  "This merges the listed source branch into the current branch (fast-forward or merge commit only). A conflict aborts the merge and restores the checkout.";

it("translates the fixed consequence notices and passes other text through", () => {
  const translate = ((key: string) => (de as Record<string, string>)[key] ?? key) as never;
  expect(ownerApprovalNotice(translate, NOTICE)).toBe((de as Record<string, string>)[NOTICE]);
  expect(ownerApprovalNotice(translate, NOTICE)).not.toBe(NOTICE);
  expect(ownerApprovalNotice(translate, "Something else.")).toBe("Something else.");
});
