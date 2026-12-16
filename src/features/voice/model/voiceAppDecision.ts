import type { z } from "zod";
import type { DecisionRequestSchema } from "../../../shared/model/host-contracts/decision-models";
import { withTimeout } from "../../../shared/lib/withTimeout";

type Decide = (request: z.infer<typeof DecisionRequestSchema>) => Promise<{
  answers: Record<string, { value: unknown; confidence: number } | { error: string }>;
}>;

/** A local model may confirm one grounded alias, never invent a target or authorize input. */
export async function chooseVoiceApp(app: string, allowed: string[], decide: Decide) {
  if (!allowed.length || allowed.length > 15 || !/^[\p{L}\p{N}_ -]{1,80}$/u.test(app)) return;
  const label = app.normalize("NFC").toLowerCase().split(/\s+/).pop()!;
  if (label.length < 4) return;
  const candidates = allowed.filter((name) => {
    const executable = name
      .normalize("NFC")
      .toLowerCase()
      .replace(/\.(exe|app)$/, "");
    return executable.endsWith(label) || executable.startsWith(label);
  });
  if (candidates.length !== 1) return;
  const single = allowed.length === 1;
  const options = new Map(allowed.map((name, i) => [String.fromCharCode(97 + i), name]));
  try {
    const result = await withTimeout(
      decide({
        taskType: "generic",
        personalData: true,
        firstLocalOnly: true,
        timeoutMs: 200,
        state: single ? { app, executable: candidates[0] } : { app },
        questions: {
          match: single
            ? {
                type: "noul",
                instructions:
                  "Is the executable the standard executable for the requested application? Reject unknown names, different editions and unrelated apps.",
                criteria: {
                  true: "Recognized app and matching executable",
                  false: "Different app, edition, or uncertain",
                },
              }
            : {
                type: "choice",
                instructions:
                  "Match the spoken application name to its executable. Choose none if uncertain or unrelated.",
                criteria: { ...Object.fromEntries(options), none: "No unique match" },
              },
        },
      }),
      220,
      "Local app match",
    );
    const answer = result.answers.match;
    if (
      !answer ||
      "error" in answer ||
      typeof answer.confidence !== "number" ||
      !(answer.confidence >= 0.85 && answer.confidence <= 1)
    )
      return;
    const agreed = single
      ? answer.value === true
      : typeof answer.value === "string" && options.get(answer.value) === candidates[0];
    if (agreed) return candidates[0];
  } catch {
    // An older Host, unavailable model or cold start must not delay the original request.
  }
}
