import "./h1-env";
import { it, vi } from "vitest";
// oxlint-disable-next-line no-restricted-imports -- benchmark result files are written once and never read back by the Host
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readOptions } from "./h1-env";
import { guardReport, installFileHandleTap, installGlobalTaps, installGuards } from "./h1-host";
import { H1Profiler } from "./h1-profile";
import { buildTemplate } from "./h1-seed";
import { SqlCollector, explainStatements } from "./h1-explain";
import { HARNESS_VERSION } from "./h1-util";
import { SCENARIOS } from "./h1-scenarios";
import type { Ctx, RepeatResult } from "./h1-types";

// The one provider command that could start a real CLI (a sign-in check) answers "signedIn".
vi.mock("../../src/integrations/harness/core/authStatus", () => ({
  readHarnessAuthStatus: async () => "signedIn",
}));

it("h1 benchmark", async () => {
  const options = readOptions();
  const def = SCENARIOS[options.scenario];
  if (!def) throw new Error(`unknown scenario ${options.scenario}`);
  installGuards();
  installGlobalTaps();
  await installFileHandleTap(options.root);
  const sql = new SqlCollector();
  const log = (message: string) => process.stderr.write(`[h1:${options.scenario}] ${message}\n`);
  const num = (name: string, fallback: number) => {
    const raw = options.params[name];
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new Error(`parameter ${name} must be a number`);
    return value;
  };
  let lastTemplateDb: string | undefined;
  const ctx: Ctx & { sql: SqlCollector } = {
    options,
    root: options.root,
    seed: options.seed,
    profiler: options.profile ? new H1Profiler(options.profileDir) : undefined,
    log,
    param: num,
    seconds: (fallback) => options.seconds ?? (options.smoke ? Math.min(fallback, 5) : fallback),
    smoke: options.smoke,
    sql,
    template: async (sessions, large = []) => {
      const blocks = num("blocksPerSession", options.smoke ? 12 : 40);
      const template = await buildTemplate(options.root, `${sessions}-${large.join("_")}`, {
        sessions,
        blocksPerSession: blocks,
        large,
        seed: options.seed,
        log,
      });
      lastTemplateDb = template.dbPath;
      return template;
    },
  };
  ctx.profiler?.attach();
  const failures: string[] = [];
  const variantsOut: Array<Record<string, unknown>> = [];
  const profiles: unknown[] = [];
  const started = Date.now();
  try {
    const repeats = options.repeats ?? def.defaultRepeats;
    for (const variant of def.variants(ctx)) {
      const out = {
        name: variant.name,
        params: variant.params,
        primary: variant.primary,
        repeats: [] as RepeatResult[],
        integrity: undefined as unknown,
        info: {} as Record<string, unknown>,
      };
      variantsOut.push(out);
      for (let repeat = 0; repeat < repeats; repeat++) {
        log(
          `${variant.name} repeat ${repeat + 1}/${repeats}${repeat === 0 && repeats > 1 ? " (warm-up, dropped)" : ""}`,
        );
        try {
          const result = await variant.run(ctx, repeat);
          if (result.info && "profile" in result.info)
            profiles.push({ variant: variant.name, repeat, ...(result.info.profile as object) });
          out.repeats.push(result);
          const integrity = result.integrity;
          if (integrity && !integrity.ok) {
            const previous = out.integrity as { problems: string[] } | undefined;
            out.integrity = {
              ok: false,
              problems: [...(previous?.problems ?? []), ...integrity.problems],
              checked: integrity.checked,
            };
          } else if (integrity && !out.integrity) out.integrity = integrity;
        } catch (error) {
          const message = `${variant.name} repeat ${repeat + 1}: ${(error as Error).stack ?? String(error)}`;
          failures.push(message.slice(0, 2500));
          log(`FAILED ${message.split("\n")[0]}`);
          break;
        }
      }
    }
  } finally {
    ctx.profiler?.detach();
  }
  let sqlPlan: unknown = null;
  if (options.explain && lastTemplateDb && sql.map.size) {
    try {
      sqlPlan = explainStatements(sql, lastTemplateDb, join(options.root, "explain"));
    } catch (error) {
      sqlPlan = { error: String((error as Error).message) };
    }
  } else if (options.explain)
    sqlPlan = {
      note: "this scenario ran no statements on a seeded database that could be explained",
    };
  mkdirSync(dirname(options.rawOut), { recursive: true });
  writeFileSync(
    options.rawOut,
    JSON.stringify({
      harnessVersion: HARNESS_VERSION,
      failures,
      parameters: {
        seed: options.seed,
        repeats: options.repeats ?? def.defaultRepeats,
        secondsOption: options.seconds ?? null,
        params: options.params,
        smoke: options.smoke,
      },
      guard: {
        ...guardReport,
        note: "spawn and network guard: only git and 127.0.0.1 are allowed",
      },
      overhead: {
        note: "Per window: one 10 ms event-loop-delay histogram, one GC observer, a 1 s file-size timer and array pushes per database call. Clients run in the Host process: their handler time is reported separately as client.handlerCpuPctOfOneCore.",
      },
      sqlPlan,
      profiles: profiles.length ? profiles : null,
      variants: variantsOut,
      wallSeconds: (Date.now() - started) / 1000,
    }),
  );
}, 0);
