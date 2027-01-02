import { expect, test, type Locator } from "@playwright/test";

function latestContentGap(turn: Locator) {
  return turn.evaluate((element) =>
    Math.abs(
      element.closest(".agent-transcript")!.getBoundingClientRect().bottom -
        element.lastElementChild!.getBoundingClientRect().bottom,
    ),
  );
}

test("keeps the latest visible until the reader scrolls up", async ({ page }) => {
  await page.goto("/tests/browser/chat/transcript.html");
  const scroller = page.locator(".agent-transcript");
  const distanceFromBottom = () =>
    scroller.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  const paused = page.locator(".agent-transcript[data-jump-pill]");

  await expect(scroller.locator(".transcript-turn")).toHaveCount(20, { timeout: 30_000 });
  await expect.poll(distanceFromBottom).toBeLessThanOrEqual(1);
  const moved = await scroller.evaluate((el) => {
    const previous = el.scrollTop;
    el.scrollTop -= 400;
    return previous - el.scrollTop;
  });
  expect(moved).toBeGreaterThan(300);
  await expect.poll(distanceFromBottom).toBeLessThanOrEqual(1);
  await expect(paused).toHaveCount(0);

  // A floating composer already reserves more space than the jump button.
  // Losing that space can remove the scrollbar and toggle the button every frame.
  const heightAtEnd = await scroller.evaluate((el) => {
    el.style.setProperty("--transcript-dock-clearance", "168px");
    return el.scrollHeight;
  });
  await scroller.hover();
  await page.mouse.wheel(0, -240);
  await expect(paused).toHaveCount(1);
  expect(await scroller.evaluate((el) => el.scrollHeight)).toBeGreaterThan(heightAtEnd);
  await expect.poll(distanceFromBottom).toBeGreaterThan(100);
});

test("widening the transcript while reading keeps the reader's place", async ({ page }) => {
  await page.goto("/tests/browser/chat/transcript.html");
  // Small enough that a paragraph wraps in the narrow chat and fits one line in the wide one with
  // the fonts of every system; the wide Linux fallback font wrapped it in both.
  await page.addStyleTag({ content: "* { --transcript-text-size: 12px !important; }" });
  // A narrow chat beside an editor; closing the editor doubles its width below.
  await page.evaluate(() => {
    document.getElementById("root")!.style.width = "420px";
  });
  const scroller = page.locator(".agent-transcript");
  const distanceFromBottom = () =>
    scroller.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  await expect(scroller.locator(".transcript-turn")).toHaveCount(20, { timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(distanceFromBottom).toBeLessThanOrEqual(1);
  await scroller.hover();
  for (let tick = 0; tick < 15; tick++) await page.mouse.wheel(0, -200);
  await expect(page.locator(".agent-transcript[data-jump-pill]")).toHaveCount(1);
  await expect.poll(distanceFromBottom).toBeGreaterThan(2000);
  await page.waitForTimeout(300);
  // Mark the paragraph the reader is looking at, at the top of the view.
  const marked = await scroller.evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const paragraph = [...el.querySelectorAll<HTMLElement>("p")].find(
      (node) => node.getBoundingClientRect().bottom > top + 1,
    );
    paragraph?.setAttribute("data-reader-place", "");
    return !!paragraph;
  });
  expect(marked).toBe(true);
  const before = await scroller.evaluate((el) => ({
    height: el.scrollHeight,
    distance: el.scrollHeight - el.clientHeight - el.scrollTop,
  }));
  await page.evaluate(() => {
    document.getElementById("root")!.style.width = "850px";
  });
  await page.waitForTimeout(800);
  // The content got shorter by more than the distance read, so the browser clamped the offset.
  expect(before.height - (await scroller.evaluate((el) => el.scrollHeight))).toBeGreaterThan(
    before.distance,
  );
  const inView = await scroller.evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const rect = el.querySelector("[data-reader-place]")!.getBoundingClientRect();
    return rect.bottom > top && rect.top < top + el.clientHeight;
  });
  expect(inView).toBe(true);
});

