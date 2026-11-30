import type { ScenarioDef } from "./h1-types";
import { s0, s1, s2, s3, s4, s13 } from "./h1-s-stream";
import { s5, s6, s7, s9 } from "./h1-s-lists";
import { s10, s11 } from "./h1-s-remote";
import { s12 } from "./h1-s-agents";
import { s14 } from "./h1-s-soak";
import { s12tools } from "./h1-s-comm";
import { s12work } from "./h1-s-work";
import { s12crew } from "./h1-s-crew";

export const SCENARIOS: Record<string, ScenarioDef> = {
  s0,
  s1,
  s2,
  s3,
  s4,
  s5,
  s6,
  s7,
  s9,
  s10,
  s11,
  s12,
  s13,
  s14,
  s12tools,
  s12work,
  s12crew,
};
