import { describe, expect, it, vi } from "vitest";
import {
  COMPOSER_MAX_HEIGHT,
  composerMaxHeight,
  readingComposerMaxHeight,
  resizeComposer,
} from "./composerResize";

function field(scrollHeight: number, height = "") {
  return { style: { height }, scrollHeight };
}

describe("resizeComposer", () => {
  it("restores the intrinsic empty field without a layout read on tab activation", () => {
    const measure = vi.fn(() => 180);
    const el = {
      value: "",
      style: { height: "180px" },
      get scrollHeight() {
        return measure();
      },
    };
    resizeComposer(el);
    expect(el.style.height).toBe("");
    expect(measure).not.toHaveBeenCalled();
  });
  it("keeps a capped append stable but remeasures deletion and width changes", () => {
    let reads = 0;
    const el = {
      style: { height: "" },
      value: "large draft",
      clientWidth: 500,
      get scrollHeight() {
        reads++;
        return 400;
      },
    };
    resizeComposer(el);
    reads = 0;
    el.value += " appended";
    resizeComposer(el);
    expect(reads).toBe(0);
    el.value = "short";
    resizeComposer(el);
    expect(reads).toBeGreaterThan(0);
    reads = 0;
    el.value += " appended";
    el.clientWidth = 700;
    resizeComposer(el);
    expect(reads).toBeGreaterThan(0);
  });
  it("holds occupied space during auto measurement and restores the wrapper", () => {
    const wrapper = { style: { minHeight: "20px" }, offsetHeight: 180 };
    const style = { height: "160px" };
    let measuring = false;
    const el = {
      style,
      parentElement: wrapper,
      get scrollHeight() {
        if (style.height === "auto") {
          measuring = true;
          expect(wrapper.style.minHeight).toBe("180px");
        }
        return 72;
      },
    };
    resizeComposer(el);
    expect(measuring).toBe(true);
    expect(style.height).toBe("72px");
    expect(wrapper.style.minHeight).toBe("20px");
  });
  it("grows the field to fit the draft", () => {
    const el = field(88);
    resizeComposer(el);
    expect(el.style.height).toBe("88px");
  });

  it("stops growing at the max height", () => {
    const el = field(400);
    resizeComposer(el);
    expect(el.style.height).toBe(`${COMPOSER_MAX_HEIGHT}px`);
  });

  it("supports a taller field without changing the composer default", () => {
    const el = field(400);
    resizeComposer(el, Number.POSITIVE_INFINITY);
    expect(el.style.height).toBe("400px");
  });

  it("leaves the height alone when the field has no layout box", () => {
    const el = field(0, "88px");
    resizeComposer(el);
    expect(el.style.height).toBe("88px");
  });

  it("uses the viewport-relative reading ceiling only inside a reading composer", () => {
    const reading = { ...field(400), closest: (selector: string) => selector.includes("reading") };
    const normal = { ...field(400), closest: () => null };
    resizeComposer(reading);
    resizeComposer(normal);
    expect(reading.style.height).toBe(`${composerMaxHeight(reading)}px`);
    expect(reading.style.height).not.toBe(`${COMPOSER_MAX_HEIGHT}px`);
    expect(normal.style.height).toBe(`${COMPOSER_MAX_HEIGHT}px`);
  });

  it("keeps a short draft unclipped and scales the reading ceiling with the window", () => {
    expect(readingComposerMaxHeight(300)).toBe(68);
    expect(readingComposerMaxHeight(560)).toBe(112);
    expect(readingComposerMaxHeight(800)).toBe(132);
    expect(readingComposerMaxHeight(2000)).toBe(132);
    expect(readingComposerMaxHeight(2000)).toBeLessThan(COMPOSER_MAX_HEIGHT);
  });

  it("avoids collapsing height to auto while appending below maxHeight and matches full measurement", () => {
    const heightWrites: string[] = [];
    const minHeightWrites: string[] = [];
    let currentHeight = "";
    let currentMinHeight = "";
    const wrapper = {
      offsetHeight: 68,
      style: {
        get minHeight() {
          return currentMinHeight;
        },
        set minHeight(value: string) {
          currentMinHeight = value;
          minHeightWrites.push(value);
        },
      },
    };
    let contentHeight = 68;
    let scrollReads = 0;
    const el = {
      value: "a",
      clientWidth: 600,
      parentElement: wrapper,
      style: {
        textIndent: "",
        get height() {
          return currentHeight;
        },
        set height(value: string) {
          currentHeight = value;
          heightWrites.push(value);
        },
      },
      get scrollHeight() {
        scrollReads++;
        if (currentHeight === "auto" || !currentHeight) return contentHeight;
        const boxHeight = Number.parseFloat(currentHeight);
        return Math.max(contentHeight, boxHeight);
      },
    };

    // Initial non-empty measurement uses the full auto path.
    resizeComposer(el);
    expect(currentHeight).toBe("68px");
    heightWrites.length = 0;
    minHeightWrites.length = 0;

    // Appending on the same line: no collapse, no height or wrapper writes.
    el.value = "ab";
    resizeComposer(el);
    expect(currentHeight).toBe("68px");
    expect(heightWrites).toEqual([]);
    expect(minHeightWrites).toEqual([]);

    // Appending past a line wrap: grows directly without collapsing to auto.
    el.value = "ab\nline2\nline3";
    contentHeight = 90;
    resizeComposer(el);
    expect(currentHeight).toBe("90px");
    expect(heightWrites).toEqual(["90px"]);
    expect(minHeightWrites).toEqual([]);

    // Appending past maxHeight: caps directly without collapsing to auto.
    heightWrites.length = 0;
    el.value += "\n".repeat(12);
    contentHeight = 310;
    resizeComposer(el);
    expect(currentHeight).toBe(`${COMPOSER_MAX_HEIGHT}px`);
    expect(heightWrites).toEqual([`${COMPOSER_MAX_HEIGHT}px`]);
    expect(minHeightWrites).toEqual([]);

    // Further appends once capped skip even scrollHeight reads.
    scrollReads = 0;
    el.value += "more";
    resizeComposer(el);
    expect(scrollReads).toBe(0);
    expect(currentHeight).toBe(`${COMPOSER_MAX_HEIGHT}px`);
  });

  it("collapses to auto when text shrinks, is replaced, width/indent change, or density/zoom change", () => {
    const heightWrites: string[] = [];
    let currentHeight = "";
    let contentHeight = 112;
    const el = {
      value: "line 1\nline 2\nline 3",
      clientWidth: 600,
      style: {
        textIndent: "",
        get height() {
          return currentHeight;
        },
        set height(value: string) {
          currentHeight = value;
          heightWrites.push(value);
        },
      },
      get scrollHeight() {
        if (currentHeight === "auto" || !currentHeight) return contentHeight;
        return Math.max(contentHeight, Number.parseFloat(currentHeight));
      },
    };

    resizeComposer(el);
    expect(currentHeight).toBe("112px");

    // Deletion shrinks back down via auto.
    heightWrites.length = 0;
    el.value = "line 1";
    contentHeight = 68;
    resizeComposer(el);
    expect(heightWrites).toEqual(["auto", "68px"]);

    // Replacement (even longer) uses auto because it is not a pure append.
    heightWrites.length = 0;
    el.value = "replaced longer text";
    contentHeight = 90;
    resizeComposer(el);
    expect(heightWrites).toEqual(["auto", "90px"]);

    // Width change triggers auto remeasure even on append.
    heightWrites.length = 0;
    el.value += " more";
    el.clientWidth = 420;
    contentHeight = 112;
    resizeComposer(el);
    expect(heightWrites).toEqual(["auto", "112px"]);

    // textIndent change triggers auto remeasure even on append.
    heightWrites.length = 0;
    el.value += " more";
    el.style.textIndent = "48px";
    contentHeight = 134;
    resizeComposer(el);
    expect(heightWrites).toEqual(["auto", "134px"]);

    // Clear on send resets inline height and invalidates cache.
    heightWrites.length = 0;
    el.value = "";
    resizeComposer(el);
    expect(heightWrites).toEqual([""]);

    // Draft restore after clear measures fresh via auto.
    heightWrites.length = 0;
    el.value = "restored";
    contentHeight = 68;
    resizeComposer(el);
    expect(heightWrites).toEqual(["auto", "68px"]);

    // Density / root style / zoom change triggers auto remeasure even on append.
    const previousDocument = globalThis.document;
    const previousWindow = globalThis.window;
    let density = "compact";
    let rootStyle = "";
    let dpr = 1;
    vi.stubGlobal("document", {
      documentElement: {
        className: "",
        getAttribute: (name: string) =>
          name === "data-control-density" ? density : name === "style" ? rootStyle : null,
      },
    });
    vi.stubGlobal("window", { devicePixelRatio: 1, innerHeight: 900 });
    try {
      // Prime cache under stubbed document/window.
      el.value = "a";
      contentHeight = 68;
      resizeComposer(el);
      heightWrites.length = 0;

      // Density change on append must remeasure via auto.
      density = "touch";
      el.value = "ab";
      contentHeight = 80;
      resizeComposer(el);
      expect(heightWrites).toEqual(["auto", "80px"]);

      // Root style/font change on append must remeasure via auto.
      heightWrites.length = 0;
      rootStyle = "--ui-type-scale: 1.25;";
      el.value = "abc";
      contentHeight = 96;
      resizeComposer(el);
      expect(heightWrites).toEqual(["auto", "96px"]);

      // Zoom (devicePixelRatio) change on append must remeasure via auto.
      heightWrites.length = 0;
      dpr = 1.5;
      vi.stubGlobal("window", { devicePixelRatio: dpr, innerHeight: 900 });
      el.value = "abcd";
      contentHeight = 104;
      resizeComposer(el);
      expect(heightWrites).toEqual(["auto", "104px"]);
    } finally {
      vi.stubGlobal("document", previousDocument);
      vi.stubGlobal("window", previousWindow);
    }
  });
});
