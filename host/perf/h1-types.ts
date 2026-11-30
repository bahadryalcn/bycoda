import type { H1Options } from "./h1-env";
import type { H1Profiler } from "./h1-profile";
import type { Template } from "./h1-seed";
import type { MetricBag } from "./h1-util";

export type Integrity = { ok: boolean; problems: string[]; checked: Record<string, number> };

export type RepeatResult = MetricBag & {
  info?: Record<string, unknown>;
  integrity?: Integrity;
};

export type Ctx = {
  options: H1Options;
  root: string;
  seed: number;
  profiler?: H1Profiler;
  log: (message: string) => void;
  /** A numeric parameter: `--param name=value` wins over the scenario default. */
  param: (name: string, fallback: number) => number;
  /** Measured seconds per repeat: `--seconds` wins over the scenario default. */
  seconds: (fallback: number) => number;
  /** The shared seeded database (built once per run, copied per repeat). */
  template: (sessions: number, large?: number[]) => Promise<Template>;
  smoke: boolean;
};

export type Variant = {
  name: string;
  params: Record<string, unknown>;
  /** Metrics the noise rule applies to and the table prints. */
  primary: string[];
  run: (ctx: Ctx, repeat: number) => Promise<RepeatResult>;
};

export type ScenarioDef = {
  id: string;
  defaultRepeats: number;
  variants: (ctx: Ctx) => Variant[];
};
