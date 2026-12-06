import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { getLanguagePreference, setLanguagePreference } from "../../../i18n";
import { DonutChart } from "./donut-chart";

const data = [
  { key: "a", label: "Web", value: 6 },
  { key: "b", label: "Mail", value: 4 },
];

it("names the legend and hidden segments in the app language", async () => {
  const previous = getLanguagePreference();
  try {
    await setLanguagePreference("de");
    const html = renderToStaticMarkup(
      createElement(DonutChart, { data, label: "Besuche", defaultHiddenKeys: ["b"] }),
    );
    expect(html).toContain(
      'aria-label="Besuche, Segmente. Drücken Sie ein Segment, um es ein- oder auszublenden"',
    );
    expect(html).toContain('aria-label="Mail, ausgeblendet"');
    expect(html).not.toMatch(/segments|, hidden/);
  } finally {
    await setLanguagePreference(previous);
  }
});
