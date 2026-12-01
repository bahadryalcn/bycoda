import { expect, test, type Page, type TestInfo } from "@playwright/test";
const captureRoot =
  process.env.BYCODA_APPROVAL_VERIFICATION_DIR ?? "temp/verification/question-flow";

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 800, 390]) {
    test(`question file controls and navigation stay aligned at ${width}px in ${theme}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 950 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(
        `/tests/browser/chat/question-flow.html?theme=${theme}&variant=choices&multiple=1&attachments=1`,
      );
      const form = page.locator("[data-question-form]");
      const attach = form.getByRole("button", { name: "Attach files", exact: true });
      // A compact icon action: the name is not visible text.
      await expect(attach).toHaveText("");
      await form.getByRole("radio", { name: /Windows and macOS/ }).check();
      const next = form.getByRole("button", { name: "Next", exact: true });
      const sendBounds = await next.boundingBox();
      // A plain "Next" is as wide as its label and icon, not as wide as its pending text.
      expect(sendBounds!.width).toBeLessThan(110);
      const controls = await form.evaluate((node) => {
        const attach = node.querySelector('button[aria-label="Attach files"]')!;
        const next = node.querySelector('button[type="submit"]')!;
        const nextBox = next.getBoundingClientRect();
        const attachBox = attach.getBoundingClientRect();
        return {
          attachTop: attachBox.top,
          attachBottom: attachBox.bottom,
          nextTop: nextBox.top,
          nextBottom: nextBox.bottom,
          fileInFields: !!attach.closest("fieldset"),
          scrollers: [...node.querySelectorAll("*:not(textarea)")].filter(
            (element) => getComputedStyle(element).overflowY === "auto",
          ).length,
        };
      });
      // Attach and the actions share one footer row, and the card has no inner scroller.
      expect(controls.fileInFields).toBe(false);
      expect(controls.attachTop).toBeLessThan(controls.nextBottom);
      expect(controls.attachBottom).toBeGreaterThan(controls.nextTop);
      expect(controls.scrollers).toBe(0);
      await form.screenshot({ path: `${captureRoot}/question-layout-${theme}-${width}.png` });
      await next.click();
      await expect(form.getByRole("button", { name: "Back", exact: true })).toBeVisible();
      await attach.click();
      await expect(
        form.getByRole("button", { name: "Remove picked.txt", exact: true }),
      ).toBeVisible();
      await form.screenshot({ path: `${captureRoot}/question-files-${theme}-${width}.png` });
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(
        false,
      );
    });
  }
}

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 800]) {
    test(`fixed choices retain additional notes at ${width}px in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 950 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/chat/question-flow.html?theme=${theme}&variant=choices`);
      const form = page.locator("[data-question-form]");
      await form.getByRole("radio", { name: /Windows and macOS/ }).check();
      // The note field stays closed until the reader asks for it.
      await form.getByRole("button", { name: "Add a note", exact: true }).click();
      const note = form.getByRole("textbox", { name: "Additional note (optional)", exact: true });
      const text =
        "Keep existing drafts.\nTürkçe not: seçenek aynı kalsın; klavye desteği korunsun.";
      await note.fill(text);
      await page.getByRole("button", { name: "Hide question", exact: true }).click();
      await page.getByRole("button", { name: "Show question", exact: true }).click();
      await expect(note).toHaveValue(text);
      await expect(form.getByRole("radio", { name: /Windows and macOS/ })).toBeChecked();
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(
        false,
      );
      await form.screenshot({ path: `${captureRoot}/question-note-${theme}-${width}.png` });
      await form.locator('button[type="submit"]').click();
      await expect(note).toHaveAttribute("readonly", "");
      await page.getByRole("button", { name: "Confirm delivery", exact: true }).click();
      const card = page.locator("[data-question-answer]");
      await expect(card).toContainText("Windows and macOS");
      await expect(card).toContainText("Türkçe not: seçenek aynı kalsın; klavye desteği korunsun.");
      await card.locator(".user-message-row").hover();
      const actions = card.locator(".user-message-actions");
      await expect(actions).toHaveCSS("opacity", "1");
      await actions.getByRole("button", { name: "Copy message", exact: true }).focus();
      await expect(actions).toHaveCSS("opacity", "1");
      const bounds = await actions.evaluate((node) => ({
        bottom: node.getBoundingClientRect().bottom,
        rowBottom: node.closest(".user-message-row")!.getBoundingClientRect().bottom,
      }));
      expect(bounds.bottom).toBeLessThanOrEqual(bounds.rowBottom);
      await card.screenshot({ path: `${captureRoot}/question-answer-note-${theme}-${width}.png` });
    });
  }
}

for (const theme of ["light", "dark"] as const) {
  for (const width of [390, 1100]) {
    test(`question lifecycle preserves answers at ${width}px in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 950 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/chat/question-flow.html?theme=${theme}`);
      const form = page.locator("[data-question-form]");
      await expect(form.getByRole("status")).toHaveCount(0);
      await expect(form.locator("form")).toHaveAttribute(
        "aria-description",
        "Waiting for your answer",
      );
      await page.screenshot({
        path: `${captureRoot}/${test.info().project.name}-legacy-free-answer-${theme}-${width}.png`,
        fullPage: true,
      });
      const answer = form.getByRole("textbox", { name: "Type your answer" });
      await answer.fill("Windows and macOS.\nKeep unfinished drafts and keyboard navigation.");
      await page.getByRole("button", { name: "Hide question", exact: true }).click();
      await page.getByRole("button", { name: "Show question", exact: true }).click();
      await expect(answer).toHaveValue(
        "Windows and macOS.\nKeep unfinished drafts and keyboard navigation.",
      );
      await page.getByRole("button", { name: "Switch session", exact: true }).click();
      await expect(answer).toHaveValue("");
      await page.getByRole("button", { name: "Switch session", exact: true }).click();
      await expect(answer).toHaveValue(
        "Windows and macOS.\nKeep unfinished drafts and keyboard navigation.",
      );
      await page.getByRole("button", { name: "Toggle continuing work", exact: true }).click();
      await expect(form.getByRole("status")).toHaveText(
        "Work may continue while this question is open",
      );
      // Behavior is part of the actual semantic request key. Switching it must
      // not lend an old answer to a different lineage, even with the same ID.
      await expect(answer).toHaveValue("");
      await expect(form.getByRole("button", { name: "Send answer", exact: true })).toBeDisabled();
      await page.getByRole("button", { name: "Toggle continuing work", exact: true }).click();
      await expect(form.getByRole("status")).toHaveCount(0);
      await expect(form.locator("form")).toHaveAttribute(
        "aria-description",
        "Waiting for your answer",
      );
      await expect(answer).toHaveValue(
        "Windows and macOS.\nKeep unfinished drafts and keyboard navigation.",
      );
      await page.getByRole("button", { name: "Toggle continuing work", exact: true }).click();
      await expect(form.getByRole("status")).toHaveText(
        "Work may continue while this question is open",
      );
      await expect(answer).toHaveValue("");
      await expect(page.getByLabel("Send count")).toHaveText("0");
      const continuingAnswer =
        "Windows and macOS.\nNew answer for continuing work; keep unfinished drafts and keyboard navigation.";
      await answer.fill(continuingAnswer);
      const send = form.getByRole("button", {
        name: "Send answer",
        exact: true,
      });
      await expect(send).toBeEnabled();
      await send.focus();
      await expect(send).toBeFocused();
      await send.press("Enter");
      await expect(page.getByLabel("Send count")).toHaveText("1");
      await expect(form.getByRole("status")).toHaveText("Sending answer…");
      const submit = form.locator('button[type="submit"]');
      await expect(submit).toHaveText("Sending answer…");
      await expect(submit).toHaveAttribute("aria-busy", "true");
      await expect(submit).toBeFocused();
      await expect(
        form.getByRole("button", { name: "Cancel question", exact: true }),
      ).not.toHaveAttribute("aria-busy", "true");
      await form.screenshot({
        path: `${captureRoot}/${test.info().project.name}-legacy-question-sending-${theme}-${width}.png`,
      });
      await expect(form.locator('button[type="submit"]')).toHaveAttribute("aria-disabled", "true");
      await form
        .locator("form")
        .evaluate((node) =>
          node.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
        );
      await expect(page.getByLabel("Send count")).toHaveText("1");
      await page.getByRole("button", { name: "Queue answer", exact: true }).click();
      await expect(form.getByRole("status")).toHaveText("Answer saved · waiting to continue");
      await expect(submit).toHaveText("Waiting");
      await expect(submit).toBeDisabled();
      await expect(form.locator('[aria-busy="true"]')).toHaveCount(0);
      await form.screenshot({
        path: `${captureRoot}/${test.info().project.name}-legacy-question-queued-${theme}-${width}.png`,
      });
      await page
        .getByRole("button", {
          name: "Simulate uncertain delivery",
          exact: true,
        })
        .click();
      await expect(form.getByRole("alert")).toContainText("could not be confirmed");
      await expect(form.locator('button[type="submit"]')).toBeDisabled();
      await expect(answer).toHaveValue(continuingAnswer);
      await expect(answer).toHaveAttribute("readonly", "");
      await expect(answer).toBeEnabled();
      await answer.focus();
      await expect(answer).toBeFocused();
      await page.screenshot({
        path: `${captureRoot}/${test.info().project.name}-legacy-unknown-${theme}-${width}.png`,
        fullPage: true,
      });
      await page.getByRole("button", { name: "Simulate not sent", exact: true }).click();
      await expect(form.getByRole("alert")).toContainText("Your answer is kept");
      await expect(answer).not.toHaveAttribute("readonly", "");
      const retry = form.getByRole("button", {
        name: "Send again",
        exact: true,
      });
      await expect(retry).toBeEnabled();
      await retry.click();
      await expect(page.getByLabel("Send count")).toHaveText("2");
      await expect(submit).toHaveAttribute("aria-busy", "true");
      await page.getByRole("button", { name: "Confirm delivery", exact: true }).click();
      const card = page.locator("[data-question-answer]");
      await expect(card).toContainText("Answered");
      await expect(card).toContainText("Windows and macOS");
      await expect(card.locator(".user-message-bubble")).toHaveCount(1);
      const answerRows = card.locator(".user-message-row");
      for (const row of await answerRows.all()) {
        await row.hover();
        const actions = row.locator(".user-message-actions");
        await expect(actions).toHaveCSS("opacity", "1");
        const bounds = await row.evaluate((node) => {
          const row = node.getBoundingClientRect();
          const actions = node.querySelector(".user-message-actions")!.getBoundingClientRect();
          const bubble = node.querySelector(".user-message-bubble")?.getBoundingClientRect();
          return {
            rowBottom: row.bottom,
            actionBottom: actions.bottom,
            actionTop: actions.top,
            bubbleBottom: bubble?.bottom ?? Number.NEGATIVE_INFINITY,
          };
        });
        // The actions sit under the bubble, never over it or below the row.
        expect(bounds.actionTop).toBeGreaterThanOrEqual(bounds.bubbleBottom - 1);
        expect(bounds.actionBottom).toBeLessThanOrEqual(bounds.rowBottom);
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      expect(overflow).toBe(false);
      await page.screenshot({
        path: `${captureRoot}/${test.info().project.name}-legacy-answered-${theme}-${width}.png`,
        fullPage: true,
      });
      await card.screenshot({
        path: `${captureRoot}/${test.info().project.name}-legacy-question-answer-${theme}-${width}.png`,
      });
    });
  }
}

async function decisionCapture(page: Page, testInfo: TestInfo, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await testInfo.attach(`${name}-theme`, {
    contentType: "application/json",
    body: JSON.stringify(
      await page.evaluate(() => {
        const field = document.querySelector("[data-decision-surface] textarea");
        const main = document.querySelector("main");
        const dialog = document.querySelector('[role="dialog"][aria-label="Notifications"]');
        const role = (node: Element | null) =>
          node
            ? {
                background: getComputedStyle(node).backgroundColor,
                color: getComputedStyle(node).color,
              }
            : null;
        return {
          light: document.documentElement.classList.contains("theme-light"),
          page: role(main),
          field: role(field),
          dialog: role(dialog),
        };
      }),
    ),
  });
  await page.screenshot({
    path: `${captureRoot}/${testInfo.project.name}-${name}.png`,
    fullPage: true,
    animations: "disabled",
  });
}

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 800]) {
    test(`actual question capacity preserves originals and refuses new input at ${width}px in ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 950 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/chat/question-flow.html?theme=${theme}&capacity`);
      const surface = page.getByRole("region", {
        name: "Actual question surface",
      });
      const answer = surface.getByRole("textbox", {
        name: "Type your answer",
        exact: true,
      });
      const sends = page.getByLabel("Decision send count", { exact: true });
      await expect(answer).toHaveValue("");
      await expect(surface.getByRole("alert")).toBeVisible();
      expect(
        await answer.evaluate((field: HTMLTextAreaElement) => field.readOnly || field.disabled),
      ).toBe(true);
      await answer.evaluate((field) => field.focus());
      await page.keyboard.type("must not be accepted");
      await expect(answer).toHaveValue("");
      await expect(sends).toHaveText("0");
      await page.getByRole("button", { name: "Capture actual drafts", exact: true }).click();
      const captured = page.getByLabel("Captured question data", {
        exact: true,
      });
      await expect(captured).not.toBeEmpty();
      const retained = JSON.parse((await captured.textContent())!) as {
        snapshot: {
          source?: string;
          prompt?: { requestId: number };
          draft?: { custom: Record<string, string> };
        };
      }[];
      expect(
        retained.filter((entry) => entry.snapshot.source === "retained-question-draft"),
      ).toHaveLength(64);
      expect(
        retained.find((entry) => entry.snapshot.prompt?.requestId === 1000)?.snapshot.draft?.custom
          .answer,
      ).toBe("  Original retained answer\r\n漢🦀\n");
      await decisionCapture(page, testInfo, `question-capacity-refused-${theme}-${width}`);

      await page
        .getByRole("button", {
          name: "Open first retained answer",
          exact: true,
        })
        .click();
      await expect(answer).toHaveValue("  Original retained answer\n漢🦀\n");
      await expect(answer).toBeEditable();
      await page.getByRole("button", { name: "Unmount question", exact: true }).click();
      await expect(surface.locator("textarea")).toHaveCount(0);
      await page.getByRole("button", { name: "Remount question", exact: true }).click();
      await expect(answer).toHaveValue("  Original retained answer\n漢🦀\n");
      await decisionCapture(page, testInfo, `question-original-restored-${theme}-${width}`);

      await page.getByRole("button", { name: "Open new question", exact: true }).click();
      await expect(surface.getByRole("alert")).toBeVisible();
      await page
        .getByRole("button", {
          name: "Release one retained draft",
          exact: true,
        })
        .click();
      await expect(answer).toBeEditable();
      await answer.fill("  New answer after explicit release\n漢🦀\n");
      await expect(sends).toHaveText("0");
      await decisionCapture(page, testInfo, `question-capacity-released-${theme}-${width}`);
      await answer.focus();
      await answer.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(2, 12));
      await page.evaluate(() => {
        const observed = window as typeof window & {
          decisionFixtureCopyEvents?: number;
        };
        observed.decisionFixtureCopyEvents = 0;
        document.addEventListener("copy", () => {
          observed.decisionFixtureCopyEvents = (observed.decisionFixtureCopyEvents ?? 0) + 1;
        });
      });
      await page
        .getByRole("button", {
          name: "Close actual Parent admission",
          exact: true,
        })
        .click();
      await expect(page.getByLabel("Parent gate state", { exact: true })).toHaveText("closed");
      await expect(answer).toHaveAttribute("readonly", "");
      await expect(answer).toBeEnabled();
      expect(
        await answer.evaluate((field: HTMLTextAreaElement) => [
          field.selectionStart,
          field.selectionEnd,
        ]),
      ).toEqual([2, 12]);
      await answer.focus();
      await expect(answer).toBeFocused();
      await page.keyboard.press("ControlOrMeta+C");
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as typeof window & { decisionFixtureCopyEvents?: number })
                .decisionFixtureCopyEvents,
          ),
        )
        .toBe(1);
      await answer.press("X");
      await expect(answer).toHaveValue("  New answer after explicit release\n漢🦀\n");
      await expect(surface.locator('button[type="submit"]')).toBeDisabled();
      await surface
        .locator("form")
        .evaluate((form) =>
          form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
        );
      await expect(sends).toHaveText("0");
      await decisionCapture(page, testInfo, `question-closed-copyable-${theme}-${width}`);
      await page
        .getByRole("button", {
          name: "Reopen actual Parent admission",
          exact: true,
        })
        .click();
      await expect(answer).toBeEditable();
      await expect(answer).toHaveValue("  New answer after explicit release\n漢🦀\n");
      await answer.fill("Original reopened answer");
      await expect(sends).toHaveText("0");
    });
  }
}

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 800]) {
    test(`actual approval intent survives pending unmount and uncertain callback at ${width}px in ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 950 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/chat/question-flow.html?theme=${theme}&approval`);
      const notices = page.getByRole("button", {
        name: "Notifications",
        exact: true,
      });
      // The notifications sheet only lists requests; Answer opens the approval in its own dialog,
      // which is the surface every decision control below belongs to.
      const list = page.getByRole("dialog", { name: "Notifications", exact: true });
      const sheet = page.getByRole("dialog", { name: "Needs approval", exact: true });
      const openApproval = async (effect: number) => {
        await notices.click();
        await list
          .locator(".approval-toast")
          .filter({ hasText: `Synthetic fixture effect ${effect}` })
          .getByRole("button", { name: "Answer", exact: true })
          .click();
        await expect(sheet).toContainText(`Synthetic fixture effect ${effect}`);
      };
      const calls = page.getByLabel("Approval callback count", { exact: true });
      const settlements = page.getByLabel("Approval callback settlements", {
        exact: true,
      });
      const gate = page.getByLabel("Approval gate state", { exact: true });
      const transcript = page.getByRole("region", {
        name: "Actual approval transcript",
        exact: true,
      });
      await expect(transcript.locator(".agent-transcript")).toHaveCount(1);
      await openApproval(72);
      const allow = sheet.getByRole("button", { name: "Allow", exact: true });
      await allow.focus();
      await allow.press("Enter");
      await expect(calls).toHaveText("1");
      await expect(settlements).toHaveText("0");
      await expect(allow).toHaveAttribute("aria-busy", "true");
      await expect(allow).toBeFocused();
      await decisionCapture(page, testInfo, `approval-original-pending-${theme}-${width}`);

      // Actual sheet dismissal unmounts the card; the central original work must remain.
      await sheet.getByRole("button", { name: "Close", exact: true }).click();
      await expect(sheet).toHaveCount(0);
      await expect(
        transcript.getByRole("button", { name: "Allow", exact: true }).last(),
      ).toHaveAttribute("aria-busy", "true");
      await expect(
        transcript.getByRole("button", { name: "Allow", exact: true }).last(),
      ).toBeDisabled();
      await decisionCapture(page, testInfo, `approval-pending-transcript-${theme}-${width}`);
      await page
        .getByRole("button", {
          name: "Close actual approval Parent admission",
          exact: true,
        })
        .click();
      await expect(page.getByLabel("Approval original source ready", { exact: true })).toHaveText(
        "ready",
      );
      await page
        .getByRole("button", {
          name: "Attempt another approval through central hook",
          exact: true,
        })
        .click();
      await expect(page.getByLabel("Approval fixture feedback", { exact: true })).toHaveText(
        "Fresh callback returned false",
      );
      await expect(calls).toHaveText("1");
      await expect(settlements).toHaveText("0");
      await expect(gate).toHaveText("closing");
      await openApproval(72);
      await expect(allow).toHaveAttribute("aria-busy", "true");
      await expect(allow).toBeDisabled();
      await expect(sheet.getByRole("button", { name: "Deny", exact: true })).toBeDisabled();
      await decisionCapture(page, testInfo, `approval-pending-remounted-closed-${theme}-${width}`);

      await sheet.getByRole("button", { name: "Close", exact: true }).click();
      await page.getByRole("button", { name: "Reject original callback", exact: true }).click();
      await expect(settlements).toHaveText("1");
      await expect(gate).toHaveText("closed");
      await expect(calls).toHaveText("1");
      const captured = page.getByLabel("Captured approval data", {
        exact: true,
      });
      await expect(captured).toContainText('"providerAck":"unproved"');
      await expect(captured).toContainText('"requestId":72');
      await expect(captured).toContainText('"allow"');
      const actualInputs = JSON.parse((await captured.textContent())!) as {
        sessionId?: string;
        snapshot: {
          surface?: string;
          records?: {
            decision: string;
            phase: string;
            callback: string;
            providerAck: string;
            repeatBlocked: boolean;
            original: {
              session: { id: string };
              request: { approval?: { requestId: number } };
            };
          }[];
        };
      }[];
      const profile = actualInputs.find(
        (entry) => entry.snapshot.surface === "approval-decisions",
      )!;
      expect(Object.hasOwn(profile, "sessionId")).toBe(false);
      const original = profile.snapshot.records!.find(
        (record) => record.original.request.approval?.requestId === 72,
      )!;
      expect(original).toMatchObject({
        decision: "allow",
        phase: "uncertain",
        callback: "rejected",
        providerAck: "unproved",
        repeatBlocked: true,
      });
      expect(original.original.session.id).toBe("fixture-decision-approval-session");
      await openApproval(72);
      // The sheet also holds an empty sr-only live region; target the visible notice.
      await expect(sheet.getByRole("status").filter({ hasText: /\S/ })).toBeVisible();
      await expect(sheet.getByRole("alert")).toHaveCount(0);
      await expect(allow).toBeDisabled();
      await decisionCapture(
        page,
        testInfo,
        `approval-uncertain-original-retained-${theme}-${width}`,
      );

      await sheet.getByRole("button", { name: "Close", exact: true }).click();
      await decisionCapture(page, testInfo, `approval-uncertain-transcript-${theme}-${width}`);
      await page
        .getByRole("button", {
          name: "Reopen actual approval Parent admission",
          exact: true,
        })
        .click();
      await openApproval(72);
      await expect(allow).toBeDisabled();
      await expect(calls).toHaveText("1");
      await sheet.getByRole("button", { name: "Close", exact: true }).click();
      // A new provider occurrence is distinct from retrying an uncertain original decision.
      await page
        .getByRole("button", {
          name: "Simulate original provider resolution",
          exact: true,
        })
        .click();
      await page
        .getByRole("button", {
          name: "Simulate a new provider request",
          exact: true,
        })
        .click();
      await page
        .getByRole("button", {
          name: "Arm source replacement before next dispatch",
          exact: true,
        })
        .click();
      await openApproval(73);
      await expect(sheet).toContainText("Synthetic fixture effect 73");
      await expect(allow).toBeEnabled();
      await allow.click();
      await expect(sheet.getByRole("alert")).toBeVisible();
      await expect(calls).toHaveText("1");
      await expect(settlements).toHaveText("1");
      await decisionCapture(page, testInfo, `approval-stale-source-refused-${theme}-${width}`);
      await sheet.getByRole("button", { name: "Close", exact: true }).click();
      await page
        .getByRole("button", {
          name: "Refresh current request source",
          exact: true,
        })
        .click();
      // The actual retained portal must receive the source/dispatch context
      // through AgentTranscript itself, as in the production pooled pane.
      const pooledAllow = transcript.getByRole("button", { name: "Allow", exact: true }).last();
      await expect(pooledAllow).toBeEnabled();
      await pooledAllow.click();
      await expect(calls).toHaveText("2");
      await expect(pooledAllow).toHaveAttribute("aria-busy", "true");
      await expect(pooledAllow).toBeDisabled();
      await page.getByRole("button", { name: "Complete new callback", exact: true }).click();
      await expect(settlements).toHaveText("2");
      await openApproval(73);
      await expect(sheet.getByRole("status").filter({ hasText: /\S/ })).toBeVisible();
      await expect(sheet.getByRole("alert")).toHaveCount(0);
      await expect(allow).toBeDisabled();
      await expect(page.getByLabel("Approval callback identities", { exact: true })).toHaveText(
        '[{"requestId":72,"decision":"allow"},{"requestId":73,"decision":"allow"}]',
      );
      await sheet.getByRole("button", { name: "Close", exact: true }).click();
      await page
        .getByRole("button", {
          name: "Capture actual approval data",
          exact: true,
        })
        .click();
      await expect(captured).toContainText('"requestId":73');
      const latestInputs = JSON.parse((await captured.textContent())!) as typeof actualInputs;
      const latest = latestInputs
        .find((entry) => entry.snapshot.surface === "approval-decisions")!
        .snapshot.records!.find(
          (record) =>
            record.original.request.approval?.requestId === 73 && record.callback === "fulfilled",
        )!;
      expect(latest).toMatchObject({
        decision: "allow",
        phase: "unconfirmed",
        callback: "fulfilled",
        providerAck: "unproved",
        repeatBlocked: true,
      });
      await openApproval(73);
      await decisionCapture(
        page,
        testInfo,
        `approval-new-handoff-remains-unproved-${theme}-${width}`,
      );
    });
  }
}

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 800]) {
    for (const variant of ["approvalOldHost", "approvalLegacy"]) {
      test(`approval identity refusal ${variant} at ${width}px in ${theme}`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: 950 });
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto(
          `/tests/browser/chat/question-flow.html?theme=${theme}&approval&${variant}`,
        );
        await page.getByRole("button", { name: "Notifications", exact: true }).click();
        // The sheet decides nothing in place: Answer opens the approval in its own dialog.
        await page
          .getByRole("dialog", { name: "Notifications", exact: true })
          .getByRole("button", { name: "Answer", exact: true })
          .first()
          .click();
        const sheet = page.getByRole("dialog", { name: "Needs approval", exact: true });
        await sheet.getByRole("button", { name: "Allow", exact: true }).click();
        const message =
          variant === "approvalOldHost"
            ? "Update the Host before responding"
            : "Refresh the conversation or update its execution client";
        await expect(sheet).toContainText(message);
        await expect(page.getByLabel("Approval callback count", { exact: true })).toHaveText("0");
        await decisionCapture(page, testInfo, `approval-refusal-${variant}-${theme}-${width}`);
        await page.keyboard.press("Escape");
        await expect(sheet).not.toBeVisible();
        const transcript = page.getByRole("region", {
          name: "Actual approval transcript",
          exact: true,
        });
        await transcript.getByRole("button", { name: "Allow", exact: true }).first().click();
        await expect(transcript).toContainText(message);
        await expect(page.getByLabel("Approval callback count", { exact: true })).toHaveText("0");
        await decisionCapture(
          page,
          testInfo,
          `approval-refusal-${variant}-inline-${theme}-${width}`,
        );
      });
    }
  }
}

for (const [dismiss, language, theme, width] of [
  ["cancel", "tr", "dark", 390],
  ["decline", "en", "light", 1100],
] as const) {
  test(`${dismiss} shows progress on its own button`, async ({ page }) => {
    await page.setViewportSize({ width, height: 950 });
    await page.goto(
      `/tests/browser/chat/question-flow.html?theme=${theme}&lang=${language}&dismiss=${dismiss}`,
    );
    const form = page.locator("[data-question-form]");
    const action = form.getByRole("button", {
      name: language === "tr" ? "Soruyu iptal et" : "Decline",
      exact: true,
    });
    await action.focus();
    await action.press("Enter");
    const pending = form.locator('button[aria-busy="true"]');
    await expect(pending).toHaveCount(1);
    await expect(pending).toHaveText(language === "tr" ? "İptal ediliyor…" : "Sending…");
    await expect(pending).toBeFocused();
    await expect(form.locator('button[type="submit"]')).toBeDisabled();
    await expect(page.getByLabel("Send count")).toHaveText("1");
    await pending.press("Enter");
    await expect(page.getByLabel("Send count")).toHaveText("1");
    await form.screenshot({
      path: `${captureRoot}/${test.info().project.name}-legacy-question-${dismiss}-pending-${theme}-${width}.png`,
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(
      false,
    );
  });
}

for (const theme of ["light", "dark"] as const) {
  for (const width of [390, 1100]) {
    test(`question choices remain explicit and keyboard accessible at ${width}px in ${theme}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 950 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/chat/question-flow.html?theme=${theme}&variant=choices`);
      const form = page.locator("[data-question-form]");
      await expect(form.getByRole("status")).toHaveCount(0);
      await expect(form.locator("form")).toHaveAttribute(
        "aria-description",
        "Waiting for your answer",
      );
      const first = form.getByRole("radio", {
        name: "Windows and macOS",
        exact: true,
      });
      await first.focus();
      await first.press("Space");
      await expect(first).toBeChecked();
      await expect(page.getByLabel("Send count")).toHaveText("0");
      await first.press("ArrowDown");
      await expect(
        form.getByRole("radio", { name: "Desktop and mobile", exact: true }),
      ).toBeChecked();
      await form.screenshot({
        path: `${captureRoot}/${test.info().project.name}-legacy-question-active-${theme}-${width}.png`,
      });
      await form.getByText("Other", { exact: true }).click();
      const custom = form.getByRole("textbox", { name: "Type your answer" });
      await expect(custom).toBeFocused();
      await custom.fill("Linux first.\nKeep keyboard navigation and drafts.");
      await expect(page.getByLabel("Send count")).toHaveText("0");
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(
        false,
      );
      await form.getByRole("button", { name: "Send answer", exact: true }).click();
      await expect(page.getByLabel("Send count")).toHaveText("1");
    });
  }
}

test("a long typed answer sends, and one over the limit is flagged while its text stays", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 950 });
  await page.goto("/tests/browser/chat/question-flow.html?theme=light");
  const form = page.locator("[data-question-form]");
  const answer = form.getByRole("textbox", { name: "Type your answer" });
  const send = form.getByRole("button", { name: "Send answer", exact: true });
  await answer.fill("line of a pasted log\n".repeat(3_000));
  await expect(send).toBeEnabled();
  const over = "x".repeat(100_000);
  await answer.fill(over);
  await expect(form.getByRole("alert")).toContainText("Your answer is too long");
  await expect(send).toBeDisabled();
  await expect(answer).toHaveValue(over);
  await page.screenshot({
    path: `${captureRoot}/${test.info().project.name}-question-answer-too-long-light-800.png`,
    fullPage: true,
  });
});

test("question note actual field geometry", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 950 });
  await page.goto("/tests/browser/chat/question-flow.html?theme=light&variant=choices");
  const form = page.locator("[data-question-form]");
  await form.getByRole("radio", { name: /Windows and macOS/ }).check();
  await form.getByRole("button", { name: "Add a note", exact: true }).click();
  const note = form.getByRole("textbox", { name: "Additional note (optional)", exact: true });
  await note.fill("Draft text retained");
  const geometry = await note.evaluate((node) => {
    const css = getComputedStyle(node);
    const parent = node.parentElement!;
    const field = node.closest('[class*="answer"]');
    return {
      minHeight: css.minHeight,
      maxHeight: css.maxHeight,
      lineHeight: css.lineHeight,
      padding: css.padding,
      height: node.getBoundingClientRect().height,
      directChild: field === parent,
    };
  });
  console.log("QUESTION_GEOMETRY", JSON.stringify(geometry));
  expect(geometry.minHeight).toBe("112px");
  expect(geometry.maxHeight).toBe("none");
  expect(geometry.height).toBe(112);
  await expect(note).toHaveValue("Draft text retained");
});

for (const theme of ["light", "dark"])
  for (const width of [800, 1280])
    test(`question footer surface ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/tests/browser/chat/question-flow.html?theme=${theme}&variant=choices`);
      const form = page.locator("[data-question-form]");
      await expect(form).toBeVisible();
      await form.getByRole("radio", { name: /Windows and macOS/ }).check();
      await form.getByRole("button", { name: "Add a note", exact: true }).click();
      await form
        .getByRole("textbox", { name: "Additional note (optional)" })
        .fill("Keep this draft");
      await form.screenshot({
        animations: "disabled",
        path: `temp/verification/feature-controls/question-footer-${theme}-${width}.png`,
      });
    });

// The question is the last item of the chat, in the chat's own scroller and column.
const chatUrl = (flags: string, theme: "light" | "dark" = "dark") =>
  `/tests/browser/chat/question-flow.html?theme=${theme}&${flags}`;
/** Where the card's top edge sits inside the chat's window. */
const cardTop = (page: Page) =>
  page.evaluate(() => {
    const scroller = document.querySelector(".agent-transcript")!;
    const card = document.querySelector("[data-transcript-question]")!;
    return card.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  });

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 800, 320]) {
    test(`question sits in the chat's own scroller at ${width}px in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(chatUrl("variant=choices&history=6", theme));
      const chat = page.getByRole("region", { name: "Chat", exact: true });
      const form = chat.locator(".agent-transcript [data-question-form]");
      await expect(form).toBeVisible();
      await expect(form.getByRole("status")).toHaveCount(0);
      // One scroller: the chat's. The card and the page add none, and nothing overflows sideways.
      const scrollers = await page.evaluate(
        () =>
          [...document.querySelectorAll("*:not(textarea)")].filter((element) => {
            const overflow = getComputedStyle(element).overflowY;
            return (overflow === "auto" || overflow === "scroll") && element.clientHeight > 0;
          }).length,
      );
      expect(scrollers).toBe(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(
        false,
      );
      // The newest item is in view without scrolling: the card was followed into the window.
      await expect(form).toBeInViewport({ ratio: 0.9 });
      await page.screenshot({
        animations: "disabled",
        path: `${captureRoot}/question-in-chat-${theme}-${width}.png`,
      });
    });
  }
}

