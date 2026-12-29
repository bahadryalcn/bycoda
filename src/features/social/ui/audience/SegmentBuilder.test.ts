// @vitest-environment happy-dom
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostProject } from "../../../connections/public/protocol";
import { SegmentBuilder } from "./SegmentBuilder";
import {
  asClient,
  bodyText,
  buttonByText,
  clickButton,
  isBlocked,
  clientMock,
  fieldByLabel,
  flush,
  mountHost,
  pickOption,
  setFieldValue,
  toggleSearchableOptions,
  type ClientMock,
  type MountedHost,
} from "./audienceTestKit";

let host: MountedHost;

beforeEach(() => {
  host = mountHost();
});

afterEach(() => {
  host.unmount();
});

describe("SegmentBuilder", () => {
  it("keeps Save disabled until there is a name and at least one condition", async () => {
    const mock: ClientMock = clientMock();
    host.render(
      createElement(SegmentBuilder, {
        client: asClient(mock),
        onClose: vi.fn(),
        onSaved: vi.fn(),
      }),
    );
    await flush();
    expect(isBlocked(buttonByText("Save smart list"))).toBe(true);
    expect(bodyText()).toContain("Enter a name for the smart list.");

    setFieldValue(fieldByLabel("Smart list name"), "Turkish buyers");
    await flush();
    expect(isBlocked(buttonByText("Save smart list"))).toBe(true);
    expect(bodyText()).toContain("Add at least one condition.");
  });

  it("saves a dynamic smart list that carries the chosen filter", async () => {
    const mock: ClientMock = clientMock();
    const onSaved = vi.fn();
    const onClose = vi.fn();
    host.render(createElement(SegmentBuilder, { client: asClient(mock), onClose, onSaved }));
    await flush();

    setFieldValue(fieldByLabel("Smart list name"), "X buyers");
    toggleSearchableOptions("Accounts on", "X");
    await flush();

    const save = buttonByText("Save smart list");
    expect(save?.disabled).toBe(false);
    clickButton("Save smart list");
    await flush();

    expect(mock.lists.save).toHaveBeenCalledWith({
      name: "X buyers",
      kind: "dynamic",
      filter: { platforms: ["x"] },
      projectIds: [],
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it("requires a visible Project choice when All projects is active and uses the open project otherwise", async () => {
    const mock = clientMock();
    const projects = [
      { id: "p1", name: "Alpha" },
      { id: "p2", name: "Beta" },
    ] as HostProject[];
    host.render(
      createElement(SegmentBuilder, {
        client: asClient(mock),
        projects,
        initialFilter: { platforms: ["x"] },
        onClose: vi.fn(),
        onSaved: vi.fn(),
      }),
    );
    await flush();
    setFieldValue(fieldByLabel("Smart list name"), "X leads");
    expect(isBlocked(buttonByText("Save smart list"))).toBe(true);
    expect(bodyText()).toContain("Choose a project.");

    pickOption("Project", "Alpha");
    clickButton("Save smart list");
    await flush();
    expect(mock.lists.save).toHaveBeenCalledWith({
      name: "X leads",
      kind: "dynamic",
      filter: { platforms: ["x"] },
      projectIds: ["p1"],
    });
  });
});
