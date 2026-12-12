// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  currentTranscriptRange,
  transcriptMutationNeedsRepaint,
  transcriptWordRanges,
} from "./transcriptHighlights";

describe("transcriptMutationNeedsRepaint", () => {
  function record(target: Node, extra: Partial<MutationRecord> = {}): MutationRecord {
    return { target, removedNodes: [], ...extra } as MutationRecord;
  }

  it("ignores streaming changes in items that cannot contain the query", () => {
    const root = document.createElement("div");
    root.innerHTML = `<div data-transcript-search-item><p>unrelated output</p></div>`;
    const item = root.firstElementChild as HTMLElement;

    expect(transcriptMutationNeedsRepaint([record(item)], "needle")).toBe(false);
  });

  it("repaints when a mutated item contains the query", () => {
    const root = document.createElement("div");
    root.innerHTML = `<div data-transcript-search-item><p>found the NEEDLE here</p></div>`;
    const text = root.querySelector("p")?.firstChild as Text;

    expect(transcriptMutationNeedsRepaint([record(text)], "needle")).toBe(true);
  });

  it("repaints structural changes outside a searchable item", () => {
    const root = document.createElement("div");

    expect(transcriptMutationNeedsRepaint([record(root)], "needle")).toBe(true);
  });

  it("repaints when an in-place text change removes the query", () => {
    const root = document.createElement("div");
    root.innerHTML = `<div data-transcript-search-item><p>all done</p></div>`;
    const text = root.querySelector("p")?.firstChild as Text;

    expect(
      transcriptMutationNeedsRepaint(
        [record(text, { type: "characterData", oldValue: "deploy failed" })],
        "failed",
      ),
    ).toBe(true);
  });

  it("repaints when a character edit breaks a cross-node match", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <div data-transcript-search-item>
        <p><span>nee</span><span>dle</span></p>
      </div>
    `;
    const text = root.querySelector("span")?.firstChild as Text;

    expect(
      transcriptMutationNeedsRepaint(
        [record(text, { type: "characterData", oldValue: "nee" })],
        "needle",
      ),
    ).toBe(true);
  });

  it("repaints node removals that could drop a match", () => {
    const root = document.createElement("div");
    const item = document.createElement("div");
    item.setAttribute("data-transcript-search-item", "");
    root.append(item);

    expect(
      transcriptMutationNeedsRepaint(
        [record(item, { type: "childList", removedNodes: [document.createTextNode("needle")] })],
        "needle",
      ),
    ).toBe(true);
  });

  it("uses the same unicode case folding as the highlighter", () => {
    const root = document.createElement("div");
    root.innerHTML = `<div data-transcript-search-item><p>GÜL</p></div>`;

    expect(transcriptMutationNeedsRepaint([record(root.firstChild!)], "gul")).toBe(true);
  });

  it("does nothing without a query", () => {
    const root = document.createElement("div");
    expect(transcriptMutationNeedsRepaint([record(root)], "  ")).toBe(false);
  });
});

describe("transcriptWordRanges", () => {
  it("finds the selected word past the paint limit without adding it to background ranges", () => {
    const root = document.createElement("div");
    root.innerHTML = `<div data-transcript-search-item>${"needle ".repeat(1001)}</div>
      <section id="tail"><div data-transcript-search-item data-transcript-search-current="true">one <b>nee</b>dle</div></section>`;
    const ranges = transcriptWordRanges(root, "needle");
    expect(ranges.matches).toHaveLength(1000);
    expect(ranges.current?.toString()).toBe("needle");
    expect(ranges.current?.startContainer.parentElement?.tagName).toBe("B");
    expect(transcriptWordRanges(root, "needle", root.querySelector("#tail")!).current).toBeNull();
  });
  it("separates unchanged history ranges from the streaming turn", () => {
    const root = document.createElement("div");
    root.innerHTML = `<section><div data-transcript-search-item>needle history</div></section>
      <section id="live"><div data-transcript-search-item data-transcript-search-current="true">needle live</div></section>`;
    const tail = root.querySelector<HTMLElement>("#live")!;
    const history = transcriptWordRanges(root, "needle", tail);
    expect(history.matches).toHaveLength(1);
    expect(history.current).toBeNull();
    expect(transcriptWordRanges(tail, "needle").current?.toString()).toBe("needle");
    tail.firstElementChild!.textContent = "changed live";
    expect(history.matches[0].toString()).toBe("needle");
    expect(transcriptWordRanges(tail, "needle").matches).toHaveLength(0);
  });
  it("highlights only matching words, including text split by formatting", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <div data-transcript-search-item>
        <pre data-selectable-agent-response="one">Hey can you check the notes?</pre>
      </div>
      <div data-transcript-search-item data-transcript-search-current="true">
        <div data-selectable-agent-response="two"><p>Hey <strong>can</strong> you review it?</p></div>
        <button>Hey can you</button>
      </div>
    `;

    const result = transcriptWordRanges(root, "hey can you");
    expect(result.matches.map((range) => range.toString())).toEqual(["Hey can you", "Hey can you"]);
    expect(result.current).toBe(result.matches[1]);
  });

  it("treats punctuation in a query literally", () => {
    const root = document.createElement("div");
    root.innerHTML = `<div data-transcript-search-item><pre data-selectable-agent-response="one">foo.bar fooXbar</pre></div>`;
    expect(transcriptWordRanges(root, "foo.bar").matches.map((range) => range.toString())).toEqual([
      "foo.bar",
    ]);
  });

  it("selects the requested folded phrase across inline nodes and beyond the paint cap", () => {
    const root = document.createElement("div");
    root.innerHTML = `<div data-transcript-search-item data-transcript-search-current="true">
      <p>${"gül bahçesi ".repeat(1001)}<b>GÜL</b> bahçesi</p></div>`;
    const ranges = transcriptWordRanges(root, "gul bahcesi", undefined, 1001);
    expect(ranges.matches).toHaveLength(1000);
    expect(ranges.current?.toString()).toBe("GÜL bahçesi");
    expect(ranges.current?.startContainer.parentElement?.tagName).toBe("B");
    expect(currentTranscriptRange(root, "gul bahcesi", undefined, 1002)).toBeNull();
    expect(currentTranscriptRange(root, "bahcesi gul", undefined, 0)?.toString()).toBe(
      "bahçesi gül",
    );
  });

  it("anchors an unordered multiword hit to its first matching word", () => {
    const root = document.createElement("div");
    root.innerHTML = `<div data-transcript-search-item data-transcript-search-current="true">
      <p>Bağlantı</p><p>Yeniden kuruldu, bağlantı çalışıyor.</p></div>`;
    const ranges = transcriptWordRanges(root, "yeniden baglanti");
    expect(ranges.matches.map((range) => range.toString())).toEqual(["Bağlantı"]);
    expect(ranges.current).toBe(ranges.matches[0]);
  });

  it("keeps a Markdown hard break from counting as part of a word", () => {
    const root = document.createElement("div");
    root.innerHTML = `<div data-transcript-search-item data-transcript-search-current="true">
      <p>nee<br>dle <b>nee</b>dle</p></div>`;
    const ranges = transcriptWordRanges(root, "needle");
    expect(ranges.matches).toHaveLength(1);
    expect(ranges.current?.startContainer.parentElement?.tagName).toBe("B");
  });

  it("scopes a grouped result to the selected virtualized block", () => {
    const root = document.createElement("div");
    root.innerHTML = `<div data-transcript-search-item data-transcript-search-current="true" data-transcript-search-block="two">
      <div data-transcript-virtual-block-id="one">needle</div>
      <div data-transcript-virtual-block-id="two">needle <b>needle</b></div></div>`;
    const ranges = transcriptWordRanges(root, "needle", undefined, 1);
    expect(ranges.matches).toHaveLength(3);
    expect(ranges.current?.startContainer.parentElement?.tagName).toBe("B");
  });
});
