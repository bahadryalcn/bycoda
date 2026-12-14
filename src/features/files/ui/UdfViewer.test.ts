// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createUdfArchiveFromXml, parseUdfBytes } from "../model/udfDocument";
import UdfViewer from "./UdfViewer";

function makeSampleUdf(withSignature = false): Uint8Array {
  const line0 = "T.C. GAZİANTEP 7. İŞ MAHKEMESİNE\n";
  const line1 = "Ek bilirkişi raporuna itirazlarımızdır.\n";
  const xml = `<?xml version="1.0" encoding="UTF-8" ?>
<template format_id="1.8">
  <content><![CDATA[${line0}${line1}]]></content>
  <properties><pageFormat mediaSizeName="1" leftMargin="42.5" rightMargin="42.5" topMargin="42.5" bottomMargin="42.5" paperOrientation="1" /></properties>
  <elements resolver="hvl-default">
    <paragraph Alignment="1"><content startOffset="0" length="${line0.length}" family="Times New Roman" size="12" bold="true" /></paragraph>
    <paragraph Alignment="3"><content startOffset="${line0.length}" length="${line1.length}" family="Times New Roman" size="12" /></paragraph>
  </elements>
  <styles><style name="hvl-default" family="Times New Roman" size="12" /></styles>
</template>`;
  return createUdfArchiveFromXml(
    xml,
    withSignature ? [{ name: "sign.sgn", data: new Uint8Array([1, 2, 3]) }] : [],
  );
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("renders UYAP .udf content with alignment, reports signature state to header, and saves edited bytes", async () => {
  const saved: Uint8Array[] = [];
  const onSaveBytes = vi.fn(async (next: Uint8Array) => {
    saved.push(next);
  });
  const saveState: { current?: { dirty: boolean; saving: boolean; save: () => void } | null } = {};
  let latestSignature: boolean | null = null;

  const bytes = makeSampleUdf(true);
  const renderDocument = (unlocked = false) =>
    act(async () =>
      root.render(
        createElement(UdfViewer, {
          bytes,
          unlocked,
          onSaveStateChange: (state) => {
            saveState.current = state;
          },
          onSignatureChange: (signed) => {
            latestSignature = signed;
          },
          onSaveBytes,
        }),
      ),
    );

  await renderDocument();
  await vi.waitFor(() => expect(host.textContent).toContain("GAZİANTEP 7. İŞ MAHKEMESİNE"));
  expect(host.querySelector('[contenteditable="true"]')).toBeNull();
  await renderDocument(true);
  expect(latestSignature).toBe(true);
  // Signature warning lives as a compact header icon with tooltip, never an inline banner inside the page.
  expect(host.querySelector('[role="alert"]')).toBeNull();

  const page = host.querySelector<HTMLElement>('[contenteditable="true"]')!;
  expect(page).not.toBeNull();
  expect(page.querySelector('p[data-align="center"]')?.textContent).toContain(
    "GAZİANTEP 7. İŞ MAHKEMESİNE",
  );
  expect(page.querySelector('p[data-align="justify"]')?.textContent).toContain(
    "Ek bilirkişi raporuna itirazlarımızdır.",
  );
  expect(saveState.current?.dirty).toBe(false);

  page.querySelector('p[data-align="justify"]')!.textContent = "Düzeltilmiş itiraz metni.";
  await act(async () => {
    page.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(saveState.current?.dirty).toBe(true);

  const paragraph = document.createElement("p");
  paragraph.textContent = "Yeni paragraf.";
  page.append(paragraph);
  const saveBeforeLock = saveState.current!.save;
  await renderDocument(false);
  expect(page.getAttribute("contenteditable")).toBe("false");
  await act(async () => {
    saveBeforeLock();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true }));
  });
  expect(onSaveBytes).not.toHaveBeenCalled();
  await renderDocument(true);
  expect(page.contains(paragraph)).toBe(true);
  expect(saveState.current?.dirty).toBe(true);

  await act(async () => {
    saveState.current?.save();
  });
  await vi.waitFor(() => expect(onSaveBytes).toHaveBeenCalledOnce());
  expect(saveState.current?.dirty).toBe(false);

  const reparsed = await parseUdfBytes(saved[0]);
  expect(reparsed.meta.hasSignature).toBe(false);
  expect(reparsed.html).toContain("Düzeltilmiş itiraz metni.");
  expect(reparsed.html).toContain('data-align="center"');
});

it("shows a readable error message for invalid UDF bytes", async () => {
  await act(async () =>
    root.render(createElement(UdfViewer, { bytes: new TextEncoder().encode("invalid") })),
  );
  await vi.waitFor(() =>
    expect(host.textContent).toContain("The document is not a readable UYAP UDF archive."),
  );
});
