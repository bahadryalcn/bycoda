// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { setAttributeIfChanged, setDataIfChanged, setStyleIfChanged } from "./writeIfChanged";

it("writes only when the value differs from what the element already has", async () => {
  const element = document.createElement("div");
  const written: string[] = [];
  const observer = new MutationObserver((records) =>
    written.push(...records.map((record) => record.attributeName!)),
  );
  observer.observe(element, { attributes: true });
  const write = vi.spyOn(element, "setAttribute");
  for (let pass = 0; pass < 2; pass++) {
    setAttributeIfChanged(element, "x2", "50.00");
    setStyleIfChanged(element, "opacity", "0.42");
    setDataIfChanged(element, "pose", "user");
  }
  await Promise.resolve();
  expect(write.mock.calls.filter(([name]) => name === "x2")).toHaveLength(1);
  expect(written.filter((name) => name === "style")).toHaveLength(1);
  expect(written.filter((name) => name === "data-pose")).toHaveLength(1);

  setAttributeIfChanged(element, "x2", "51.00");
  expect(element.getAttribute("x2")).toBe("51.00");
  expect(() => setAttributeIfChanged(null, "x2", "1")).not.toThrow();
  observer.disconnect();
});
