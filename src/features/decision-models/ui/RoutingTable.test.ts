// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { saveAllPending } from "../../../shared/ui/settings";
import { RoutingTable } from "./RoutingTable";
import { SourceOrderPicker } from "./SourceOrderPicker";
import { setInputValue } from "./decisionTestDom";

it("distinguishes a source search miss and clears only the search", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const change = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(SourceOrderPicker, {
          label: "Fallback",
          value: ["source"],
          // Search appears only for a long list of sources.
          sources: [
            { id: "source", name: "Alpha", kind: "local", adapter: "systemone", status: "ready" },
            ...Array.from({ length: 8 }, (_, index) => ({
              id: `extra-${index}`,
              name: `Extra ${index}`,
              kind: "local" as const,
              adapter: "systemone" as const,
              status: "ready" as const,
            })),
          ],
          disabled: false,
          onChange: change,
        }),
      ),
    );
    await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
    setInputValue(document.querySelector<HTMLInputElement>('[role="dialog"] input')!, "Unmatched");
    expect(document.body.textContent).toContain("No results");
    expect(document.body.textContent).not.toContain("No sources connected");
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent === "Clear search")!
        .click(),
    );
    expect(document.body.textContent).toContain("Alpha");
    expect(change).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("shows an unassigned route, preserves it on save and only resets it explicitly", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const save = vi.fn().mockResolvedValue({});
  const empty = { sourceIds: [], threshold: 0.8 };
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === label)!;
  try {
    await act(async () =>
      root.render(
        createElement(RoutingTable, {
          routing: { screen_state: empty, sentiment: { sourceIds: ["b"], threshold: 0 } },
          sources: [
            { id: "b", name: "Beta", kind: "local", adapter: "systemone", status: "ready" },
          ],
          busy: false,
          onSave: save,
        }),
      ),
    );
    expect(container.textContent).toContain("No source assigned");
    await act(async () => button("Customize").click());
    expect(container.querySelector('[aria-label="Screen type"]')?.textContent).toContain(
      "No source assigned",
    );
    const field = container.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
    expect(field.value).toBe("0.85");
    setInputValue(field, "0");
    expect(button("Save routing").disabled).toBe(true);
    setInputValue(field, "0.01");
    expect(
      container.querySelector('[aria-label="Decrease value"]')!.getAttribute("aria-disabled"),
    ).toBe("true");
    setInputValue(field, "0,876");
    await act(async () => {
      field.dispatchEvent(new Event("focusout", { bubbles: true }));
    });
    expect(field.value).toBe("0.876");
    await act(async () => button("Save routing").click());
    expect(save).toHaveBeenCalledWith({
      screen_state: empty,
      sentiment: { sourceIds: ["b"], threshold: 0.876 },
    });
    await act(async () => button("Done").click());
    expect(container.textContent).toContain("0.876");
    await act(async () => button("Customize").click());
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Reset to automatic"]')!.click(),
    );
    await act(async () => button("Save routing").click());
    expect(save.mock.calls[1][0]).not.toHaveProperty("screen_state");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("blocks only new choices at the routing limit even during search", async () => {
  const sources = Array.from({ length: 17 }, (_, i) => ({
    id: String(i),
    name: `Model ${i}`,
    kind: "local" as const,
    adapter: "systemone" as const,
    status: "ready" as const,
  }));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const change = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(SourceOrderPicker, {
          label: "Sources",
          value: sources.slice(0, 16).map((s) => s.id),
          sources,
          disabled: false,
          onChange: change,
        }),
      ),
    );
    await act(async () => container.querySelector("button")!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    const search = dialog.querySelector<HTMLInputElement>("input")!;
    setInputValue(search, "Model 16");
    expect(dialog.textContent).toContain("Remove a source before adding another.");
    expect(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(true);
    setInputValue(search, "Model 15");
    await act(async () =>
      dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
    );
    expect(change).toHaveBeenCalledWith(sources.slice(0, 15).map((s) => s.id));
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each(["0.8", "unfinished"])(
  "keeps the owner's threshold draft across incoming Host routing: %s",
  async (value) => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const save = vi.fn();
    const render = (threshold: number) =>
      root.render(
        createElement(RoutingTable, {
          routing: { generic: { sourceIds: ["source"], threshold } },
          sources: [],
          busy: false,
          onSave: save,
        }),
      );
    try {
      await act(async () => render(0.9));
      await act(async () =>
        [...container.querySelectorAll<HTMLButtonElement>("button")]
          .find((button) => button.textContent === "Customize")!
          .click(),
      );
      const field = container.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
      setInputValue(field, value);
      await act(async () => render(0.7));
      expect(field.value).toBe(value);
      const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (entry) => entry.textContent === "Save routing",
      )!;
      expect(button.disabled).toBe(value === "unfinished");
      expect(save).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  },
);

it("keeps ordered source names and their count inside the selector", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(RoutingTable, {
          routing: {
            screen_state: { sourceIds: ["clef-flash", "Clef-Flash-Q4_K_M"], threshold: 0.85 },
          },
          sources: [],
          busy: false,
          onSave: vi.fn(),
        }),
      ),
    );
    await act(async () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === "Customize")!.click(),
    );
    const trigger = container.querySelector('button[aria-haspopup="dialog"]')!;
    expect(trigger.textContent).toContain("1 clef-flash");
    expect(trigger.textContent).toContain("2 Clef-Flash-Q4_K_M");
    expect(trigger.querySelectorAll('[data-size="xs"]')).toHaveLength(2);
    expect(container.querySelector("ol")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("localizes unmatched source IDs in collapsed badges when sources are present", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(RoutingTable, {
          routing: {
            screen_state: { sourceIds: ["stale-wire-id", "s2"], threshold: 0.85 },
          },
          sources: [
            { id: "s2", name: "Beta", kind: "local", adapter: "systemone", status: "ready" },
          ],
          busy: false,
          onSave: vi.fn(),
        }),
      ),
    );
    expect(container.textContent).toContain("1 Unavailable source");
    expect(container.textContent).toContain("2 Beta");
    expect(container.textContent).not.toContain("stale-wire-id");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("reconciles removed sources from retained edits without discarding unrelated task choices", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const sourceA = {
    id: "s1",
    name: "Alpha",
    kind: "local" as const,
    adapter: "systemone" as const,
    status: "ready" as const,
  };
  const sourceB = {
    id: "s2",
    name: "Beta",
    kind: "local" as const,
    adapter: "systemone" as const,
    status: "ready" as const,
  };
  try {
    await act(async () =>
      root.render(
        createElement(RoutingTable, {
          routing: {
            screen_state: { sourceIds: ["s1", "s2"], threshold: 0.85 },
            sentiment: { sourceIds: ["s2"], threshold: 0.85 },
          },
          sources: [sourceA, sourceB],
          busy: false,
          onSave: vi.fn(),
        }),
      ),
    );
    await act(async () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === "Customize")!.click(),
    );
    // Edit sentiment threshold (unrelated to s1 removal).
    const inputs = [...container.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]')];
    setInputValue(inputs[1]!, "0.75");

    // Host removes s1 and returns pruned routing.
    await act(async () =>
      root.render(
        createElement(RoutingTable, {
          routing: {
            screen_state: { sourceIds: ["s2"], threshold: 0.85 },
            sentiment: { sourceIds: ["s2"], threshold: 0.85 },
          },
          sources: [sourceB],
          busy: false,
          onSave: vi.fn(),
        }),
      ),
    );
    expect(container.textContent).not.toContain("Alpha");
    expect(container.textContent).not.toContain("s1");
    expect(inputs[1]!.value).toBe("0.75");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("drops invalid threshold text when a task loses its last source via Host removal or manual removal", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const save = vi.fn().mockResolvedValue({});
  const sourceA = {
    id: "s1",
    name: "Alpha",
    kind: "local" as const,
    adapter: "systemone" as const,
    status: "ready" as const,
  };
  const sourceB = {
    id: "s2",
    name: "Beta",
    kind: "local" as const,
    adapter: "systemone" as const,
    status: "ready" as const,
  };
  try {
    await act(async () =>
      root.render(
        createElement(RoutingTable, {
          routing: {
            screen_state: { sourceIds: ["s1"], threshold: 0.85 },
            sentiment: { sourceIds: ["s2"], threshold: 0.85 },
          },
          sources: [sourceA, sourceB],
          busy: false,
          onSave: save,
        }),
      ),
    );
    await act(async () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === "Customize")!.click(),
    );
    // Type an invalid threshold on screen_state and a valid edit on sentiment.
    const inputs = [...container.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]')];
    setInputValue(inputs[0]!, "unfinished");
    setInputValue(inputs[1]!, "0.75");
    const saveButton = () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent === "Save routing",
      );
    expect(saveButton()!.disabled).toBe(true);

    // Host removes s1, pruning screen_state's only source.
    await act(async () =>
      root.render(
        createElement(RoutingTable, {
          routing: {
            sentiment: { sourceIds: ["s2"], threshold: 0.85 },
          },
          sources: [sourceB],
          busy: false,
          onSave: save,
        }),
      ),
    );
    expect(saveButton()!.disabled).toBe(false);

    // Now type an invalid threshold on sentiment, then remove its last source (Beta) by hand.
    const remainingInput = container.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
    setInputValue(remainingInput, "bad");
    expect(saveButton()!.disabled).toBe(true);
    const picker = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    await act(async () => picker.click());
    const betaCheckbox = document.querySelector<HTMLInputElement>(
      '[role="dialog"] input[type="checkbox"]',
    )!;
    await act(async () => betaCheckbox.click());
    expect(saveButton()!.disabled).toBe(false);
    await act(async () => saveButton()!.click());
    expect(save).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("confirms persisted routing on its save button and clears confirmation on edits", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const save = vi.fn().mockResolvedValue({});
  try {
    await act(async () =>
      root.render(
        createElement(RoutingTable, {
          routing: { screen_state: { sourceIds: ["s1"], threshold: 0.9 } },
          sources: [],
          busy: false,
          onSave: save,
        }),
      ),
    );
    // A custom route exists, so the header must not claim everything is automatic.
    expect(container.textContent).not.toContain("Automatic: local models first");
    expect(container.textContent).toContain("Other tasks: local models first");
    await act(async () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === "Customize")!.click(),
    );
    const input = container.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
    const edit = async (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await edit("0.8");
    await act(async () =>
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent === "Save routing")!
        .click(),
    );
    expect(save).toHaveBeenCalledOnce();
    await act(async () =>
      root.render(
        createElement(RoutingTable, {
          routing: save.mock.calls[0][0],
          sources: [],
          busy: false,
          onSave: save,
        }),
      ),
    );
    expect(container.textContent).toContain("Saved");
    expect(container.textContent).not.toContain("Discard");
    expect(container.textContent).not.toContain("Saved.");
    await edit("0.7");
    expect(
      [...container.querySelectorAll("button")].some(
        (button) => button.textContent === "Save routing",
      ),
    ).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps automatic tasks compact until customization is requested", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(RoutingTable, { routing: {}, sources: [], busy: false, onSave: vi.fn() }),
      ),
    );
    expect(container.querySelector('input[inputmode="decimal"]')).toBeNull();
    expect(container.textContent).not.toContain("unsaved change");
    expect(container.textContent).not.toContain("Save routing");
    expect(container.textContent).toContain("Automatic: local models first");
    await act(async () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === "Customize")!.click(),
    );
    expect(container.querySelector('input[inputmode="decimal"]')).toBeNull();
    expect(container.querySelector('button[aria-haspopup="dialog"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("retains routing edits when privacy returns equivalent saved routing and discards explicitly", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const routing = { screen_state: { sourceIds: ["s1"], threshold: 0.9 } };
  const props = { routing, sources: [], busy: false, onSave: vi.fn() };
  try {
    await act(async () => root.render(createElement(RoutingTable, props)));
    await act(async () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === "Customize")!.click(),
    );
    const input = container.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "0.8");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      root.render(createElement(RoutingTable, { ...props, routing: structuredClone(routing) })),
    );
    expect(input.value).toBe("0.8");
    expect(container.textContent).toContain("1 unsaved change");
    await act(async () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === "Discard")!.click(),
    );
    expect(input.value).toBe("0.90");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps localized decimal drafts, validates bounds, and steps by one hundredth", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const save = vi.fn().mockResolvedValue({});
  try {
    await act(async () =>
      root.render(
        createElement(RoutingTable, {
          routing: { screen_state: { sourceIds: ["s1"], threshold: 0.8 } },
          sources: [],
          busy: false,
          onSave: save,
        }),
      ),
    );
    expect(container.querySelector('input[inputmode="decimal"]')).toBeNull();
    expect(container.textContent).toContain("0.80");
    await act(async () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === "Customize")!.click(),
    );
    const input = container.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
    const edit = async (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await edit("1.01");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    await edit("0,75");
    expect(input.getAttribute("aria-invalid")).not.toBe("true");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Increase value"]')!.click(),
    );
    expect(input.value).toBe("0.76");
    await act(async () =>
      [...container.querySelectorAll("button")]
        .find((b) => b.textContent === "Save routing")!
        .click(),
    );
    expect(save.mock.calls[0][0].screen_state.threshold).toBe(0.76);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("resets a custom task without changing other task routes", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onSave = vi.fn().mockResolvedValue({});
  const route = { sourceIds: ["s1"], threshold: 0.7 };
  try {
    await act(async () =>
      root.render(
        createElement(RoutingTable, {
          routing: { screen_state: route, generic: route },
          sources: [],
          busy: false,
          onSave,
        }),
      ),
    );
    await act(async () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === "Customize")!.click(),
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Reset to automatic"]')!
        .click(),
    );
    await act(async () =>
      [...container.querySelectorAll("button")]
        .find((b) => b.textContent === "Save routing")!
        .click(),
    );
    expect(onSave.mock.calls[0][0]).toEqual({ generic: route });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each([
  { outcome: "the Host acknowledges", reject: false, acknowledged: true },
  { outcome: "the Host rejects", reject: true, acknowledged: false },
])(
  "Save and leave acknowledges the routing only when $outcome the save",
  async ({ reject, acknowledged }) => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onSave = reject
      ? vi.fn().mockRejectedValue(new Error("Host unavailable"))
      : vi.fn().mockResolvedValue(undefined);
    try {
      await act(async () =>
        root.render(
          createElement(RoutingTable, {
            routing: { generic: { sourceIds: ["source"], threshold: 0.9 } },
            sources: [],
            busy: false,
            onSave,
          }),
        ),
      );
      await act(async () =>
        [...container.querySelectorAll<HTMLButtonElement>("button")]
          .find((button) => button.textContent === "Customize")!
          .click(),
      );
      const field = container.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
      setInputValue(field, "0.8");
      let result: boolean | undefined;
      await act(async () => {
        result = await saveAllPending();
      });
      expect(onSave).toHaveBeenCalledOnce();
      expect(result).toBe(acknowledged);
      if (!acknowledged) {
        // A rejected save keeps the owner's draft and leaves Save available for a retry.
        expect(field.value).toBe("0.8");
        expect(
          [...container.querySelectorAll<HTMLButtonElement>("button")].find(
            (button) => button.textContent === "Save routing",
          )?.disabled,
        ).toBe(false);
      }
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  },
);
