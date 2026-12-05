// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { mailEditorLink, restoreMailEditor, snapshotMailEditor } from "./mailEditorContent";

it("snapshots formatting and owned CID images while dropping embedded and external markup", () => {
  const editor = document.createElement("div");
  editor.innerHTML =
    '<p><strong>Update</strong> <a href="javascript:alert()">Blocked</a></p><img data-mail-image="own" src="blob:local" alt="Preview"><img src="https://tracking.example/pixel"><script>Unexpected</script>';
  const value = snapshotMailEditor(editor, new Set(["own"]));
  expect(value.inlineIds).toEqual(["own"]);
  expect(value.html).toContain("<strong>Update</strong>");
  expect(value.html).toContain('src="cid:own"');
  expect(value.html).not.toMatch(/javascript|tracking|Unexpected|blob/);

  restoreMailEditor(editor, value, new Map([["own", "blob:restored"]]));
  expect(editor.querySelector("img")?.getAttribute("src")).toBe("blob:restored");
  expect(snapshotMailEditor(editor, new Set(["own"])).html).toBe(value.html);
});

it("accepts explicit web and email links", () => {
  expect(mailEditorLink("https://example.com")).toBe("https://example.com/");
  expect(mailEditorLink("mailto:person@example.com")).toBe("mailto:person@example.com");
  expect(mailEditorLink("file:///test.txt")).toBeNull();
  expect(mailEditorLink("javascript:alert()")).toBeNull();
});

it("preserves headings, quotes, underline and normalized strikethrough in a reopened draft", () => {
  const editor = document.createElement("div");
  editor.innerHTML = "<h2>Update</h2><blockquote><u>Quote</u></blockquote><strike>Old</strike>";
  const value = snapshotMailEditor(editor, new Set());
  expect(value.html).toBe("<h2>Update</h2><blockquote><u>Quote</u></blockquote><s>Old</s>");
  restoreMailEditor(editor, value, new Map());
  expect(editor.innerHTML).toBe(value.html);
});