test("finishing an anchored reply brings the latest turn back to the composer edge", async ({
  page,
}) => {
  await page.goto("/tests/browser/chat/transcript.html?streaming&anchor&waiting");
  const scroller = page.locator(".agent-transcript");
  const latest = scroller.locator("[data-transcript-turn='stream-user']");
  const bottomGap = () => latestContentGap(latest);

  await expect(latest).toHaveClass(/transcript-turn-anchor/);
  await expect.poll(bottomGap).toBeGreaterThan(100);
  await page.evaluate(() => {
    const fixture = window as unknown as {
      finishFixtureStream: () => void;
      appendFixtureStream: (text: string) => void;
    };
    fixture.finishFixtureStream();
    fixture.appendFixtureStream("This short answer has finished.");
  });
  await expect.poll(bottomGap).toBeLessThan(48);

  const jump = page.getByRole("button", { name: "Jump to latest", exact: true });
  await expect(jump).toBeHidden();
  await scroller.hover();
  await page.mouse.wheel(0, -240);
  await expect(jump).toBeVisible();
  await jump.click();
  await expect(jump).toBeHidden();
  await expect.poll(bottomGap).toBeLessThan(48);
});

test("folding the notes of a finished turn keeps the line a reader is on", async ({ page }) => {
  await page.goto("/tests/browser/chat/transcript.html?streaming&notes");
  await page.waitForFunction(() => "appendFixtureStream" in window);
  await page.evaluate(() => {
    const paragraphs = Array.from({ length: 40 }, (_, index) => `Answer paragraph ${index}.`);
    (window as unknown as { appendFixtureStream: (text: string) => void }).appendFixtureStream(
      `\n\n${paragraphs.join("\n\n")}`,
    );
  });
  const scroller = page.locator(".agent-transcript");
  // Older turns load after the first paint and move the scroller themselves.
  await expect(scroller.locator(".transcript-turn")).toHaveCount(20, { timeout: 30_000 });
  await expect(scroller.getByText("Checking part 1 of the work.")).toBeVisible();
  await expect(scroller.getByText("Answer paragraph 39.")).toBeVisible();
  await scroller.hover();
  await page.mouse.wheel(0, -300);
  const top = () =>
    scroller
      .getByText("Answer paragraph 25.", { exact: true })
      .evaluate((node) => node.getBoundingClientRect().top);
  await expect
    .poll(async () => {
      const first = await top();
      await page.waitForTimeout(200);
      return first === (await top());
    })
    .toBe(true);
  const before = await top();
  await page.evaluate(() =>
    (window as unknown as { finishFixtureStream: () => void }).finishFixtureStream(),
  );
  await expect(scroller.getByText("Checking part 1 of the work.")).toHaveCount(0);

  await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThanOrEqual(2);
});

test("thinking releases the prompt reserve and follows the real latest row", async ({
  page,
  browserName,
}) => {
  await page.goto("/tests/browser/chat/transcript.html?streaming&anchor&waiting");
  const scroller = page.locator(".agent-transcript");
  const latest = scroller.locator("[data-transcript-turn='stream-user']");
  const endGap = () => latestContentGap(latest);
  await expect(latest).toHaveClass(/transcript-turn-anchor/);
  await page.evaluate(() =>
    (window as unknown as { startFixtureThinking: () => void }).startFixtureThinking(),
  );
  await expect(latest).not.toHaveClass(/transcript-turn-anchor/);
  await expect(latest.getByText("Thinking…", { exact: true })).toBeInViewport();
  await expect.poll(endGap).toBeLessThan(48);
  if (browserName === "chromium") {
    for (const theme of ["dark", "light"] as const) {
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      for (const width of [1280, 800]) {
        await page.setViewportSize({ width, height: 800 });
        await expect.poll(endGap).toBeLessThan(48);
        await scroller.screenshot({
          path: `temp/verification/transcript-live-tail/thinking-${theme}-${width}.png`,
          animations: "disabled",
        });
      }
    }
  }
});

test("Jump to latest releases the prompt reserve even while waiting", async ({ page }) => {
  await page.goto("/tests/browser/chat/transcript.html?streaming&anchor&waiting");
  const scroller = page.locator(".agent-transcript");
  const latest = scroller.locator("[data-transcript-turn='stream-user']");
  await expect(latest).toHaveClass(/transcript-turn-anchor/);
  await scroller.hover();
  await page.mouse.wheel(0, -300);
  const jump = page.getByRole("button", { name: "Jump to latest", exact: true });
  await expect(jump).toBeVisible();
  await jump.click();
  await expect(latest).not.toHaveClass(/transcript-turn-anchor/);
  await expect(jump).toBeHidden();
  await expect.poll(() => latestContentGap(latest)).toBeLessThan(48);
});

