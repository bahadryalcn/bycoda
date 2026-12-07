// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Badge, statusBadgeTone } from "./Badge";
import { StatusDot } from "./StatusDot";
import { Check, Clock } from "./icons";

async function render(node: ReturnType<typeof createElement>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(node));
  return {
    container,
    update: async (node: ReturnType<typeof createElement>) => {
      await act(async () => root.render(node));
    },
    done: () => {
      act(() => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    },
  };
}

it("names a text-less status dot for assistive technology", async () => {
  const { container, done } = await render(
    createElement(Badge, { variant: "dot", tone: "success", label: "Online" }),
  );
  try {
    const badge = container.querySelector('[role="img"]')!;
    expect(badge.getAttribute("aria-label")).toBe("Online");
  } finally {
    done();
  }
});

it("replaces changing labels and counters without retaining previous values", async () => {
  const badge = await render(createElement(Badge, { tone: "accent" }, "Running"));
  try {
    for (const [tone, text] of [
      ["warning", "Interrupted"],
      ["success", "Done"],
      ["neutral", "47 steps"],
      ["neutral", "59 steps"],
      ["danger", "2 failed"],
      ["danger", "4 failed"],
    ] as const) {
      await badge.update(createElement(Badge, { tone }, text));
      expect(badge.container.textContent).toBe(text);
      expect(badge.container.firstElementChild?.getAttribute("data-tone")).toBe(tone);
    }
  } finally {
    badge.done();
  }
});

it("uses an accessible shared accent dot for running work", async () => {
  const { container, done } = await render(
    createElement(StatusDot, { label: "Running", tone: statusBadgeTone("running") }),
  );
  try {
    const dot = container.querySelector('[role="img"]')!;
    expect(dot.getAttribute("aria-label")).toBe("Running");
    expect(dot.getAttribute("data-tone")).toBe("accent");
  } finally {
    done();
  }
});

