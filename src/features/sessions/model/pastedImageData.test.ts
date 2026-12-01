import { expect, it } from "vitest";
import { takeOutImageData } from "./pastedImageData";

const DATA = "A".repeat(5_000);

it("takes long image data out and puts it back", () => {
  const text = `a ![x](data:image/png;base64,${DATA}) b data:image/png;base64,AAAA c`;
  const compact = takeOutImageData(text);
  expect(compact.text.length).toBeLessThan(200);
  expect(compact.dataChars).toBe(DATA.length);
  expect(compact.restore(compact.text)).toBe(text);
});

it("gives the same image the same short text", () => {
  const image = `data:image/png;base64,${DATA}`;
  const [first, second] = takeOutImageData(`${image} ${image}`).text.split(" ");
  expect(first).toBe(second);
});

it("leaves text without long image data alone", () => {
  for (const text of ["", "plain", "data:image/png;base64,AAAA", `data:text/plain;base64,${DATA}`])
    expect(takeOutImageData(text)).toMatchObject({ text, dataChars: 0 });
});