type SteerFixture = {
  steerFixtureStream: (id: string) => void;
  replyToFixtureSteer: (id: string, text: string) => void;
};

test("a steer keeps the running turn in place and adds no empty space", async ({ page }) => {
  await page.goto("/tests/browser/chat/transcript.html?streaming&anchor&waiting");
  const scroller = page.locator(".agent-transcript");
  const owner = scroller.locator("[data-transcript-turn='stream-user']");
  const reply = owner.locator("[data-transcript-reply]");
  await expect(owner).toHaveClass(/transcript-turn-anchor/);
  // Positions on screen: the window of turns drops its oldest one when a turn is added, which
  // changes the raw offset and height together without moving anything in view.
  const geometry = () =>
    scroller.evaluate((el) => ({
      distance: el.scrollHeight - el.clientHeight - el.scrollTop,
      prompt: el.querySelector("[data-transcript-turn='stream-user']")!.getBoundingClientRect().top,
    }));
  // The first prompt's own entrance and the page of earlier turns settle first.
  await expect(scroller.locator(".transcript-turn")).toHaveCount(20, { timeout: 30_000 });
  await expect
    .poll(async () => {
      const first = await geometry();
      await page.waitForTimeout(300);
      return JSON.stringify(first) === JSON.stringify(await geometry());
    })
    .toBe(true);
  await owner.evaluate((node) => node.setAttribute("data-kept-turn", ""));
  await reply.evaluate((node) => node.setAttribute("data-kept-reply", ""));
  const before = await geometry();

  for (const id of ["steer-1", "steer-2"]) {
    await page.evaluate(
      (value) => (window as unknown as SteerFixture).steerFixtureStream(value),
      id,
    );
    const steer = scroller.locator(`[data-transcript-turn='${id}']`);
    await expect(steer).toBeInViewport();
    const after = await geometry();
    expect(after.distance).toBeLessThanOrEqual(1);
    expect(Math.abs(after.prompt - before.prompt)).toBeLessThanOrEqual(1);
    // It sits right under the work above it, and no entrance animation plays.
    const gap = await steer.evaluate(
      (node) =>
        node.getBoundingClientRect().top -
        node.previousElementSibling!.lastElementChild!.getBoundingClientRect().bottom,
    );
    expect(gap).toBeLessThan(24);
    await expect(steer).not.toHaveAttribute("data-prompt-rise");
  }
  await expect(scroller.locator("[data-kept-turn] [data-kept-reply]")).toHaveCount(1);

  // Still at the end: the reply to the steer is followed once it outgrows the view. Its text
  // appears over several frames, so the view is at the end before the reply has grown too.
  await page.evaluate(() =>
    (window as unknown as SteerFixture).replyToFixtureSteer(
      "steer-reply",
      "A long answer.\n\n".repeat(60),
    ),
  );
  await expect.poll(async () => (await geometry()).prompt).toBeLessThan(before.prompt - 200);
  await expect.poll(async () => (await geometry()).distance).toBeLessThanOrEqual(1);
  expect((await geometry()).prompt).toBeLessThan(before.prompt - 200);
});

test("a steer does not move a reader who scrolled up", async ({ page }) => {
  await page.goto("/tests/browser/chat/transcript.html?streaming&anchor");
  const scroller = page.locator(".agent-transcript");
  await expect(scroller.locator(".transcript-turn")).toHaveCount(20, { timeout: 30_000 });
  await scroller.hover();
  await page.mouse.wheel(0, -600);
  await expect(page.locator("[data-jump-pill]")).toHaveCount(1);
  const place = () =>
    scroller.evaluate((el) => {
      const turn = el.querySelector("[data-reader-place]");
      return { top: el.scrollTop, row: turn?.getBoundingClientRect().top };
    });
  await expect
    .poll(async () => {
      const first = (await place()).top;
      await page.waitForTimeout(300);
      return first === (await place()).top;
    })
    .toBe(true);
  await scroller.evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const turns = [...el.querySelectorAll<HTMLElement>("[data-transcript-turn]")];
    turns
      .find((turn) => turn.getBoundingClientRect().bottom > top)!
      .setAttribute("data-reader-place", "");
  });
  const before = await place();

  for (const id of ["steer-1", "steer-2"]) {
    await page.evaluate(
      (value) => (window as unknown as SteerFixture).steerFixtureStream(value),
      id,
    );
    await expect(scroller.locator(`[data-transcript-turn='${id}']`)).toHaveCount(1);
    const after = await place();
    expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(after.row! - before.row!)).toBeLessThanOrEqual(1);
  }
  // Both steers stay mounted although the reader's window of turns is held.
  await expect(scroller.locator("[data-transcript-turn='steer-1']")).toHaveCount(1);
  await expect(page.locator("[data-jump-pill]")).toHaveCount(1);
});

