import { expect, it } from "vitest";
import tr from "../../../shared/i18n/locales/tr.json";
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

it("says in the owner's language that a whole monitor's text will be read", () => {
  const translate = ((key: string) => (tr as Record<string, string>)[key] ?? key) as never;
  for (const paragraph of [
    "Read the text of everything visible on the monitor?",
    "Text from every app, notification and private detail visible there will be read and passed to the agent. Approval applies to this request only.",
  ]) {
    expect(ownerApprovalNotice(translate, paragraph)).not.toBe(paragraph);
  }
});

it("shows the Chrome requirement in Turkish for both existing-tab approvals", () => {
  const translate = ((key: string) => (tr as Record<string, string>)[key] ?? key) as never;
  for (const operation of [
    "Share visible text and link labels from the single open Chrome tab at this origin with the agent once. The tab keeps its focus and position.",
    "Fetch one document link from the approved Chrome origin using your signed-in session and save it in the listed folder. The file is untrusted.",
  ]) {
    const notice = ownerApprovalNotice(
      translate,
      operation +
        "\n" +
        "Access to an existing Chrome tab requires remote debugging at chrome://inspect/#remote-debugging. A connected debugger can access signed-in pages. Allow only trusted connections and turn debugging off when finished. Bycoda Browser works separately without this setting.",
    );
    expect(notice).toContain("uzaktan hata ayıklama");
    expect(notice).toContain("Bycoda Browser bu ayarı gerektirmez");
    expect(notice).not.toContain(operation);
  }
});