it("replaces status icons and keeps current content visible immediately", async () => {
  const badge = await render(
    createElement(Badge, { icon: createElement(Clock, { "data-testid": "old-icon" }) }, "Running"),
  );
  try {
    const text = badge.container.querySelector('[class*="text"]') as HTMLElement;
    expect(text.style.opacity).not.toBe("0");
    await badge.update(
      createElement(Badge, { icon: createElement(Check, { "data-testid": "new-icon" }) }, "Done"),
    );
    expect(badge.container.querySelectorAll("svg")).toHaveLength(1);
    expect(badge.container.querySelector('[data-testid="old-icon"]')).toBeNull();
    expect(badge.container.querySelector('[data-testid="new-icon"]')).not.toBeNull();
    expect(badge.container.querySelector("svg")?.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(badge.container.textContent).toBe("Done");
    expect(
      (badge.container.querySelector('[class*="text"]') as HTMLElement).style.opacity,
    ).not.toBe("0");
  } finally {
    badge.done();
  }
});

it("renders a decorative compact dot without adding a status name", async () => {
  const { container, done } = await render(
    createElement(StatusDot, { size: "compact", tone: "secondary", preserveColors: true }),
  );
  try {
    const dot = container.firstElementChild!;
    expect(dot.getAttribute("aria-hidden")).toBe("true");
    expect(dot.getAttribute("role")).toBeNull();
    expect(dot.getAttribute("data-size")).toBe("compact");
  } finally {
    done();
  }
});

it("defaults counters to neutral while preserving explicit attention tones", async () => {
  const counter = await render(createElement(Badge, { variant: "count" }, 128));
  try {
    expect(counter.container.firstElementChild?.className).toContain("neutral");
    expect(counter.container.textContent).toBe("99+");
    expect(counter.container.firstElementChild?.getAttribute("aria-label")).toBe("128");
  } finally {
    counter.done();
  }
  const attention = await render(createElement(Badge, { variant: "count", tone: "warning" }, 3));
  try {
    expect(attention.container.firstElementChild?.className).toContain("warning");
  } finally {
    attention.done();
  }
});

it("caps a count above max", async () => {
  const { container, done } = await render(
    createElement(Badge, { variant: "count", max: 99 }, 120),
  );
  try {
    expect(container.textContent).toBe("99+");
  } finally {
    done();
  }
});

it("keeps the real number of a capped count and names context through label", async () => {
  const capped = await render(createElement(Badge, { variant: "count", max: 9 }, 128));
  try {
    expect(capped.container.textContent).toBe("9+");
    expect(capped.container.firstElementChild?.getAttribute("aria-label")).toBe("128");
  } finally {
    capped.done();
  }
  const named = await render(createElement(Badge, { variant: "count", label: "12 unread" }, 12));
  try {
    expect(named.container.firstElementChild?.getAttribute("aria-label")).toBe("12 unread");
  } finally {
    named.done();
  }
});

it("treats a dot without text or name as decoration, never as a colour-only status", async () => {
  const bare = await render(createElement(Badge, { variant: "dot", tone: "danger" }));
  try {
    const badge = bare.container.firstElementChild!;
    expect(badge.getAttribute("aria-hidden")).toBe("true");
    expect(badge.getAttribute("role")).toBeNull();
  } finally {
    bare.done();
  }
  const labelled = await render(createElement(Badge, { variant: "dot", tone: "danger" }, "Failed"));
  try {
    expect(labelled.container.firstElementChild?.getAttribute("aria-hidden")).toBeNull();
    expect(labelled.container.textContent).toBe("Failed");
  } finally {
    labelled.done();
  }
});

it("renders a decorative activity glyph with a semantic tone", async () => {
  const badge = await render(
    createElement(
      Badge,
      { shape: "icon", tone: "warning", "aria-hidden": true },
      createElement(Check),
    ),
  );
  try {
    expect(badge.container.firstElementChild?.getAttribute("data-shape")).toBe("icon");
    expect(badge.container.firstElementChild?.getAttribute("data-tone")).toBe("warning");
    expect(badge.container.querySelector("svg")).not.toBeNull();
  } finally {
    badge.done();
  }
});

it("opts a status dot into its floating halo without changing status semantics", async () => {
  const dot = await render(
    createElement(StatusDot, { tone: "warning", label: "Connecting", halo: "floating" }),
  );
  try {
    const element = dot.container.firstElementChild!;
    expect(element.getAttribute("data-halo")).toBe("floating");
    expect(element.getAttribute("aria-label")).toBe("Connecting");
    expect(element.getAttribute("data-tone")).toBe("warning");
  } finally {
    dot.done();
  }
});

it("exposes diamond status geometry without changing its tone", async () => {
  const dot = await render(createElement(StatusDot, { tone: "warning", shape: "diamond" }));
  try {
    expect(dot.container.firstElementChild?.getAttribute("data-shape")).toBe("diamond");
    expect(dot.container.firstElementChild?.getAttribute("data-tone")).toBe("warning");
  } finally {
    dot.done();
  }
});

it("offers a nine-pixel presence dot with hollow offline state", async () => {
  const dot = await render(
    createElement(StatusDot, { tone: "muted", appearance: "presence", hollow: true }),
  );
  try {
    expect(dot.container.firstElementChild?.getAttribute("data-appearance")).toBe("presence");
    expect(dot.container.firstElementChild?.getAttribute("data-hollow")).toBe("true");
  } finally {
    dot.done();
  }
});

it("renders the removable chip with a named remove action", async () => {
  const onRemove = vi.fn();
  const chip = await render(createElement(Badge, { onRemove, removeLabel: "Remove main" }, "main"));
  try {
    expect(chip.container.firstElementChild?.className).toContain("chip");
    const remove = chip.container.querySelector<HTMLButtonElement>("button")!;
    expect(remove.getAttribute("aria-label")).toBe("Remove main");
    await act(async () => remove.click());
    expect(onRemove).toHaveBeenCalledOnce();
  } finally {
    chip.done();
  }
});