test("scrolling settled history keeps the scroll range fixed", async ({ page }) => {
  await page.goto("/tests/browser/chat/transcript.html");
  const scroller = page.locator(".agent-transcript");
  await expect(scroller.locator(".transcript-turn")).toHaveCount(20, { timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  await expect
    .poll(() => scroller.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
    .toBeLessThanOrEqual(1);

  // Leaving the bottom reveals the Jump to latest pill, which reserves 4rem under the last row
  // (a one-time step at the end of the range). Settle that before sampling.
  await scroller.hover();
  await page.mouse.wheel(0, -160);
  await expect(page.locator("[data-jump-pill]")).toHaveCount(1);
  // Sample actual browser layout every frame. Checking only the final height
  // could miss a correction that settles before the gesture ends.
  const initial = await scroller.evaluate((el) => {
    const samples = [{ height: el.scrollHeight, top: el.scrollTop }];
    let frame = 0;
    const sample = () => {
      samples.push({ height: el.scrollHeight, top: el.scrollTop });
      frame = requestAnimationFrame(sample);
    };
    frame = requestAnimationFrame(sample);
    Object.assign(window, {
      finishScrollSamples: () => {
        cancelAnimationFrame(frame);
        return samples;
      },
    });
    return samples[0];
  });
  expect(initial.top).toBeGreaterThan(3000);
  await scroller.hover();
  for (let tick = 0; tick < 40; tick++) {
    await page.mouse.wheel(0, -160);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  }
  const samples = await page.evaluate(() =>
    (
      window as unknown as {
        finishScrollSamples: () => { height: number; top: number }[];
      }
    ).finishScrollSamples(),
  );
  const heights = samples.map((sample) => sample.height);
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1);
  expect(initial.top - samples[samples.length - 1].top).toBeGreaterThan(3000);
  const upwardGestureReversals = samples
    .slice(1)
    .filter((sample, index) => sample.top > samples[index].top + 1);
  expect(upwardGestureReversals).toEqual([]);
});

test("revisiting a parked transcript returns to the latest turn", async ({ page }) => {
  await page.goto("/tests/browser/chat/transcript.html");
  const scroller = page.locator(".agent-transcript");
  const distanceFromBottom = () =>
    scroller.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  await expect(scroller.locator(".transcript-turn")).toHaveCount(20, { timeout: 30_000 });
  await expect.poll(distanceFromBottom).toBeLessThanOrEqual(1);

  await page.evaluate(() => (window as unknown as { parkTranscript: () => void }).parkTranscript());
  await expect(scroller).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { showTranscript: () => void }).showTranscript());

  await expect.poll(distanceFromBottom).toBeLessThanOrEqual(1);
  await page.waitForTimeout(300);
  expect(await distanceFromBottom()).toBeLessThanOrEqual(1);
});

test("revisiting a parked transcript keeps the reader's place in history", async ({ page }) => {
  await page.goto("/tests/browser/chat/transcript.html");
  const scroller = page.locator(".agent-transcript");
  const distanceFromBottom = () =>
    scroller.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  await expect(scroller.locator(".transcript-turn")).toHaveCount(20, { timeout: 30_000 });
  await expect.poll(distanceFromBottom).toBeLessThanOrEqual(1);
  await scroller.hover();
  for (let tick = 0; tick < 12; tick++) await page.mouse.wheel(0, -160);
  await expect.poll(distanceFromBottom).toBeGreaterThan(1000);
  await page.waitForTimeout(300);
  const reading = await distanceFromBottom();

  await page.evaluate(() => (window as unknown as { parkTranscript: () => void }).parkTranscript());
  await expect(scroller).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { showTranscript: () => void }).showTranscript());

  // Revealing replays the follow effects; none of them may treat it as a new prompt.
  await expect(scroller).toHaveCount(1);
  expect(Math.abs((await distanceFromBottom()) - reading)).toBeLessThanOrEqual(2);
  await page.waitForTimeout(500);
  expect(Math.abs((await distanceFromBottom()) - reading)).toBeLessThanOrEqual(2);
});