test("a question taller than the chat window shows its start, and keeps it while typing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 700 });
  await page.goto(chatUrl("tall&history=6&window=320"));
  const chat = page.getByRole("region", { name: "Chat", exact: true });
  const form = chat.locator("[data-question-form]");
  // The question's first line is visible, not the end of its options.
  await expect(
    form.getByText(/Which platforms should this release support/).first(),
  ).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBe(
    true,
  );
  await page.screenshot({
    animations: "disabled",
    path: `${captureRoot}/question-tall-window.png`,
  });

  // Typing in the card, which grows it, never moves the card under the reader's eyes.
  await form.getByRole("radio", { name: "Other", exact: true }).check();
  const answer = form.getByRole("textbox", { name: "Type your answer", exact: true });
  const before = await cardTop(page);
  await answer.fill("one\ntwo\nthree\nfour\nfive\nsix\nseven\neight");
  expect(Math.abs((await cardTop(page)) - before)).toBeLessThanOrEqual(1);
  await expect(answer).toBeFocused();
});

test("a reader who scrolled up keeps their place and gets a way back to the question", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(chatUrl("scrolledup&history=30&variant=choices&window=420"));
  const chat = page.getByRole("region", { name: "Chat", exact: true });
  const scroller = chat.locator(".agent-transcript");
  const form = chat.locator("[data-question-form]");
  const pill = chat.locator("[data-jump-to-bottom]");
  await expect(pill).toHaveText("Go to question");
  // How far the turn the reader stopped at has moved in the window. The offset itself grows with
  // the earlier turns that mount above it.
  const moved = () =>
    scroller.evaluate((node) => {
      const turn = node.querySelector(`[data-transcript-turn="${node.dataset.readerTurn}"]`);
      return turn
        ? Math.abs(
            turn.getBoundingClientRect().top -
              node.getBoundingClientRect().top -
              Number(node.dataset.readerOffset),
          )
        : Infinity;
    });
  await expect(chat.getByText("Earlier request 20", { exact: true })).toBeAttached();
  expect(await moved()).toBeLessThanOrEqual(1);
  await expect(form).not.toBeInViewport();
  await page.screenshot({
    animations: "disabled",
    path: `${captureRoot}/question-scrolled-up.png`,
  });

  // Delivery moving on while the reader is away does not move the view either.
  await page.getByRole("button", { name: "Simulate not sent", exact: true }).click();
  await expect(
    form.getByText("Answer was not sent. Your answer is kept; try again."),
  ).toBeAttached();
  expect(await moved()).toBeLessThanOrEqual(1);

  await pill.click();
  await expect(form).toBeInViewport();
  expect(await form.evaluate((node) => node.contains(document.activeElement))).toBe(true);
});

