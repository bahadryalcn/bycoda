// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { attachComposerInlineInput } from "./composerInlineInput";

it("reconfigures the editor only when a field setting changed", () => {
  const field = document.createElement("textarea");
  const parent = document.createElement("div");
  document.body.append(field, parent);
  const settings = {
    label: "Message",
    placeholder: "Ask",
    readOnly: false,
    disabled: false,
    spellCheck: true,
  };
  const input = attachComposerInlineInput(field, parent, settings, []);
  const dispatch = vi.spyOn(input.view, "dispatch");
  input.configure({ ...settings });
  expect(dispatch).not.toHaveBeenCalled();
  input.configure({ ...settings, readOnly: true });
  expect(input.view.contentDOM.getAttribute("aria-readonly")).toBe("true");
  input.configure(settings);
  expect(input.view.contentDOM.getAttribute("aria-readonly")).toBe("false");
  expect(dispatch).toHaveBeenCalledTimes(2);
  input.destroy();
  field.remove();
  parent.remove();
});
