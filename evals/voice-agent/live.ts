import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { expect, it } from "vitest";
import { assistantText } from "../../host/assistant/core/assistant-text";
import { assistantTextLimits } from "../../host/assistant/core/assistant-text-budget";
import { assistantProfileDefaults } from "../../host/assistant/profile-defaults";
import { HostChildBackend } from "../../host/child-backend";
import { HostStore } from "../../host/store";
import {
  acquireHarnessBridge,
  configureChildBackend,
} from "../../src/integrations/harness/core/child";
import type { RealtimeProvider } from "../../src/shared/model/voice-realtime/realtimeSession";
import type { Picture, Renderer } from "./computer";
import { OPERATOR_CASES } from "./operatorCases";
import { runOperatorCase, type OperatorModel } from "./operatorRun";
import { runTalkerCase } from "./talkerRun";
import { TALKER_CASES } from "./talkerCases";

const { env } = process;
/** Independent cases run side by side, but never more than this many. */
const AT_ONCE = 3;

/** Reads what the owner allowed. Anything missing or unclear stops before the first call. */
function plan() {
  if (env.VOICE_EVAL_LIVE !== "1")
    throw new Error("This run uses paid models. Set VOICE_EVAL_LIVE=1 to allow it.");
  const wanted = (env.VOICE_EVAL_CASES ?? "").split(",").map((id) => id.trim());
  const all = [
    ...TALKER_CASES.map((test) => ({ set: "talker" as const, id: `talker:${test.id}`, test })),
    ...OPERATOR_CASES.map((test) => ({
      set: "operator" as const,
      id: `operator:${test.id}`,
      test,
    })),
  ];
  const cases = wanted.flatMap((name) => {
    const found = all.filter(
      ({ id, set, test }) =>
        name === id || (name === set && (env.VOICE_EVAL_HELD_OUT === "1" || !test.heldOut)),
    );
    if (!found.length)
      throw new Error(
        `VOICE_EVAL_CASES: "${name}" is neither a set nor a case, as operator:timer.`,
      );
    return found;
  });
  const most = Number(env.VOICE_EVAL_MAX ?? 10);
  if (!(cases.length <= most))
    throw new Error(`${cases.length} cases were chosen, but VOICE_EVAL_MAX allows ${most}.`);
  const [harness, model] = (env.VOICE_EVAL_MODEL ?? "claude:haiku").split(":");
  if ((harness !== "claude" && harness !== "codex") || !model)
    throw new Error("VOICE_EVAL_MODEL is claude:<model> or codex:<model>.");
  const provider = (env.VOICE_EVAL_VOICE ?? "xai") as RealtimeProvider;
  if (provider !== "xai" && provider !== "openai")
    throw new Error("VOICE_EVAL_VOICE is xai or openai.");
  const tokenCap = Number(env.VOICE_EVAL_TOKEN_CAP ?? 100_000);
  if (!Number.isSafeInteger(tokenCap) || tokenCap < 1000)
    throw new Error("VOICE_EVAL_TOKEN_CAP is a whole number from 1000.");
  const effort = env.VOICE_EVAL_EFFORT ?? "low";
  return { cases, harness, model: `${harness}:${model}`, effort, provider, tokenCap } as const;
}

const escape = (text: string) =>
  text.replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`).replaceAll("\n", "<br>");
function markup({ title, marks }: Picture) {
  const boxes = marks.map(({ text, role, x, y, width, height }) => {
    const plain = /^(?:text|link)/.test(role);
    return `<div style="left:${(x - width / 2) * 100}%;top:${(y - height / 2) * 100}%;width:${width * 100 - 0.6}%;height:${height * 100 - 0.8}%;${plain ? "" : "border:1px solid #888;border-radius:4px;background:#f6f6f6;"}${role.endsWith("focused") ? "outline:2px solid #06c;" : ""}">${escape(text)}</div>`;
  });
  return `<style>body{margin:0;font:18px "Segoe UI",sans-serif;background:#fff}header{background:#ddd;padding:8px 12px}div{position:absolute;box-sizing:border-box;padding:6px;overflow:hidden}</style><header>${escape(title)}</header>${boxes.join("")}`;
}

it("runs the chosen voice cases with real models", async () => {
  const { cases, harness, model, effort, provider, tokenCap } = plan();
  const directory = await mkdtemp(join(tmpdir(), "voice-eval-live-"));
  const store = new HostStore(join(directory, "host.db"));
  await store.ready;
  // Its default folder belongs to the installed Host, so it always gets its own.
  const backend = new HostChildBackend({}, join(directory, "attachments"));
  configureChildBackend(backend);
  const release = await acquireHarnessBridge();
  const browser = cases.some(({ set }) => set === "operator") ? await chromium.launch() : undefined;
  const drawn = new Map<string, Promise<string>>();
  const render: Renderer = (picture) => {
    const html = markup(picture);
    const known = drawn.get(html);
    if (known) return known;
    const drawing = (async () => {
      const page = await browser!.newPage({ viewport: { width: 1200, height: 800 } });
      try {
        await page.setContent(html);
        return (await page.screenshot({ type: "png" })).toString("base64");
      } finally {
        await page.close();
      }
    })();
    drawn.set(html, drawing);
    return drawing;
  };
  const text = assistantText(directory, "reply");
  const profile = {
    ...assistantProfileDefaults,
    execution: {
      harness,
      model,
      modelSettings: { effort },
      runtimeMode: "supervised" as const,
      maxRunMinutes: 10,
    },
  };
  const operator: OperatorModel = {
    answer: (prompt, remaining, signal, step) =>
      text(
        profile,
        prompt,
        signal,
        undefined,
        assistantTextLimits(step.continuation ?? prompt, remaining),
        undefined,
        step,
      ),
    end: (id) => text.endConversation(id),
  };
  const reports: object[] = [];
  const waiting = [...cases];
  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const results = join("temp", "verification", "voice-evals");
  const file = join(results, `${runId}.json`);
  await mkdir(results, { recursive: true });
  try {
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        for (let next = waiting.shift(); next; next = waiting.shift()) {
          const report =
            next.set === "talker"
              ? await runTalkerCase(next.test, provider)
              : await runOperatorCase(next.test, operator, {
                  store,
                  tokenCap,
                  render,
                  runId,
                  deadlineMs: 180_000,
                });
          reports.push({ set: next.set, ...report });
          console.log(
            `${report.pass ? "PASS" : "FAIL"} ${next.id} first ${report.firstActionMs ?? "-"} ms, total ${report.totalMs} ms, ${report.calls.length} calls${report.reasons.map((reason) => `\n     ${reason}`).join("")}`,
          );
          // Written after every case, so a broken run keeps what it has paid for.
          await writeFile(
            file,
            JSON.stringify({ runId, model, effort, provider, tokenCap, reports }, null, 2),
          );
        }
      }),
    );
  } finally {
    await browser?.close();
    release();
    await backend.close();
    await store.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(
      () => console.log(`The temporary folder is still in use: ${directory}`),
    );
  }
  console.log(`Results: ${file}`);
  expect(reports).toHaveLength(cases.length);
});