test("keys keep working in the card in the chat, and Esc leaves the typed answer alone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(chatUrl("variant=choices"));
  const form = page.locator(".agent-transcript [data-question-form]");
  const first = form.getByRole("radio", { name: /Windows and macOS/ });
  await first.focus();
  await page.keyboard.press("Enter");
  await expect(first).toBeChecked();
  await page.keyboard.press("2");
  await expect(form.getByRole("radio").nth(1)).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(form.getByRole("radio").nth(1)).toBeChecked();
  // The composer below stays usable while the question is open.
  await page.getByRole("textbox", { name: "Message composer" }).fill("A message while asking");
  await expect(page.getByRole("textbox", { name: "Message composer" })).toHaveValue(
    "A message while asking",
  );
});

for (const state of ["Simulate not sent", "Simulate uncertain delivery", "Queue answer"])
  test(`question in the chat shows its recovery action: ${state}`, async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 900 });
    await page.goto(chatUrl("variant=choices&history=6"));
    const form = page.locator(".agent-transcript [data-question-form]");
    await form.getByRole("radio", { name: /Windows and macOS/ }).check();
    await page.getByRole("button", { name: state, exact: true }).click();
    await expect(form).toBeInViewport({ ratio: 0.9 });
    await page.screenshot({
      animations: "disabled",
      path: `${captureRoot}/question-in-chat-${state.replace(/\W+/g, "-").toLowerCase()}.png`,
    });
  });
