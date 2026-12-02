import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import codeStyles from "../../../shared/ui/Code.module.css";
import { AgentMarkdown } from "./AgentMarkdown";

describe("AgentMarkdown text direction", () => {
  it("detects direction independently for RTL and LTR blocks", () => {
    const markup = renderToStaticMarkup(
      createElement(AgentMarkdown, {
        text: [
          "# راهنمای تنظیمات",
          "",
          "این متن فارسی است.",
          "",
          "1. مرحله اول",
          "2. مرحله دوم",
          "",
          "English remains left to right.",
        ].join("\n"),
      }),
    );

    expect(markup).toMatch(/dir="rtl"[^>]*><h1/);
    expect(markup).toMatch(/dir="rtl"[^>]*><p/);
    expect(markup).toMatch(/dir="rtl"[^>]*><ol/);
    expect(markup).toMatch(/dir="ltr"[^>]*><p/);
  });

  it("isolates links and inline code inside RTL prose", () => {
    const markup = renderToStaticMarkup(
      createElement(AgentMarkdown, {
        text: "مسیر `templates/admin/settings.html` و [پیوند](https://example.com) را بررسی کنید.",
      }),
    );

    expect(markup).toMatch(/<div dir="rtl"[^>]*><p>/);
    expect(markup).toMatch(
      /<button\b(?=[^>]*dir="ltr")(?=[^>]*data-inline-code-value="templates\/admin\/settings\.html")[^>]*><code\b[^>]*>templates\/admin\/settings\.html<\/code><\/button>/,
    );
    expect(markup).toMatch(/<a\b[^>]*dir="auto"[^>]*>پیوند<\/a>/);
  });

  it("keeps fenced code blocks LTR when their content is Arabic", () => {
    const markup = renderToStaticMarkup(
      createElement(AgentMarkdown, {
        text: "```txt\nمرحبا بالعالم\n```",
      }),
    );

    expect(markup).toContain('class="markdown-code-shell markdown-code-resizable"');
    const shell = markup.match(/<div class="markdown-code-shell[^>]*>/)?.[0];
    expect(shell).toContain('data-collapsed="false"');
    expect(shell).toContain('dir="ltr"');
  });
});

describe("AgentMarkdown inline code", () => {
  it("lets a long inline code span grow instead of clipping to a fixed height", () => {
    const markup = renderToStaticMarkup(
      createElement(AgentMarkdown, {
        text: "1. `Before I refactor the transcript rendering, summarize how turns are grouped, in five bullets.`",
      }),
    );

    const button = markup.match(/<button\b[^>]*data-inline-code-value=[^>]*>/)?.[0];
    expect(button).toContain(`class="${codeStyles.action}"`);
    const codeCss = readFileSync(
      new URL("../../../shared/ui/Code.module.css", import.meta.url),
      "utf8",
    );
    const actionCss = codeCss.match(/\.action\s*\{([^}]+)\}/)?.[1];
    expect(actionCss).toMatch(/display:\s*inline\s*;/);
    expect(actionCss).toMatch(/max-inline-size:\s*100%\s*;/);
    expect(actionCss).toMatch(/overflow-wrap:\s*anywhere\s*;/);
    expect(actionCss).not.toMatch(/(?:^|[;\s])(?:max-)?(?:height|block-size)\s*:/);
  });
});

describe("AgentMarkdown code fence highlighting", () => {
  it("keeps a fence tagged text plain", () => {
    const markup = renderToStaticMarkup(
      createElement(AgentMarkdown, {
        text: "```text\nconst x = 1;\n```",
      }),
    );

    expect(markup).toContain('data-language="text"');
  });

  it("detects the language of an untagged fence", () => {
    const script = renderToStaticMarkup(
      createElement(AgentMarkdown, { text: "```\nconst x = 1;\n```" }),
    );
    expect(script).toContain('data-language="javascript"');

    const shell = renderToStaticMarkup(
      createElement(AgentMarkdown, { text: "```\nrm -rf build/*\n```" }),
    );
    expect(shell).toContain('data-language="bash"');

    const prose = renderToStaticMarkup(
      createElement(AgentMarkdown, { text: "```\nsrc/\n  index.ts\n```" }),
    );
    expect(prose).toContain('data-language="text"');
  });

  it("leaves an explicit real language alone", () => {
    const markup = renderToStaticMarkup(
      createElement(AgentMarkdown, {
        text: "```python\nx = 1\n```",
      }),
    );

    expect(markup).toContain('data-language="python"');
  });

  it("keeps a text fence labeled text", () => {
    const markup = renderToStaticMarkup(
      createElement(AgentMarkdown, {
        text: "```text\nconst x = 1;\n```",
      }),
    );

    expect(markup).toContain('data-language="text"');
    expect(markup).toMatch(/class="markdown-code-fallback-label"[^>]*>text<\/span>/);
  });

  it("leaves an untagged fence without a visible language label", () => {
    const markup = renderToStaticMarkup(
      createElement(AgentMarkdown, {
        text: "```\nconst x = 1;\n```",
      }),
    );

    expect(markup).toMatch(/class="markdown-code-fallback-label"[^>]*><\/span>/);
  });

  it("keeps the plaintext and txt fallbacks labeled with their own fence language", () => {
    const plaintextMarkup = renderToStaticMarkup(
      createElement(AgentMarkdown, {
        text: "```plaintext\nconst x = 1;\n```",
      }),
    );
    expect(plaintextMarkup).toContain('data-language="text"');
    expect(plaintextMarkup).toMatch(/class="markdown-code-fallback-label"[^>]*>plaintext<\/span>/);

    const txtMarkup = renderToStaticMarkup(
      createElement(AgentMarkdown, {
        text: "```txt\nconst x = 1;\n```",
      }),
    );
    expect(txtMarkup).toContain('data-language="text"');
    expect(txtMarkup).toMatch(/class="markdown-code-fallback-label"[^>]*>txt<\/span>/);
  });

  it("does not add a fallback label for a real language", () => {
    const markup = renderToStaticMarkup(
      createElement(AgentMarkdown, {
        text: "```python\nx = 1\n```",
      }),
    );

    expect(markup).not.toContain("markdown-code-fallback-label");
  });
});

describe("AgentMarkdown note images", () => {
  it("keeps app-owned note image references for the async image resolver", () => {
    const markup = renderToStaticMarkup(
      createElement(AgentMarkdown, {
        text: "![Diagram](/note-assets/note-1/123-diagram.png)",
      }),
    );

    expect(markup).toContain('data-note-image="/note-assets/note-1/123-diagram.png"');
    expect(markup).toContain('alt="Diagram"');
  });
});

describe("AgentMarkdown task lists and links", () => {
  it("shows task markers as read-only checkboxes", () => {
    const markup = renderToStaticMarkup(
      createElement(AgentMarkdown, { text: "- [x] done\n- [ ] open" }),
    );
    const boxes = markup.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
    expect(boxes).toHaveLength(2);
    expect(boxes[0]).toContain("checked");
    expect(boxes[1]).not.toContain("checked");
    for (const box of boxes) {
      expect(box).toContain('tabindex="-1"');
      expect(box).not.toContain("disabled");
    }
  });

  it("renders links as real anchors", () => {
    const markup = renderToStaticMarkup(
      createElement(AgentMarkdown, { text: "See [docs](https://example.com/docs)." }),
    );
    expect(markup).toMatch(/<a [^>]*href="https:\/\/example\.com\/docs"/);
  });
});
