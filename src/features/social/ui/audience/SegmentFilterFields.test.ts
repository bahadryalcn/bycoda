// @vitest-environment happy-dom
import { act, createElement, useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AudienceFilter } from "../../model/audience";
import type { SocialPlatform } from "../../model/social";
import { SegmentFilterFields, withFilterField } from "./SegmentFilterFields";
import {
  buttonByText,
  fieldByLabel,
  mountHost,
  setFieldValue,
  toggleSearchableOptions,
  type MountedHost,
} from "./audienceTestKit";

describe("withFilterField", () => {
  it("sets a field and keeps the others", () => {
    expect(withFilterField({ language: "tr" }, { minScore: 40 })).toEqual({
      language: "tr",
      minScore: 40,
    });
  });

  it("drops a field once it is emptied, so an empty filter stays empty", () => {
    expect(withFilterField({ language: "tr", tags: ["vip"] }, { language: "" })).toEqual({
      tags: ["vip"],
    });
    expect(withFilterField({ tags: ["vip"] }, { tags: [] })).toEqual({});
    expect(withFilterField({ minScore: 10 }, { minScore: undefined })).toEqual({});
  });

  it("keeps a minimum score of zero, which is a real condition", () => {
    expect(withFilterField({}, { minScore: 0 })).toEqual({ minScore: 0 });
  });

  it("does not change the filter it was given", () => {
    const original: AudienceFilter = { language: "tr" };
    withFilterField(original, { language: "" });
    expect(original).toEqual({ language: "tr" });
  });
});

let host: MountedHost;
let latest: AudienceFilter = {};
const onChange = vi.fn();

beforeEach(() => {
  host = mountHost();
  latest = {};
  onChange.mockClear();
});

afterEach(() => {
  host.unmount();
});

function Harness({
  initial = {},
  connectedPlatforms,
}: {
  initial?: AudienceFilter;
  connectedPlatforms?: SocialPlatform[];
}) {
  const [value, setValue] = useState<AudienceFilter>(initial);
  useEffect(() => {
    latest = value;
  });
  return createElement(SegmentFilterFields, {
    value,
    connectedPlatforms,
    onChange: (next: AudienceFilter) => {
      onChange(next);
      setValue(next);
    },
  });
}

describe("SegmentFilterFields", () => {
  it("toggles platforms on and off from the compact picker", () => {
    host.render(createElement(Harness));
    toggleSearchableOptions("Accounts on", "X");
    expect(latest).toEqual({ platforms: ["x"] });
    toggleSearchableOptions("Accounts on", "Instagram");
    expect(latest).toEqual({ platforms: ["x", "instagram"] });
    toggleSearchableOptions("Accounts on", "X", "Instagram");
    expect(latest).toEqual({});
  });

  it("scopes platforms to connected accounts first and reveals others on demand", () => {
    host.render(createElement(Harness, { connectedPlatforms: ["x"] }));
    const trigger = fieldByLabel("Accounts on") as unknown as HTMLButtonElement;
    act(() => trigger.click());
    const initialLabels = Array.from(document.querySelectorAll('[role="option"]')).map((item) =>
      item.textContent?.trim(),
    );
    expect(initialLabels).toEqual(["X"]);

    act(() => buttonByText("All platforms")!.click());
    const allLabels = Array.from(document.querySelectorAll('[role="option"]')).map((item) =>
      item.textContent?.trim(),
    );
    expect(allLabels).toContain("X");
    expect(allLabels).toContain("Instagram");
    act(() => trigger.click());
  });

  it("filters by status and by how the person came in", () => {
    host.render(createElement(Harness));
    toggleSearchableOptions("Status", "Replied");
    toggleSearchableOptions("Came in through", "Comment");
    expect(latest).toEqual({ stages: ["replied"], sources: ["comment"] });
  });

  it("shows the chosen state of the filter it is given", () => {
    host.render(createElement(Harness, { initial: { platforms: ["x"], stages: ["new"] } }));
    expect(fieldByLabel("Accounts on").textContent).toContain("X");
    expect(fieldByLabel("Status").textContent).toContain("New");
  });

  it("stores the language trimmed and removes it when the field is emptied", () => {
    host.render(createElement(Harness));
    setFieldValue(fieldByLabel("Language"), " tr ");
    expect(latest).toEqual({ language: "tr" });
    setFieldValue(fieldByLabel("Language"), "");
    expect(latest).toEqual({});
  });

  it("stores a minimum interest score and removes it when the field is cleared", () => {
    host.render(createElement(Harness));
    setFieldValue(fieldByLabel("Minimum interest score"), "40");
    expect(latest).toEqual({ minScore: 40 });
    setFieldValue(fieldByLabel("Minimum interest score"), "");
    expect(latest).toEqual({});
  });

  it("stores the name or text to search for", () => {
    host.render(createElement(Harness));
    setFieldValue(fieldByLabel("Name or text contains"), "ada");
    expect(latest).toEqual({ query: "ada" });
  });

  it("stores each tag the owner adds with the Enter key", () => {
    host.render(createElement(Harness));
    const input = document.querySelector<HTMLInputElement>('input[placeholder="Add a tag"]');
    expect(input).toBeTruthy();
    setFieldValue(input!, "vip");
    act(() => {
      input!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(latest).toEqual({ tags: ["vip"] });
  });

  it("summarises the chosen conditions in one line and shows nothing when there are none", () => {
    host.render(createElement(Harness));
    expect(document.body.textContent).not.toContain("People who match all of");
    toggleSearchableOptions("Accounts on", "X");
    toggleSearchableOptions("Status", "Replied");
    expect(document.body.textContent).toContain(
      "People who match all of: Accounts on X; Stage Replied.",
    );
  });

  it("shows a platform logo beside each platform option", () => {
    host.render(createElement(Harness));
    const trigger = fieldByLabel("Accounts on") as unknown as HTMLButtonElement;
    act(() => trigger.click());
    const option = Array.from(document.querySelectorAll('[role="option"]')).find(
      (item) => item.textContent?.trim() === "Instagram",
    );
    expect(option?.querySelector("svg")).toBeTruthy();
  });

  it("keeps the optional conditions closed until one is set, then opens them by themselves", () => {
    host.render(createElement(Harness));
    expect(document.querySelector("details")?.open).toBe(false);
    host.unmount();
    host = mountHost();
    host.render(createElement(Harness, { initial: { language: "tr", tags: ["vip"] } }));
    expect(document.querySelector("details")?.open).toBe(true);
    expect(fieldByLabel("Language").value).toBe("tr");
  });

  it("keeps the exact filter shape the Host expects when several fields change", () => {
    host.render(createElement(Harness));
    toggleSearchableOptions("Accounts on", "X");
    toggleSearchableOptions("Status", "New");
    setFieldValue(fieldByLabel("Minimum interest score"), "0");
    expect(latest).toEqual({ platforms: ["x"], stages: ["new"], minScore: 0 });
  });
});
