import { describe, expect, it } from "vitest";
import { isSkillInvocationPosition, skillInvocationTokens } from "./skillTokens";

function referenceSkillInvocationTokens(
  text: string,
): { name: string; start: number; end: number }[] {
  const tokens: { name: string; start: number; end: number }[] = [];
  for (const match of text.matchAll(/(^|\s)[/$]([A-Za-z0-9][A-Za-z0-9_.:-]*)(?=\s|$)/g)) {
    const start = match.index + match[1].length;
    if (isSkillInvocationPosition(text, start))
      tokens.push({ name: match[2], start, end: start + match[2].length + 1 });
  }
  return tokens;
}

describe("skillInvocationTokens", () => {
  it("matches isSkillInvocationPosition across fences, inline code, escapes, blockquotes and CRLF", () => {
    const cases = [
      "",
      "no tokens here at all",
      "/a $b /c.d:e-f_g",
      "Run /one and ` /two ` then /three",
      "Escaped \\` /visible ` /hidden ` /also-visible",
      "Multi `` /in-code ` still-code `` /after",
      "Unclosed ` /hidden\n/still-hidden\n` /visible-again",
      "   ```ts /in-fence-header\n/in-fence\n   ``` not-closing\n/still-in-fence\n   ```   \n/after-fence",
      "~~~~\n```\n$inside\n```\n~~~~\n$outside",
      "> /quoted-one\n   > $quoted-two\n    > /four-spaces-not-quote",
      "> unclosed ` quote\n/affected-by-quote-backtick\n` /back-to-normal",
      "\\ /after-escaped-space",
      "line1 /alpha\r\n```text\r\n/beta\r\n```\r\n/gamma\r\n",
      "   /start\t$tab\n/newline",
    ];
    for (const sample of cases) {
      expect(skillInvocationTokens(sample), sample).toEqual(referenceSkillInvocationTokens(sample));
    }
  });

  it("matches isSkillInvocationPosition on deterministic fuzz inputs", () => {
    const fragments = [
      "/cmd ",
      "$skill ",
      "word ",
      "`",
      "``",
      "\\`",
      "\\ ",
      "\n",
      "\r\n",
      "> ",
      "   > ",
      "```\n",
      "```ts\n",
      "~~~\n",
      "~~~~\n",
    ];
    let state = 0x12345678;
    const nextInt = (max: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state % max;
    };
    for (let trial = 0; trial < 40; trial++) {
      let text = "";
      for (let i = 0; i < 60; i++) text += fragments[nextInt(fragments.length)];
      expect(skillInvocationTokens(text)).toEqual(referenceSkillInvocationTokens(text));
    }
  });

  it("runs in linear time on large dense token inputs", () => {
    const unit = "/review $plan ` /code ` /ship\n";
    const small = unit.repeat(400); // ~12 KiB
    const large = unit.repeat(4000); // ~120 KiB (10x)

    // Warm up JIT before measuring.
    const smallResult = skillInvocationTokens(small);
    expect(smallResult).toHaveLength(1200);

    const start = performance.now();
    const largeResult = skillInvocationTokens(large);
    const elapsedMs = performance.now() - start;

    expect(largeResult).toHaveLength(12000);
    // Old O(n^2) implementation took ~90-140ms for 100 KiB; O(n) completes in a few milliseconds.
    expect(elapsedMs).toBeLessThan(50);
  });
});
