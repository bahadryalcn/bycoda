// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OwnerSecretForm, OwnerSecretHeader, parseOwnerSecretMessage } from "./OwnerSecretInput";
import {
  MAX_OWNER_SECRET_BYTES,
  submitOwnerSecretInput,
  type OwnerSecretInput,
} from "../model/ownerSecretInputs";

vi.mock("../model/ownerSecretInputs", async (original) => ({
  ...(await original<typeof import("../model/ownerSecretInputs")>()),
  submitOwnerSecretInput: vi.fn(() => true),
}));
const request: OwnerSecretInput = {
  id: "synthetic",
  title: "Secret request",
  message: "Synthetic request",
  fieldLabel: "Fixture credential",
  confirmLabel: "Save secret",
  cancelLabel: "Cancel",
  deadline: Date.now() + 60000,
};
let root: Root;
let container: HTMLDivElement;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(submitOwnerSecretInput).mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(OwnerSecretForm, { request })));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
async function enter(value: string) {
  const input = container.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return input;
}
const submit = async () => {
  await act(async () => {
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
};

it("preserves an oversized in-memory draft and explains the byte limit without submitting or truncating it", async () => {
  // 4,097 copies of "é" are 4,097 UTF-16 code units but 8,194 UTF-8 bytes.
  const value = "é".repeat(MAX_OWNER_SECRET_BYTES / 2 + 1);
  const input = await enter(value);
  const submitButton = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(submitButton.getAttribute("aria-disabled")).toBe("true");
  await submit();
  expect(submitOwnerSecretInput).not.toHaveBeenCalled();
  expect(input.value).toBe(value);
  expect(input.type).toBe("password");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(container.textContent).toContain("Secret must be 8192 bytes or fewer.");
});

it("accepts a multi-byte draft at the exact 8192-byte ceiling and clears it on acceptance", async () => {
  const exact = "é".repeat(MAX_OWNER_SECRET_BYTES / 2);
  const input = await enter(exact);
  const submitButton = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(submitButton.disabled).toBe(false);
  expect(submitButton.getAttribute("aria-disabled")).toBeNull();
  await submit();
  expect(submitOwnerSecretInput).toHaveBeenCalledOnce();
  expect(submitOwnerSecretInput).toHaveBeenCalledWith("synthetic", exact);
  expect(input.value).toBe("");
});

it("retains the draft and explains a rejected submission inline without echoing the secret", async () => {
  vi.mocked(submitOwnerSecretInput).mockReturnValueOnce(false);
  const draft = "synthetic-retryable-value";
  const input = await enter(draft);
  await submit();
  expect(submitOwnerSecretInput).toHaveBeenCalledOnce();
  expect(input.value).toBe(draft);
  expect(container.textContent).toContain(
    "Could not save the secret. Check its length and try again.",
  );
  expect(container.textContent).not.toContain(draft);
});

it("accepts a corrected draft with exact whitespace and clears it after submission", async () => {
  await enter("x".repeat(MAX_OWNER_SECRET_BYTES + 1));
  await submit();
  const input = await enter(" synthetic value ");
  await submit();
  expect(submitOwnerSecretInput).toHaveBeenCalledOnce();
  expect(submitOwnerSecretInput).toHaveBeenCalledWith("synthetic", " synthetic value ");
  expect(input.value).toBe("");
});

it("keeps typed drafts out of browser storage", async () => {
  const write = vi.spyOn(Storage.prototype, "setItem");
  try {
    await enter("synthetic-memory-only-draft");
    expect(write).not.toHaveBeenCalled();
  } finally {
    write.mockRestore();
  }
});

it("parses the Host message into project, name and purpose and falls back to plain text", () => {
  expect(
    parseOwnerSecretMessage("Project: /repo\nName: API_KEY\nPurpose: Call the API\nsecond line"),
  ).toEqual({
    project: "/repo",
    name: "API_KEY",
    purpose: "Call the API\nsecond line",
  });
  expect(parseOwnerSecretMessage("Synthetic request")).toEqual({
    project: "",
    name: "",
    purpose: "Synthetic request",
  });
});

it("shows the purpose as body text and the secret name in the title, with the note behind an info button", async () => {
  await act(async () =>
    root.render(
      createElement(OwnerSecretHeader, {
        request: {
          ...request,
          message: "Project: /repo\nName: API_KEY\nPurpose: Call the API",
        },
      }),
    ),
  );
  expect(container.textContent).toContain("Enter secret: API_KEY");
  expect(container.textContent).not.toContain("The agent receives only a reference");
  expect(container.querySelector('button[aria-haspopup="dialog"]')).not.toBeNull();
});