for (const [name, panes] of [
  ["moving a chat straight to another pane", ["second"]],
  ["closing a chat and opening it again", [null, "second"]],
] as const)
  test(`${name} keeps the reader's place in history`, async ({ page }) => {
    await page.goto("/tests/browser/chat/transcript.html?pooled");
    const scroller = page.locator(".agent-transcript");
    const distanceFromBottom = () =>
      scroller.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
    await expect(scroller.locator(".transcript-turn")).toHaveCount(20, { timeout: 30_000 });
    await scroller.hover();
    for (let tick = 0; tick < 12; tick++) await page.mouse.wheel(0, -160);
    await expect.poll(distanceFromBottom).toBeGreaterThan(1000);
    await page.waitForTimeout(300);
    const reading = await distanceFromBottom();
    for (const pane of panes) {
      await page.evaluate(
        (value) =>
          (
            window as unknown as { showTranscriptIn: (pane: string | null) => void }
          ).showTranscriptIn(value),
        pane,
      );
      await expect(scroller).toHaveCount(pane ? 1 : 0);
    }
    await expect(page.locator("[data-fixture-pane='second'] .agent-transcript")).toHaveCount(1);
    await page.waitForTimeout(300);
    expect(Math.abs((await distanceFromBottom()) - reading)).toBeLessThanOrEqual(2);
  });

test("moving a chat to another pane keeps following its end", async ({ page }) => {
  await page.goto("/tests/browser/chat/transcript.html?pooled");
  const scroller = page.locator(".agent-transcript");
  const distanceFromBottom = () =>
    scroller.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  await expect(scroller.locator(".transcript-turn")).toHaveCount(20, { timeout: 30_000 });
  await expect.poll(distanceFromBottom).toBeLessThanOrEqual(1);
  await page.evaluate(() =>
    (window as unknown as { showTranscriptIn: (pane: string) => void }).showTranscriptIn("second"),
  );
  await expect(page.locator("[data-fixture-pane='second'] .agent-transcript")).toHaveCount(1);
  await page.waitForTimeout(300);
  expect(await distanceFromBottom()).toBeLessThanOrEqual(1);
});

test("Find brings a match into view wherever it starts out of sight", async ({ page }) => {
  await page.goto("/tests/browser/chat/transcript.html?find");
  await expect(page.locator(".transcript-turn").last()).toBeVisible();
  const find = (block: string, query: string) =>
    page.evaluate(
      ([id, text]) =>
        (
          window as unknown as { findInTranscript: (id: string, query: string) => boolean }
        ).findInTranscript(id!, text!),
      [block, query],
    );
  /** The text the reader sees at the current match's position. */
  const shown = () =>
    page.evaluate(() => {
      const match = CSS.highlights.get("bycoda-transcript-search-current");
      const range = match && ([...match][0] as Range | undefined);
      if (!range) return null;
      const box = range.getBoundingClientRect();
      const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return at?.contains(range.startContainer) ? range.toString() : null;
    });
  // A hit in the prompt is already in view: the turn's work stays folded.
  expect(await find("find-tools-prompt", "checks")).toBe(true);
  await expect.poll(shown).toBe("checks");
  await expect(page.locator(".transcript-fold-line details[open]")).toHaveCount(0);
  for (const [block, query] of [
    ["find-code", "variable290"],
    ["find-table", "Row number 190"],
    ["find-long", "Passage 241"],
    ["find-tool-207", "check 207"],
    ["find-tool-120", "result-120-ok"],
  ] as const) {
    expect(await find(block, query)).toBe(true);
    await expect.poll(shown, { message: query }).toBe(query);
    // It stays there once the jump has settled and its lists are bounded again.
    await page.waitForTimeout(300);
    // Late syntax highlighting replaces the text; its match is marked again on the next frame.
    await expect.poll(shown, { message: query }).toBe(query);
  }
  const top = await page.evaluate(() => {
    const [range] = CSS.highlights.get("bycoda-transcript-search-current")!;
    const scroller = document.querySelector(".agent-transcript")!;
    return (range as Range).getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  });
  // The Find bar ends 46 px below the transcript's top edge.
  expect(top).toBeGreaterThan(46);
});
